import type { NextFunction, Request, Response } from 'express';
import {
  normalizeRouteLabel,
  REQUEST_ID_HEADER,
  resolveRequestId,
  runWithCorrelation,
} from '../observability/correlation.js';
import { emitLog } from '../observability/logging.js';
import { metrics, recordHttpRequest, type MetricsRegistry } from '../observability/metrics.js';

export { REQUEST_ID_HEADER, resolveRequestId } from '../observability/correlation.js';

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

function safeMethod(method: string): string {
  const upper = method.toUpperCase();
  return METHODS.has(upper) ? upper : 'OTHER';
}

export class RequestIdMiddleware {
  constructor(private readonly registry: MetricsRegistry = metrics) {}

  use(request: Request, response: Response, next: NextFunction): void {
    const requestId = resolveRequestId(request.headers[REQUEST_ID_HEADER]);
    request.headers[REQUEST_ID_HEADER] = requestId;
    response.setHeader(REQUEST_ID_HEADER, requestId);
    const started = process.hrtime.bigint();
    let completed = false;
    const complete = (aborted: boolean) => {
      if (completed) return;
      completed = true;
      const durationMs = Number(process.hrtime.bigint() - started) / 1_000_000;
      const route = normalizeRouteLabel(request);
      const method = safeMethod(request.method ?? 'GET');
      const status = response.statusCode;
      if (route !== '/internal/metrics') {
        recordHttpRequest(this.registry, method, route, status, durationMs);
        if (!route.startsWith('/health')) {
          emitLog(aborted ? 'warn' : 'info', aborted ? 'http.request.aborted' : 'http.request', {
            requestId,
            method,
            route,
            status,
            durationMs: Math.round(durationMs * 1000) / 1000,
          });
        }
      }
    };
    response.once('finish', () => complete(false));
    response.once('close', () => {
      if (!response.writableEnded) complete(true);
    });
    runWithCorrelation({ requestId }, () => next());
  }
}
