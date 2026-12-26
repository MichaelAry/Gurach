export type MetricLabels = Record<string, string>;

export interface MetricSample {
  name: string;
  labels: MetricLabels;
  value: number;
}

export interface HistogramSample {
  name: string;
  labels: MetricLabels;
  count: number;
  sum: number;
  buckets: { le: string; count: number }[];
}

export interface MetricsSnapshot {
  counters: MetricSample[];
  gauges: MetricSample[];
  histograms: HistogramSample[];
}

export const DEFAULT_HISTOGRAM_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const MAX_SERIES = 512;
const METRIC_NAME = /^[A-Za-z_:][A-Za-z0-9_:]*$/;
const LABEL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

interface CounterSeries {
  name: string;
  labels: MetricLabels;
  value: number;
}

interface GaugeSeries {
  name: string;
  labels: MetricLabels;
  value: number;
}

interface HistogramSeries {
  name: string;
  labels: MetricLabels;
  bucketBounds: readonly number[];
  buckets: number[];
  sum: number;
  count: number;
}

function normalizedLabels(labels: MetricLabels): MetricLabels {
  const output: MetricLabels = {};
  for (const [key, value] of Object.entries(labels)) {
    if (!LABEL_NAME.test(key)) throw new Error(`Invalid metric label name: ${key}`);
    output[key] = String(value).replace(/[\r\n]+/g, ' ').slice(0, 120);
  }
  return output;
}

function labelKey(labels: MetricLabels): string {
  return JSON.stringify(Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)));
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function renderLabels(labels: MetricLabels, extra?: [string, string]): string {
  const entries = extra ? [...Object.entries(labels), extra] : Object.entries(labels);
  if (entries.length === 0) return '';
  return `{${entries.map(([key, value]) => `${key}="${escapeLabel(value)}"`).join(',')}}`;
}

export class MetricsRegistry {
  private readonly counters = new Map<string, CounterSeries>();
  private readonly gauges = new Map<string, GaugeSeries>();
  private readonly histograms = new Map<string, HistogramSeries>();

  private keyFor(name: string, labels: MetricLabels, size: number): string | null {
    if (!METRIC_NAME.test(name)) throw new Error(`Invalid metric name: ${name}`);
    const key = labelKey(labels);
    if (size < MAX_SERIES) return key;
    return null;
  }

  increment(name: string, labels: MetricLabels = {}, value = 1): void {
    if (!Number.isFinite(value)) return;
    const safeLabels = normalizedLabels(labels);
    let series = this.counters.get(`${name}|${labelKey(safeLabels)}`);
    if (!series) {
      const key = this.keyFor(name, safeLabels, this.counters.size);
      if (key === null) return;
      series = { name, labels: safeLabels, value: 0 };
      this.counters.set(`${name}|${key}`, series);
    }
    series.value += value;
  }

  setGauge(name: string, labels: MetricLabels = {}, value: number): void {
    if (!Number.isFinite(value)) return;
    const safeLabels = normalizedLabels(labels);
    const id = `${name}|${labelKey(safeLabels)}`;
    let series = this.gauges.get(id);
    if (!series) {
      const key = this.keyFor(name, safeLabels, this.gauges.size);
      if (key === null) return;
      series = { name, labels: safeLabels, value };
      this.gauges.set(`${name}|${key}`, series);
    }
    series.value = value;
  }

  observeHistogram(
    name: string,
    labels: MetricLabels = {},
    value: number,
    buckets: readonly number[] = DEFAULT_HISTOGRAM_BUCKETS,
  ): void {
    if (!Number.isFinite(value) || value < 0) return;
    const safeLabels = normalizedLabels(labels);
    const id = `${name}|${labelKey(safeLabels)}`;
    let series = this.histograms.get(id);
    if (!series) {
      const key = this.keyFor(name, safeLabels, this.histograms.size);
      if (key === null) return;
      series = { name, labels: safeLabels, bucketBounds: [...buckets], buckets: buckets.map(() => 0), sum: 0, count: 0 };
      this.histograms.set(`${name}|${key}`, series);
    }
    series.sum += value;
    series.count += 1;
    for (let index = 0; index < buckets.length; index += 1) {
      if (value <= buckets[index]!) series.buckets[index]! += 1;
    }
  }

  snapshot(): MetricsSnapshot {
    return {
      counters: [...this.counters.values()].map((series) => ({
        name: series.name,
        labels: { ...series.labels },
        value: series.value,
      })),
      gauges: [...this.gauges.values()].map((series) => ({
        name: series.name,
        labels: { ...series.labels },
        value: series.value,
      })),
      histograms: [...this.histograms.values()].map((series) => ({
        name: series.name,
        labels: { ...series.labels },
        count: series.count,
        sum: series.sum,
        buckets: series.bucketBounds.map((le, index) => ({
          le: String(le),
          count: series.buckets[index] ?? 0,
        })),
      })),
    };
  }

  render(): string {
    const lines: string[] = [];
    const names = new Set<string>();
    for (const series of this.counters.values()) names.add(series.name);
    for (const series of this.gauges.values()) names.add(series.name);
    for (const series of this.histograms.values()) names.add(series.name);
    for (const name of [...names].sort()) {
      const counters = [...this.counters.values()].filter((series) => series.name === name);
      const gauges = [...this.gauges.values()].filter((series) => series.name === name);
      const histograms = [...this.histograms.values()].filter((series) => series.name === name);
      if (counters.length > 0) {
        lines.push(`# TYPE ${name} counter`);
        for (const series of counters) lines.push(`${name}${renderLabels(series.labels)} ${series.value}`);
      }
      if (gauges.length > 0) {
        lines.push(`# TYPE ${name} gauge`);
        for (const series of gauges) lines.push(`${name}${renderLabels(series.labels)} ${series.value}`);
      }
      if (histograms.length > 0) {
        lines.push(`# TYPE ${name} histogram`);
        for (const series of histograms) {
          series.bucketBounds.forEach((le, index) => {
            lines.push(`${name}_bucket${renderLabels(series.labels, ['le', String(le)])} ${series.buckets[index] ?? 0}`);
          });
          lines.push(`${name}_bucket${renderLabels(series.labels, ['le', '+Inf'])} ${series.count}`);
          lines.push(`${name}_sum${renderLabels(series.labels)} ${series.sum}`);
          lines.push(`${name}_count${renderLabels(series.labels)} ${series.count}`);
        }
      }
    }
    return `${lines.join('\n')}\n`;
  }
}

export const metrics = new MetricsRegistry();

export function recordHttpRequest(
  registry: MetricsRegistry,
  method: string,
  route: string,
  status: number,
  durationMs: number,
): void {
  registry.increment('gurach_http_requests_total', { method, route, status: String(status) });
  registry.observeHistogram('gurach_http_request_duration_seconds', { method, route }, durationMs / 1000);
}

export function recordBackgroundJob(
  registry: MetricsRegistry,
  kind: string,
  outcome: 'completed' | 'failed' | 'lost_lease',
  durationMs: number,
  errorCode?: string,
): void {
  registry.increment('gurach_background_jobs_total', { kind, outcome });
  registry.observeHistogram('gurach_background_job_duration_seconds', { kind }, durationMs / 1000);
  if (outcome !== 'completed' && errorCode) {
    registry.increment('gurach_background_errors_total', { kind, code: errorCode });
  }
}
