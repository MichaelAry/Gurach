import { describe, expect, it } from 'vitest';
import {
  evaluateOperation,
  parseOperationsArguments,
  summarizeOperations,
  type OperationSnapshot,
} from './operations-report.js';

const base = new Date('2026-12-26T12:00:00.000Z');
const at = (ms: number) => new Date(base.getTime() + ms);

describe('operation diagnostics', () => {
  it('separates waiting time from processing duration and classifies stuck work', () => {
    const snapshots: OperationSnapshot[] = [
      {
        operationId: '00000000-0000-4000-8000-000000000001', kind: 'upload', state: 'done', result: 'published',
        attempts: 1, createdAt: base, startedAt: at(2_000), completedAt: at(7_000),
      },
      {
        operationId: '00000000-0000-4000-8000-000000000002', kind: 'delete', state: 'done', result: 'failed',
        attempts: 2, lastErrorCode: 'EIO', createdAt: base, startedAt: at(1_000), completedAt: at(4_000),
      },
      {
        operationId: '00000000-0000-4000-8000-000000000003', kind: 'upload', state: 'processing',
        attempts: 3, leaseUntil: at(-1_000), nextAttemptAt: at(-10 * 60_000),
        createdAt: base, startedAt: at(1_000),
      },
      {
        operationId: '00000000-0000-4000-8000-000000000004', kind: 'upload', state: 'cleanup', result: 'failed',
        attempts: 4, lastErrorCode: 'ENOSPC', leaseUntil: at(30_000), nextAttemptAt: at(5_000), createdAt: base,
      },
    ];
    const report = summarizeOperations(snapshots, 'gurach_test_ops', 'f'.repeat(64), at(10_000));
    expect(report.counts).toMatchObject({ total: 4, done: 2, failed: 2, stuck: 1, retryable: 1 });
    expect(report.counts.byState).toEqual({ processing: 1, done: 2, cleanup: 1 });
    expect(report.timing).toEqual({
      completedCount: 2,
      waitMs: { min: 1_000, avg: 1_500, max: 2_000 },
      processingMs: { min: 3_000, avg: 4_000, max: 5_000 },
    });
    const [done, failedDelete, stuck, activeCleanup] = report.operations;
    expect(done).toMatchObject({ waitMs: 2_000, processingMs: 5_000, retryable: false, retryReason: 'terminal' });
    expect(failedDelete).toMatchObject({ waitMs: 1_000, processingMs: 3_000, retryable: false, retryReason: 'terminal' });
    expect(stuck).toMatchObject({ retryable: true, retryReason: 'eligible' });
    expect(stuck?.stuckReasons).toEqual(expect.arrayContaining(['attempts_exhausted', 'expired_lease_due', 'overdue']));
    expect(activeCleanup).toMatchObject({ leaseActive: true, retryable: false, retryReason: 'active_lease' });
    expect(report.stuck.map((operation) => operation.operationId)).toEqual([stuck?.operationId]);
  });

  it('marks malformed or inconsistent timing as unavailable instead of inventing durations', () => {
    const summary = evaluateOperation({
      operationId: '00000000-0000-4000-8000-000000000005', kind: 'upload', state: 'queued',
      attempts: 0, createdAt: new Date('invalid'),
    }, base);
    expect(summary).toMatchObject({
      createdAt: null, startedAt: null, completedAt: null, waitMs: null, processingMs: null,
      leaseActive: false, leaseExpired: false, due: true, retryable: true,
    });
  });

  it('parses report and retry arguments conservatively', () => {
    expect(parseOperationsArguments([
      'report', '--database=gurach_test_01', '--report', '.local/migration-private/operations-report.json',
    ])).toEqual({
      command: 'report', database: 'gurach_test_01', report: '.local/migration-private/operations-report.json', apply: false,
    });
    expect(parseOperationsArguments([
      'retry', '--database', 'gurach_test_01', '--report', '.local/migration-private/retry.json',
      '--operation-id', '00000000-0000-4000-8000-000000000001', '--apply', '--expected-fingerprint', 'a'.repeat(64),
    ])).toMatchObject({ command: 'retry', apply: true, expectedFingerprint: 'a'.repeat(64) });
    for (const argv of [
      ['retry', '--database', 'gurach_test_01', '--report', 'report.json'],
      ['retry', '--database', 'gurach_test_01', '--report', 'report.json', '--operation-id', 'op', '--apply'],
      ['report', '--database', 'gurach_test_01', '--report', 'report.json', '--apply'],
      ['report', '--database', 'admin', '--report', 'report.json'],
      ['report', '--database', 'gurach_test_01', '--report', 'report.json', '--report', 'other.json'],
      ['report', '--database', 'gurach_test_01', '--report', 'report.json', '--unknown', 'x'],
    ]) expect(() => parseOperationsArguments(argv)).toThrow();
  });
});
