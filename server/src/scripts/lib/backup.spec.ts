import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyRetention, backupStatus, planRetention } from './backup.js';

describe('backup retention and overdue signal', () => {
  let root: string;
  let catalog: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'gurach-backup-unit-'));
    await chmod(root, 0o700);
    catalog = path.join(root, 'catalog');
    await mkdir(catalog, { mode: 0o700 });
    await chmod(catalog, 0o700);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function writeBackup(id: string, completedAt: string, expiresAt: string): Promise<void> {
    const dir = path.join(catalog, id);
    await mkdir(dir, { mode: 0o700 });
    await writeFile(
      path.join(dir, 'manifest.json'),
      `${JSON.stringify({
        schemaVersion: 1,
        backupId: id,
        createdAt: completedAt,
        consistency: { snapshotCompletedAt: completedAt },
        retention: { expiresAt },
      })}\n`,
      { mode: 0o600 },
    );
  }

  it('signals a missing, stale or expired latest backup without exposing secrets', async () => {
    const missing = await backupStatus(catalog, { now: new Date('2026-12-26T10:00:00Z') });
    expect(missing).toMatchObject({ ok: false, overdue: true, validBackups: 0, latest: null });

    await writeBackup('2026-12-26T09-50-00-000Z-a', '2026-12-26T09:50:00.000Z', '2026-12-27T09:50:00.000Z');
    const fresh = await backupStatus(catalog, {
      now: new Date('2026-12-26T10:00:00Z'),
      maxAgeMinutes: 15,
    });
    expect(fresh).toMatchObject({ ok: true, overdue: false, validBackups: 1 });
    expect(fresh.latest).toMatchObject({ backupId: '2026-12-26T09-50-00-000Z-a', ageMs: 10 * 60_000, expired: false });

    const stale = await backupStatus(catalog, {
      now: new Date('2026-12-26T10:06:00Z'),
      maxAgeMinutes: 15,
    });
    expect(stale).toMatchObject({ ok: false, overdue: true });
    expect(stale.latest?.ageMs).toBe(16 * 60_000);

    const expired = await backupStatus(catalog, {
      now: new Date('2026-12-27T10:00:00Z'),
      maxAgeMinutes: 25 * 60,
    });
    expect(expired).toMatchObject({ ok: false, overdue: false });
    expect(expired.latest?.expired).toBe(true);

    await mkdir(path.join(catalog, '2026-12-26T09-51-00-000Z-invalid'), { mode: 0o700 });
    const withInvalid = await backupStatus(catalog, { now: new Date('2026-12-26T10:00:00Z') });
    expect(withInvalid).toMatchObject({ validBackups: 1, invalidBackups: 1 });
  });

  it('only prunes expired non-newest backups after a matching reviewed fingerprint', async () => {
    await writeBackup('2026-12-24T10-00-00-000Z-a', '2026-12-24T10:00:00.000Z', '2026-12-25T10:00:00.000Z');
    await writeBackup('2026-12-26T10-00-00-000Z-b', '2026-12-26T10:00:00.000Z', '2026-12-27T10:00:00.000Z');
    const invalidDir = path.join(catalog, '2026-12-23T10-00-00-000Z-invalid');
    await mkdir(invalidDir, { mode: 0o700 });
    const now = new Date('2026-12-28T10:00:00Z');

    const plan = await planRetention(catalog, { now });
    expect(plan.newest).toBe('2026-12-26T10-00-00-000Z-b');
    expect(plan.eligible.map((entry) => entry.backupId)).toEqual(['2026-12-24T10-00-00-000Z-a']);
    expect(plan.protected).toContain('2026-12-26T10-00-00-000Z-b');
    expect(plan.fingerprint).toMatch(/^[a-f0-9]{64}$/);

    await expect(applyRetention(catalog, '0'.repeat(64), { now })).rejects.toThrow(/plan changed/i);
    const applied = await applyRetention(catalog, plan.fingerprint, { now });
    expect(applied.removed).toEqual(['2026-12-24T10-00-00-000Z-a']);
    const after = await planRetention(catalog, { now });
    expect(after.eligible).toEqual([]);
    expect(after.protected).toContain('2026-12-26T10-00-00-000Z-b');

    const newestExpired = await planRetention(catalog, { now: new Date('2026-12-30T10:00:00Z') });
    expect(newestExpired.eligible).toEqual([]);
    expect(newestExpired.protected).toContain('2026-12-26T10-00-00-000Z-b');
  });
});
