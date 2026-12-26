import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { AlertManager, createAlertSink } from './alerts.js';
import { emitLog } from './logging.js';
import { metrics } from './metrics.js';
import { collectRuntimeMetrics } from './runtime.js';

const DEFAULT_INTERVAL_MS = 30_000;

function intervalMs(): number {
  const raw = process.env.OBSERVABILITY_ALERT_INTERVAL_MS?.trim();
  if (!raw) return DEFAULT_INTERVAL_MS;
  if (!/^\d+$/.test(raw)) return DEFAULT_INTERVAL_MS;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1000 && value <= 3_600_000 ? value : DEFAULT_INTERVAL_MS;
}

function safeErrorCode(error: unknown): string {
  const value = error as { code?: unknown; name?: unknown };
  const code = typeof value?.code === 'string'
    ? value.code
    : typeof value?.name === 'string' ? value.name : 'unknown';
  return /^[A-Za-z0-9_-]{1,64}$/.test(code) ? code : 'observability_failed';
}

@Injectable()
export class ObservabilityService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private manager?: AlertManager;
  private evaluating = false;
  private inFlight?: Promise<void>;

  onModuleInit(): void {
    if (process.env.OBSERVABILITY_ALERTS_ENABLED?.trim().toLowerCase() === 'false') return;
    const sinkFile = process.env.ALERT_SINK_FILE?.trim() || undefined;
    const sink = createAlertSink({ filePath: sinkFile });
    this.manager = new AlertManager(sink, () => metrics.snapshot());
    collectRuntimeMetrics(metrics);
    metrics.setGauge('gurach_nodejs_eventloop_lag_seconds', {}, 0);
    void this.manager.evaluate();
    const period = intervalMs();
    let expected = Date.now() + period;
    this.timer = setInterval(() => {
      const now = Date.now();
      const lag = Math.max(0, now - expected) / 1000;
      expected = now + period;
      metrics.setGauge('gurach_nodejs_eventloop_lag_seconds', {}, lag);
      collectRuntimeMetrics(metrics);
      void this.evaluate();
    }, period);
    this.timer.unref?.();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.inFlight;
  }

  async evaluate(): Promise<void> {
    if (!this.manager || this.evaluating) return;
    this.evaluating = true;
    const run = (async () => {
      try {
        await this.manager?.evaluate();
      } catch (error) {
        emitLog('error', 'observability.alert_evaluation_failed', { errorCode: safeErrorCode(error) });
      } finally {
        this.evaluating = false;
      }
    })();
    this.inFlight = run;
    await run;
  }
}
