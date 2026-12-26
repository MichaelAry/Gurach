import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export const REQUEST_ID_HEADER = 'x-request-id';
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export interface CorrelationContext {
  requestId?: string;
  operationId?: string;
  eventId?: string;
}

const storage = new AsyncLocalStorage<CorrelationContext>();

export function resolveRequestId(value: unknown): string {
  return typeof value === 'string' && REQUEST_ID_PATTERN.test(value)
    ? value
    : randomUUID();
}

export function runWithCorrelation<T>(context: CorrelationContext, callback: () => T): T {
  return storage.run({ ...context }, callback);
}

export function currentCorrelation(): CorrelationContext {
  return storage.getStore() ?? {};
}

export function currentRequestId(): string | undefined {
  return storage.getStore()?.requestId;
}

export interface RouteRequestLike {
  path?: string;
  baseUrl?: string;
  route?: { path?: unknown };
}

function dynamicSegment(segment: string): boolean {
  return (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment) ||
    /^[a-f0-9]{24}$/i.test(segment) ||
    /^\d+$/.test(segment) ||
    /^[A-Za-z0-9._~-]{20,}$/.test(segment)
  );
}

/** Removes query strings, IDs and capability tokens before a path becomes a label. */
export function normalizePathLabel(rawPath: string): string {
  const withoutQuery = rawPath.split(/[?#]/, 1)[0] ?? '';
  const segments = withoutQuery.split('/').filter(Boolean);
  if (segments.length === 0) return '/';
  const safe = segments.map((segment) => (dynamicSegment(segment) ? ':id' : segment.slice(0, 64)));
  return `/${safe.join('/')}`;
}

export function normalizeRouteLabel(request: RouteRequestLike): string {
  const routePath = typeof request.route?.path === 'string'
    ? request.route.path
    : Array.isArray(request.route?.path) && typeof request.route.path[0] === 'string'
      ? request.route.path[0]
      : null;
  if (routePath) return normalizePathLabel(`${request.baseUrl ?? ''}${routePath}`);
  const decoded = request.path ?? '/';
  const normalized = normalizePathLabel(decoded);
  if (normalized === '/') return '/';
  if (normalized.startsWith('/static/')) return '/static/*';
  if (/^\/health(?:\/|$)/.test(normalized)) return normalized;
  const first = normalized.split('/')[1] ?? '';
  return first && /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(first) ? `/${first}/*` : '/*';
}
