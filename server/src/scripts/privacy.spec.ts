import { afterEach, describe, expect, it } from 'vitest';
import { chmod, lstat, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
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
      '--report', '.local/migration-private/reapply.json', '--ledger', '.local/migration-private/ledger.json',
    ])).toThrow(/--username is not valid/);
    expect(parsePrivacyArguments([
      'privacy:delete', '--database', 'gurach_test_01', '--username', 'owner_one',
      '--report', '.local/migration-private/delete.json', '--ledger', '.local/migration-private/ledger.json',
    ])).toMatchObject({ command: 'privacy:delete', apply: false, username: 'owner_one' });
    expect(parsePrivacyArguments([
      'privacy:reapply', '--database', 'gurach_test_01',
      '--report', '.local/migration-private/reapply.json', '--ledger', '.local/migration-private/ledger.json',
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

  it('keeps a private deletion ledger with hashed identities and idempotent entries', async () => {
    const directory = await tempPrivateDir();
    const ledgerPath = path.join(directory, 'ledger.json');
    const entry = createDeletionLedgerEntry({ userId: 'a'.repeat(24), username: 'Synthetic_Owner', databaseName: 'gurach_test_01' });
    await appendDeletionLedger(ledgerPath, entry);
    expect((await lstat(ledgerPath)).mode & 0o777).toBe(0o600);
    const raw = await readFile(ledgerPath, 'utf8');
    expect(raw).not.toContain('synthetic_owner');
    expect(raw).toContain(entry.usernameHash);
    const repeated = await appendDeletionLedger(ledgerPath, {
      ...entry, deletionId: 'b'.repeat(36), deletedAt: new Date().toISOString(),
    });
    expect(repeated.deletions).toHaveLength(1);
    expect((await readDeletionLedger(ledgerPath)).deletions).toEqual([entry]);
  });
});
