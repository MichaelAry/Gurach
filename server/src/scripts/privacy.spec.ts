import { afterEach, describe, expect, it } from 'vitest';
import { chmod, lstat, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  appendDeletionLedger,
  createDeletionLedgerEntry,
  ensureOwnerOnlyDirectory,
  readDeletionLedger,
  rewritePrivateJsonFile,
  writePrivateJsonFile,
} from './lib/privacy-operations.js';
import { parsePrivacyArguments } from './privacy.js';

const tempDirs: string[] = [];
async function tempPrivateDir(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'gurach-privacy-'));
  tempDirs.push(directory);
  await chmod(directory, 0o700);
  return directory;
}

afterEach(async () => {
  while (tempDirs.length) {
    const directory = tempDirs.pop()!;
    await chmod(directory, 0o700).catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
});

describe('privacy CLI safety', () => {
  it('restricts operations to isolated databases and private report paths', () => {
    expect(() => parsePrivacyArguments([
      'privacy:export', '--database', 'gurach', '--username', 'owner_one', '--report', '.local/migration-private/export.json',
    ])).toThrow(/gurach_test_/);
    expect(() => parsePrivacyArguments([
      'privacy:export', '--database', 'gurach_test_01', '--username', 'owner_one', '--report', 'docs/export.json',
    ])).toThrow(/migration-private/);
    expect(() => parsePrivacyArguments([
      'privacy:export', '--database', 'gurach_test_01', '--username', 'owner_one', '--report', '.local/migration-private/export.json', '--apply',
    ])).toThrow(/--apply is not valid/);
  });

  it('requires reviewed fingerprints and a private ledger for deletion and restore reapplication', () => {
    expect(() => parsePrivacyArguments([
      'privacy:delete', '--database', 'gurach_test_01', '--username', 'owner_one', '--report', '.local/migration-private/delete.json',
    ])).toThrow(/--ledger/);
    expect(() => parsePrivacyArguments([
      'privacy:delete', '--database', 'gurach_test_01', '--username', 'owner_one',
      '--report', '.local/migration-private/delete.json', '--ledger', '.local/migration-private/ledger.json', '--apply',
    ])).toThrow(/expected-fingerprint/);
    expect(() => parsePrivacyArguments([
      'privacy:delete', '--database', 'gurach_test_01', '--username', 'owner_one',
      '--report', '.local/migration-private/delete.json', '--ledger', '.local/migration-private/ledger.json',
      '--apply', '--expected-fingerprint', 'A'.repeat(64),
    ])).toThrow(/lowercase SHA-256/);
    expect(() => parsePrivacyArguments([
      'privacy:reapply', '--database', 'gurach_test_01', '--username', 'owner_one',
      '--report', '.local/migration-private/reapply.json', '--ledger', '.local/migration-private/reapply-ledger.json',
    ])).toThrow(/--username is not valid/);
    expect(parsePrivacyArguments([
      'privacy:delete', '--database', 'gurach_test_01', '--username', 'owner_one',
      '--report', '.local/migration-private/delete.json', '--ledger', '.local/migration-private/ledger.json',
    ])).toMatchObject({ command: 'privacy:delete', apply: false, username: 'owner_one' });
    expect(parsePrivacyArguments([
      'privacy:reapply', '--database', 'gurach_test_01',
      '--report', '.local/migration-private/reapply.json', '--ledger', '.local/migration-private/reapply-ledger.json',
      '--apply', '--expected-fingerprint', 'a'.repeat(64),
    ])).toMatchObject({ command: 'privacy:reapply', apply: true, expectedFingerprint: 'a'.repeat(64) });
  });
});

describe('private privacy artifacts', () => {
  it('creates owner-only reports once and rejects non-private paths or reuse', async () => {
    const directory = await tempPrivateDir();
    const report = path.join(directory, 'report.json');
    await writePrivateJsonFile(report, { synthetic: true });
    expect((await lstat(report)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(report, 'utf8'))).toEqual({ synthetic: true });
    await expect(writePrivateJsonFile(report, { synthetic: false })).rejects.toThrow();
    await rewritePrivateJsonFile(report, { updated: true });
    expect(JSON.parse(await readFile(report, 'utf8'))).toEqual({ updated: true });

    const openDirectory = await tempPrivateDir();
    await chmod(openDirectory, 0o755);
    await expect(writePrivateJsonFile(path.join(openDirectory, 'report.json'), {})).rejects.toThrow(/owner-only/);
    await expect(ensureOwnerOnlyDirectory(openDirectory)).rejects.toThrow(/owner-only/);

    const linkDirectory = await tempPrivateDir();
    const link = path.join(linkDirectory, 'report.json');
    await symlink(path.join(linkDirectory, 'target.json'), link);
    await expect(writePrivateJsonFile(link, {})).rejects.toThrow(/non-symlink/);
  });

  it('binds each deletion ledger entry only to an immutable canonical account id', async () => {
    const directory = await tempPrivateDir();
    const ledgerPath = path.join(directory, 'ledger.json');
    const userId = 'a'.repeat(24);
    const entry = createDeletionLedgerEntry({ userId, databaseName: 'gurach_test_01' });
    expect(entry).toEqual({
      deletionId: expect.any(String), userId, deletedAt: expect.any(String), sourceDatabase: 'gurach_test_01',
    });
    expect(entry).not.toHaveProperty('usernameHash');
    expect(() => createDeletionLedgerEntry({ userId: 'not-an-id', databaseName: 'gurach_test_01' }))
      .toThrow(/immutable account id/);
    expect(() => createDeletionLedgerEntry({ userId: 'A'.repeat(24), databaseName: 'gurach_test_01' }))
      .toThrow(/immutable account id/);
    expect(() => createDeletionLedgerEntry({ userId: 'g'.repeat(24), databaseName: 'gurach_test_01' }))
      .toThrow(/immutable account id/);
    await appendDeletionLedger(ledgerPath, entry);
    expect((await lstat(ledgerPath)).mode & 0o777).toBe(0o600);
    const raw = await readFile(ledgerPath, 'utf8');
    expect(raw).not.toContain('usernameHash');
    expect(raw).toContain(userId);
    const repeated = await appendDeletionLedger(ledgerPath, {
      ...entry, deletionId: 'b'.repeat(36), deletedAt: new Date().toISOString(),
    });
    expect(repeated.deletions).toHaveLength(1);
    expect((await readDeletionLedger(ledgerPath)).deletions).toEqual([entry]);
  });

  it('reads legacy v1 ledgers without trusting their username hash and drops it on rewrite', async () => {
    const directory = await tempPrivateDir();
    const ledgerPath = path.join(directory, 'legacy-ledger.json');
    const legacyUserId = '1'.repeat(24);
    const legacy = {
      version: 1,
      deletions: [{
        deletionId: 'c'.repeat(36),
        userId: legacyUserId,
        usernameHash: 'd'.repeat(64),
        deletedAt: '2026-12-26T10:00:00.000Z',
        sourceDatabase: 'gurach_test_01',
      }],
    };
    await writeFile(ledgerPath, `${JSON.stringify(legacy)}\n`, { mode: 0o600 });
    const read = await readDeletionLedger(ledgerPath);
    expect(read).toEqual({
      version: 2,
      deletions: [{
        deletionId: 'c'.repeat(36),
        userId: legacyUserId,
        deletedAt: '2026-12-26T10:00:00.000Z',
        sourceDatabase: 'gurach_test_01',
      }],
    });
    const second = createDeletionLedgerEntry({ userId: '2'.repeat(24), databaseName: 'gurach_test_01' });
    await appendDeletionLedger(ledgerPath, second);
    const rewritten = await readFile(ledgerPath, 'utf8');
    expect(rewritten).not.toContain('usernameHash');
    expect(JSON.parse(rewritten)).toMatchObject({ version: 2 });
  });

  it('rejects corrupt, duplicate or insecure ledgers without silently dropping tombstones', async () => {
    const directory = await tempPrivateDir();
    const ledgerPath = path.join(directory, 'ledger.json');
    await writeFile(ledgerPath, '{not-json', { mode: 0o600 });
    await expect(readDeletionLedger(ledgerPath)).rejects.toThrow(/not valid JSON/);
    const duplicate = {
      version: 2,
      deletions: [
        { deletionId: 'a'.repeat(36), userId: '1'.repeat(24), deletedAt: new Date().toISOString(), sourceDatabase: 'gurach_test_01' },
        { deletionId: 'b'.repeat(36), userId: '1'.repeat(24), deletedAt: new Date().toISOString(), sourceDatabase: 'gurach_test_01' },
      ],
    };
    await writeFile(ledgerPath, `${JSON.stringify(duplicate)}\n`, { mode: 0o600 });
    await expect(readDeletionLedger(ledgerPath)).rejects.toThrow(/duplicate/);
    const insecure = {
      version: 2,
      deletions: [{ deletionId: 'a'.repeat(36), userId: '1'.repeat(24), deletedAt: new Date().toISOString(), sourceDatabase: 'gurach_test_01' }],
    };
    await writeFile(ledgerPath, `${JSON.stringify(insecure)}\n`, { mode: 0o600 });
    await chmod(ledgerPath, 0o644);
    await expect(readDeletionLedger(ledgerPath)).rejects.toThrow(/owner-only/);
  });

  it('keeps the previous ledger intact on lock, permission or serialization failure', async () => {
    const directory = await tempPrivateDir();
    const ledgerPath = path.join(directory, 'ledger.json');
    const original = createDeletionLedgerEntry({ userId: '3'.repeat(24), databaseName: 'gurach_test_01' });
    await appendDeletionLedger(ledgerPath, original);
    const before = await readFile(ledgerPath, 'utf8');
    const next = createDeletionLedgerEntry({ userId: '4'.repeat(24), databaseName: 'gurach_test_01' });

    await writeFile(`${ledgerPath}.lock`, 'operator inspection', { mode: 0o600 });
    await expect(appendDeletionLedger(ledgerPath, next)).rejects.toThrow(/locked/);
    expect(await readFile(ledgerPath, 'utf8')).toBe(before);
    await rm(`${ledgerPath}.lock`);

    await chmod(directory, 0o500);
    await expect(appendDeletionLedger(ledgerPath, next)).rejects.toThrow();
    await chmod(directory, 0o700);
    expect(await readFile(ledgerPath, 'utf8')).toBe(before);
    expect((await readdir(directory)).sort()).toEqual(['ledger.json']);

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    await expect(rewritePrivateJsonFile(ledgerPath, circular)).rejects.toThrow();
    expect(await readFile(ledgerPath, 'utf8')).toBe(before);
    expect((await readdir(directory)).sort()).toEqual(['ledger.json']);
  });
});
