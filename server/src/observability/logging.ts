import { redactSecrets } from '../common/env-validation.js';
import { currentCorrelation } from './correlation.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogValue = string | number | boolean | null | LogValue[] | { [key: string]: LogValue };

export interface LogRecord {
  ts: string;
  service: 'api';
  level: LogLevel;
  event: string;
  [key: string]: unknown;
}

const MAX_STRING = 512;
const MAX_ARRAY = 20;
const MAX_KEYS = 32;
const MAX_DEPTH = 3;
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;

function safeString(value: string): string {
  return redactSecrets(value).replace(/[\r\n\t]+/g, ' ').slice(0, MAX_STRING);
}

function sanitizeValue(value: unknown, depth: number): LogValue | undefined {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return safeString(value);
  if (value instanceof Error) return safeString(value.name);
  if (Array.isArray(value)) {
    if (depth >= MAX_DEPTH) return undefined;
    return value.slice(0, MAX_ARRAY).map((entry) => sanitizeValue(entry, depth + 1)).filter((entry): entry is LogValue => entry !== undefined);
  }
  if (typeof value === 'object') {
    if (depth >= MAX_DEPTH) return undefined;
    const output: Record<string, LogValue> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>).slice(0, MAX_KEYS)) {
      if (!FIELD_NAME.test(key)) continue;
      const sanitized = sanitizeValue(entry, depth + 1);
      if (sanitized !== undefined) output[key] = sanitized;
    }
    return output;
  }
  return undefined;
}

/** Builds one redacted JSON log record; the single place for structured API logs. */
export function buildLogRecord(level: LogLevel, event: string, fields: Record<string, unknown> = {}): LogRecord {
  const record: LogRecord = {
    ts: new Date().toISOString(),
    service: 'api',
    level,
    event: safeString(event),
  };
  const correlation = currentCorrelation();
  const contextFields: Record<string, unknown> = {
    ...(correlation.requestId ? { requestId: correlation.requestId } : {}),
    ...(correlation.operationId ? { operationId: correlation.operationId } : {}),
    ...(correlation.eventId ? { eventId: correlation.eventId } : {}),
  };
  for (const [key, value] of Object.entries({ ...contextFields, ...fields })) {
    if (!FIELD_NAME.test(key)) continue;
    const sanitized = sanitizeValue(value, 0);
    if (sanitized !== undefined) record[key] = sanitized;
  }
  return record;
}

export function emitLog(level: LogLevel, event: string, fields: Record<string, unknown> = {}): LogRecord {
  const record = buildLogRecord(level, event, fields);
  const line = `${JSON.stringify(record)}\n`;
  if (level === 'warn' || level === 'error') process.stderr.write(line);
  else process.stdout.write(line);
  return record;
}
