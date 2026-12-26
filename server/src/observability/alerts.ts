import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import { ALERT_RULES, type AlertLabelKey, type AlertRule, type AlertService } from './alert-rules.js';
import { emitLog } from './logging.js';
import type { HistogramSample, MetricLabels, MetricSample, MetricsRegistry, MetricsSnapshot } from './metrics.js';
import { metrics as defaultMetrics } from './metrics.js';

export type AlertEnvironment = 'local-synthetic' | 'staging' | 'production';

export interface AlertEvaluation {
  rule: AlertRule;
  active: boolean;
  value: number;
  sampleCount?: number;
}

/** Exact shape of docs/operations/alert-envelope.schema.json from PROD-26. */
export interface AlertEnvelope {
  schemaVersion: 1;
  alertId: string;
  status: 'firing' | 'acknowledged' | 'resolved';
  severity: AlertRule['severity'];
  rule: string;
  detectedAt: string;
  service: AlertService;
  environment: AlertEnvironment;
  impact: string;
  ownerRole: `role-${string}`;
  communicationRole: `role-${string}`;
  escalationRole?: `role-${string}`;
  runbook: `docs/operations/incident-response.md#${string}`;
  closingCondition: string;
  labels: Partial<Record<AlertLabelKey, string>>;
  annotations: {
    summary: string;
    description?: string;
    runbookUrl?: `docs/operations/incident-response.md#${string}`;
    statusRef?: string;
  };
}

export interface AlertSink {
  deliver(envelope: AlertEnvelope): void | Promise<void>;
}

export function alertEnvironment(): AlertEnvironment {
  const raw = process.env.OBSERVABILITY_ENVIRONMENT?.trim();
  if (raw === 'local-synthetic' || raw === 'staging' || raw === 'production') return raw;
  return process.env.NODE_ENV === 'production' ? 'production' : 'local-synthetic';
}

export class StructuredLogAlertSink implements AlertSink {
  deliver(envelope: AlertEnvelope): void {
    emitLog(
      envelope.status === 'resolved' ? 'info' : 'warn',
      envelope.status === 'resolved' ? 'alert.resolved' : 'alert.firing',
      { alert: envelope },
    );
  }
}

export class FileAlertSink implements AlertSink {
  constructor(private readonly filePath: string) {
    if (!path.isAbsolute(filePath)) throw new Error('ALERT_SINK_FILE must be an absolute path');
  }

  async deliver(envelope: AlertEnvelope): Promise<void> {
    await appendFile(this.filePath, `${JSON.stringify(envelope)}\n`, { encoding: 'utf8', mode: 0o600 });
  }
}

export class CompositeAlertSink implements AlertSink {
  constructor(private readonly sinks: readonly AlertSink[]) {}

  async deliver(envelope: AlertEnvelope): Promise<void> {
    for (const sink of this.sinks) await sink.deliver(envelope);
  }
}

function seriesKey(name: string, labels: MetricLabels): string {
  return `${name}|${JSON.stringify(Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)))}`;
}

function toMap(samples: MetricSample[]): Map<string, number> {
  return new Map(samples.map((sample) => [seriesKey(sample.name, sample.labels), sample.value]));
}

function histogramMap(samples: HistogramSample[]): Map<string, HistogramSample> {
  return new Map(samples.map((sample) => [seriesKey(sample.name, sample.labels), sample]));
}

function deltaCounter(
  current: Map<string, number>,
  previous: Map<string, number>,
  predicate: (name: string, labels: MetricLabels) => boolean,
  samples: MetricSample[],
): number {
  let total = 0;
  for (const sample of samples) {
    if (!predicate(sample.name, sample.labels)) continue;
    const key = seriesKey(sample.name, sample.labels);
    const before = previous.get(key) ?? 0;
    const after = current.get(key) ?? 0;
    total += Math.max(0, after - before);
  }
  return total;
}

function gaugeValue(snapshot: MetricsSnapshot, name: string, labels: MetricLabels): number {
  const key = seriesKey(name, labels);
  return snapshot.gauges.find((sample) => seriesKey(sample.name, sample.labels) === key)?.value ?? 0;
}

function latencyP95Seconds(current: Map<string, HistogramSample>, previous: Map<string, HistogramSample>): { value: number; samples: number } {
  let total = 0;
  let sum = 0;
  const buckets = new Map<string, number>();
  for (const [key, sample] of current) {
    if (sample.name !== 'gurach_http_request_duration_seconds') continue;
    const before = previous.get(key);
    const deltaCount = Math.max(0, sample.count - (before?.count ?? 0));
    if (deltaCount === 0) continue;
    total += deltaCount;
    sum += Math.max(0, sample.sum - (before?.sum ?? 0));
    for (const bucket of sample.buckets) {
      const oldBucket = before?.buckets.find((entry) => entry.le === bucket.le)?.count ?? 0;
      buckets.set(bucket.le, (buckets.get(bucket.le) ?? 0) + Math.max(0, bucket.count - oldBucket));
    }
  }
  if (total === 0) return { value: 0, samples: 0 };
  const rank = Math.ceil(0.95 * total);
  let cumulative = 0;
  let value = 0;
  let previousFinite = 0;
  for (const [le, count] of [...buckets.entries()].sort(([a], [b]) => Number(a) - Number(b))) {
    cumulative += count;
    const upper = Number(le);
    if (!Number.isFinite(upper)) {
      value = Math.max(previousFinite, sum / total);
      break;
    }
    previousFinite = upper;
    if (cumulative >= rank) {
      value = upper;
      break;
    }
  }
  return { value, samples: total };
}

export function evaluateAlerts(
  current: MetricsSnapshot,
  previous: MetricsSnapshot | null,
  rules: readonly AlertRule[] = ALERT_RULES,
): AlertEvaluation[] {
  const countersNow = toMap(current.counters);
  const countersBefore = toMap(previous?.counters ?? []);
  const histogramsNow = histogramMap(current.histograms);
  const histogramsBefore = histogramMap(previous?.histograms ?? []);
  const totalRequests = deltaCounter(
    countersNow,
    countersBefore,
    (name) => name === 'gurach_http_requests_total',
    current.counters,
  );
  const rate = (status: (value: string) => boolean): number => {
    if (totalRequests === 0) return 0;
    const bad = deltaCounter(
      countersNow,
      countersBefore,
      (name, labels) => name === 'gurach_http_requests_total' && status(labels.status ?? ''),
      current.counters,
    );
    return bad / totalRequests;
  };
  const p95 = latencyP95Seconds(histogramsNow, histogramsBefore);
  const failures = deltaCounter(
    countersNow,
    countersBefore,
    (name, labels) => name === 'gurach_background_jobs_total' && (labels.outcome === 'failed' || labels.outcome === 'lost_lease'),
    current.counters,
  );

  return rules.map((rule) => {
    switch (rule.kind) {
      case 'http_5xx_rate': {
        const value = rate((status) => status.startsWith('5'));
        return {
          rule,
          active: totalRequests >= (rule.minRequests ?? 1) && value >= rule.threshold,
          value,
          sampleCount: totalRequests,
        };
      }
      case 'http_429_rate': {
        const value = rate((status) => status === '429');
        return {
          rule,
          active: totalRequests >= (rule.minRequests ?? 1) && value >= rule.threshold,
          value,
          sampleCount: totalRequests,
        };
      }
      case 'http_p95_latency':
        return {
          rule,
          active: p95.samples >= (rule.minRequests ?? 1) && p95.value >= rule.threshold,
          value: p95.value,
          sampleCount: p95.samples,
        };
      case 'job_failures':
        return { rule, active: failures >= rule.threshold, value: failures };
      case 'queue_age':
        return {
          rule,
          active: gaugeValue(current, 'gurach_maintenance_queue_oldest_due_age_seconds', { queue: rule.queue ?? '' }) >= rule.threshold,
          value: gaugeValue(current, 'gurach_maintenance_queue_oldest_due_age_seconds', { queue: rule.queue ?? '' }),
        };
      case 'queue_count':
        return {
          rule,
          active: gaugeValue(current, 'gurach_maintenance_queue_jobs', { queue: rule.queue ?? '', state: 'pending' }) >= rule.threshold,
          value: gaugeValue(current, 'gurach_maintenance_queue_jobs', { queue: rule.queue ?? '', state: 'pending' }),
        };
      case 'event_loop_lag':
        return {
          rule,
          active: gaugeValue(current, 'gurach_nodejs_eventloop_lag_seconds', {}) >= rule.threshold,
          value: gaugeValue(current, 'gurach_nodejs_eventloop_lag_seconds', {}),
        };
    }
  });
}

interface AlertState {
  firing: boolean;
  detectedAt?: string;
}

function alertEnvelope(
  rule: AlertRule,
  evaluation: AlertEvaluation,
  now: Date,
  detectedAt: string,
): AlertEnvelope {
  const status = evaluation.active ? 'firing' : 'resolved';
  const observed = Number.isFinite(evaluation.value) ? evaluation.value.toFixed(4) : 'unknown';
  const description = evaluation.active
    ? `Observed ${observed} (threshold ${rule.threshold}); interval samples ${evaluation.sampleCount ?? 'n/a'}.`
    : `Recovered at ${now.toISOString()}; observed ${observed} (threshold ${rule.threshold}); interval samples ${evaluation.sampleCount ?? 'n/a'}.`;
  return {
    schemaVersion: 1,
    alertId: rule.id,
    status,
    severity: rule.severity,
    rule: rule.rule,
    detectedAt,
    service: rule.service,
    environment: alertEnvironment(),
    impact: rule.impact,
    ownerRole: rule.ownerRole,
    communicationRole: rule.communicationRole,
    ...(rule.escalationRole ? { escalationRole: rule.escalationRole } : {}),
    runbook: rule.runbook,
    closingCondition: rule.closeCondition,
    labels: { ...rule.labels },
    annotations: {
      summary: rule.title,
      description,
      runbookUrl: rule.runbook,
    },
  };
}

export class AlertManager {
  private readonly states = new Map<string, AlertState>();
  private previous: MetricsSnapshot | null = null;

  constructor(
    private readonly sink: AlertSink,
    private readonly source: () => MetricsSnapshot = () => defaultMetrics.snapshot(),
    private readonly rules: readonly AlertRule[] = ALERT_RULES,
  ) {}

  async evaluate(now = new Date()): Promise<AlertEnvelope[]> {
    const snapshot = this.source();
    if (this.previous === null) {
      this.previous = snapshot;
      return [];
    }
    const evaluations = evaluateAlerts(snapshot, this.previous, this.rules);
    this.previous = snapshot;
    const delivered: AlertEnvelope[] = [];
    for (const evaluation of evaluations) {
      const rule = evaluation.rule;
      const state = this.states.get(rule.id) ?? { firing: false };
      if (
        !evaluation.active &&
        state.firing &&
        rule.minRequests !== undefined &&
        (evaluation.sampleCount ?? 0) < rule.minRequests
      ) {
        // An idle interval is not evidence of recovery; keep the firing state until traffic is sufficient.
        continue;
      }
      if (evaluation.active && !state.firing) {
        const detectedAt = now.toISOString();
        this.states.set(rule.id, { firing: true, detectedAt });
        const envelope = alertEnvelope(rule, evaluation, now, detectedAt);
        await this.sink.deliver(envelope);
        delivered.push(envelope);
      } else if (!evaluation.active && state.firing) {
        this.states.set(rule.id, { firing: false });
        const envelope = alertEnvelope(rule, evaluation, now, state.detectedAt ?? now.toISOString());
        await this.sink.deliver(envelope);
        delivered.push(envelope);
      }
    }
    return delivered;
  }
}

export function createAlertSink(options: { filePath?: string; log?: boolean } = {}): AlertSink {
  const sinks: AlertSink[] = [];
  if (options.filePath) sinks.push(new FileAlertSink(options.filePath));
  if (options.log !== false) sinks.push(new StructuredLogAlertSink());
  return sinks.length === 1 ? sinks[0]! : new CompositeAlertSink(sinks);
}

export function alertSourceFor(registry: MetricsRegistry): () => MetricsSnapshot {
  return () => registry.snapshot();
}
