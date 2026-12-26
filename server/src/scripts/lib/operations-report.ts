import type { Db, Document } from 'mongodb';
import { MAX_UPLOAD_ATTEMPTS, OPERATION_STUCK_AFTER_MS } from '../../maintenance/media-operation-constants.js';
import { validateDatabaseName } from './migration-context.js';

export interface OperationSnapshot {
  operationId: string;
  kind: 'upload' | 'delete';
  state: string;
  result?: 'published' | 'failed';
  attempts: number;
  lastErrorCode?: string;
  duplicateReason?: string;
  existingTrackId?: string;
  derivedCleaned?: boolean;
  createdAt?: Date;
  startedAt?: Date;
  completedAt?: Date;
  leaseUntil?: Date;
  nextAttemptAt?: Date;
}

export interface OperationSummary {
  operationId: string;
  kind: 'upload' | 'delete';
  state: string;
  result: 'published' | 'failed' | null;
  attempts: number;
  lastErrorCode: string | null;
  duplicateReason: string | null;
  existingTrackId: string | null;
  createdAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  waitMs: number | null;
  processingMs: number | null;
  leaseUntil: string | null;
  leaseActive: boolean;
  leaseExpired: boolean;
  due: boolean;
  stuckReasons: string[];
  retryable: boolean;
  retryReason: 'eligible' | 'active_lease' | 'terminal';
}

export interface OperationsReport {
  command: 'operations:report';
  database: string;
  targetFingerprint: string;
  generatedAt: string;
  counts: {
    total: number;
    byState: Record<string, number>;
    done: number;
    failed: number;
    stuck: number;
    retryable: number;
  };
  timing: {
    completedCount: number;
    waitMs: { min: number | null; avg: number | null; max: number | null };
    processingMs: { min: number | null; avg: number | null; max: number | null };
  };
  operations: OperationSummary[];
  stuck: OperationSummary[];
}

export interface OperationRetryPlan {
  operationId: string;
  eligible: boolean;
  reason: 'eligible' | 'active_lease' | 'terminal' | 'not_found';
  action: 'requeue' | 'retry_cleanup' | null;
  operation: OperationSummary | null;
}

const OPERATION_FIELDS = {
  _id: 0,
  operationId: 1,
  kind: 1,
  state: 1,
  result: 1,
  attempts: 1,
  lastErrorCode: 1,
  duplicateReason: 1,
  existingTrackId: 1,
  derivedCleaned: 1,
  createdAt: 1,
  startedAt: 1,
  completedAt: 1,
  leaseUntil: 1,
  nextAttemptAt: 1,
} as const;

function asDate(value: unknown): Date | undefined {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value : undefined;
}

function iso(value: Date | undefined): string | null {
  return value ? value.toISOString() : null;
}

function duration(from: Date | undefined, to: Date | undefined): number | null {
  if (!from || !to) return null;
  return Math.max(0, to.getTime() - from.getTime());
}

export function evaluateOperation(snapshot: OperationSnapshot, now = new Date()): OperationSummary {
  const createdAt = asDate(snapshot.createdAt);
  const startedAt = asDate(snapshot.startedAt);
  const completedAt = asDate(snapshot.completedAt);
  const leaseUntil = asDate(snapshot.leaseUntil);
  const nextAttemptAt = asDate(snapshot.nextAttemptAt);
  const nowMs = now.getTime();
  const terminal = snapshot.state === 'done';
  const leaseActive = !terminal && Boolean(leaseUntil && leaseUntil.getTime() > nowMs);
  const leaseExpired = !terminal && Boolean(leaseUntil && leaseUntil.getTime() <= nowMs);
  const due = !terminal && (!nextAttemptAt || nextAttemptAt.getTime() <= nowMs);
  const stuckReasons: string[] = [];
  if (!terminal) {
    if (snapshot.kind === 'upload' && snapshot.state !== 'cleanup' && snapshot.attempts >= MAX_UPLOAD_ATTEMPTS) {
      stuckReasons.push('attempts_exhausted');
    }
    if (leaseExpired && due) stuckReasons.push('expired_lease_due');
    if (!leaseActive && nextAttemptAt && nowMs - nextAttemptAt.getTime() >= OPERATION_STUCK_AFTER_MS) {
      stuckReasons.push('overdue');
    }
    if (snapshot.state === 'cleanup' && snapshot.attempts >= MAX_UPLOAD_ATTEMPTS + 2) {
      stuckReasons.push('cleanup_retrying');
    }
  }
  const retryReason: OperationSummary['retryReason'] = terminal ? 'terminal' : leaseActive ? 'active_lease' : 'eligible';
  return {
    operationId: snapshot.operationId,
    kind: snapshot.kind,
    state: snapshot.state,
    result: snapshot.result ?? null,
    attempts: snapshot.attempts,
    lastErrorCode: snapshot.lastErrorCode ?? null,
    duplicateReason: snapshot.duplicateReason ?? null,
    existingTrackId: snapshot.existingTrackId ?? null,
    createdAt: iso(createdAt),
    startedAt: iso(startedAt),
    completedAt: iso(completedAt),
    waitMs: duration(createdAt, startedAt),
    processingMs: duration(startedAt, completedAt),
    leaseUntil: iso(leaseUntil),
    leaseActive,
    leaseExpired,
    due,
    stuckReasons,
    retryable: retryReason === 'eligible',
    retryReason,
  };
}

function stats(values: number[]): { min: number | null; avg: number | null; max: number | null } {
  if (!values.length) return { min: null, avg: null, max: null };
  return {
    min: Math.min(...values),
    avg: Math.round(values.reduce((sum, value) => sum + value, 0) / values.length),
    max: Math.max(...values),
  };
}

export function summarizeOperations(
  snapshots: OperationSnapshot[],
  database: string,
  targetFingerprint: string,
  now = new Date(),
): OperationsReport {
  const operations = snapshots.map((snapshot) => evaluateOperation(snapshot, now))
    .sort((left, right) => left.operationId.localeCompare(right.operationId));
  const byState: Record<string, number> = {};
  for (const operation of operations) byState[operation.state] = (byState[operation.state] ?? 0) + 1;
  const completed = operations.filter((operation) => operation.state === 'done');
  const waitValues = completed.map((operation) => operation.waitMs).filter((value): value is number => value !== null);
  const processingValues = completed.map((operation) => operation.processingMs).filter((value): value is number => value !== null);
  const stuck = operations.filter((operation) => operation.stuckReasons.length > 0);
  return {
    command: 'operations:report',
    database,
    targetFingerprint,
    generatedAt: now.toISOString(),
    counts: {
      total: operations.length,
      byState,
      done: completed.length,
      failed: operations.filter((operation) => operation.result === 'failed').length,
      stuck: stuck.length,
      retryable: operations.filter((operation) => operation.retryable).length,
    },
    timing: {
      completedCount: completed.length,
      waitMs: stats(waitValues),
      processingMs: stats(processingValues),
    },
    operations,
    stuck,
  };
}

function normalizeSnapshot(doc: Document): OperationSnapshot {
  return {
    operationId: String(doc.operationId),
    kind: doc.kind === 'delete' ? 'delete' : 'upload',
    state: String(doc.state),
    ...(doc.result === 'published' || doc.result === 'failed' ? { result: doc.result } : {}),
    attempts: typeof doc.attempts === 'number' ? doc.attempts : 0,
    ...(typeof doc.lastErrorCode === 'string' ? { lastErrorCode: doc.lastErrorCode } : {}),
    ...(typeof doc.duplicateReason === 'string' ? { duplicateReason: doc.duplicateReason } : {}),
    ...(typeof doc.existingTrackId === 'string' ? { existingTrackId: doc.existingTrackId } : {}),
    ...(typeof doc.derivedCleaned === 'boolean' ? { derivedCleaned: doc.derivedCleaned } : {}),
    ...(asDate(doc.createdAt) ? { createdAt: asDate(doc.createdAt) } : {}),
    ...(asDate(doc.startedAt) ? { startedAt: asDate(doc.startedAt) } : {}),
    ...(asDate(doc.completedAt) ? { completedAt: asDate(doc.completedAt) } : {}),
    ...(asDate(doc.leaseUntil) ? { leaseUntil: asDate(doc.leaseUntil) } : {}),
    ...(asDate(doc.nextAttemptAt) ? { nextAttemptAt: asDate(doc.nextAttemptAt) } : {}),
  };
}

export async function collectOperationsReport(
  db: Db,
  database: string,
  targetFingerprint: string,
  now = new Date(),
): Promise<OperationsReport> {
  const docs = await db.collection('mediaoperations').find({}, { projection: OPERATION_FIELDS }).toArray();
  return summarizeOperations(docs.map(normalizeSnapshot), database, targetFingerprint, now);
}

export async function planOperationRetry(
  db: Db,
  operationId: string,
  now = new Date(),
): Promise<OperationRetryPlan> {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(operationId)) throw new Error('Invalid operation ID');
  const doc = await db.collection('mediaoperations').findOne({ operationId }, { projection: OPERATION_FIELDS });
  if (!doc) return { operationId, eligible: false, reason: 'not_found', action: null, operation: null };
  const operation = evaluateOperation(normalizeSnapshot(doc), now);
  if (operation.retryReason === 'terminal') {
    return { operationId, eligible: false, reason: 'terminal', action: null, operation };
  }
  if (operation.retryReason === 'active_lease') {
    return { operationId, eligible: false, reason: 'active_lease', action: null, operation };
  }
  return {
    operationId,
    eligible: true,
    reason: 'eligible',
    action: operation.state === 'cleanup' ? 'retry_cleanup' : 'requeue',
    operation,
  };
}

export async function applyOperationRetry(
  db: Db,
  operationId: string,
  now = new Date(),
): Promise<{ updated: boolean; plan: OperationRetryPlan }> {
  const plan = await planOperationRetry(db, operationId, now);
  if (!plan.eligible || !plan.operation) return { updated: false, plan };
  const result = await db.collection('mediaoperations').updateOne({
    operationId,
    state: plan.operation.state,
    $or: [
      { leaseUntil: { $exists: false } },
      { leaseUntil: null },
      { leaseUntil: { $lte: now } },
    ],
  }, {
    $set: { nextAttemptAt: now },
    $unset: { leaseOwner: '', leaseToken: '', leaseUntil: '' },
  });
  return { updated: result.matchedCount === 1, plan };
}

export interface OperationsCliOptions {
  command: 'report' | 'retry';
  database: string;
  report: string;
  apply: boolean;
  operationId?: string;
  expectedFingerprint?: string;
}

export function parseOperationsArguments(argv: string[]): OperationsCliOptions {
  const command = argv[0];
  if (command !== 'report' && command !== 'retry') {
    throw new Error('Usage: operations.js report|retry --database <name> --report .local/migration-private/<new-file.json> [--operation-id <id> --apply --expected-fingerprint <sha256>]');
  }
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (!argument.startsWith('--')) throw new Error('Unexpected positional argument');
    const separator = argument.indexOf('=');
    const name = separator < 0 ? argument : argument.slice(0, separator);
    if (!['--database', '--report', '--operation-id', '--expected-fingerprint', '--apply'].includes(name)) {
      throw new Error(`Unknown option: ${name}`);
    }
    if (name === '--apply') {
      if (separator >= 0 || flags.has(name)) throw new Error('--apply does not accept a value or repeat');
      flags.add(name);
      continue;
    }
    if (values.has(name)) throw new Error(`Option supplied more than once: ${name}`);
    const value = separator >= 0 ? argument.slice(separator + 1) : argv[++index];
    if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`);
    values.set(name, value);
  }
  const database = values.get('--database');
  const report = values.get('--report');
  const operationId = values.get('--operation-id');
  const expectedFingerprint = values.get('--expected-fingerprint');
  const apply = flags.has('--apply');
  if (!database) throw new Error('--database is required');
  validateDatabaseName(database);
  if (!report) throw new Error('--report is required');
  if (command === 'report') {
    if (operationId || expectedFingerprint || apply) {
      throw new Error('--operation-id, --apply and --expected-fingerprint are valid only with retry');
    }
    return { command, database, report, apply: false };
  }
  if (!operationId || !/^[a-zA-Z0-9_-]{1,64}$/.test(operationId)) {
    throw new Error('--operation-id is required for retry');
  }
  if (apply) {
    if (!expectedFingerprint || !/^[a-f0-9]{64}$/.test(expectedFingerprint)) {
      throw new Error('retry --apply requires --expected-fingerprint from a reviewed dry-run');
    }
  } else if (expectedFingerprint) {
    throw new Error('--expected-fingerprint is valid only with --apply');
  }
  return {
    command,
    database,
    report,
    apply,
    operationId,
    ...(expectedFingerprint ? { expectedFingerprint } : {}),
  };
}
