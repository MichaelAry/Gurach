import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readBackupManifest, type BackupManifest, type TreeManifest } from './backup.js';
import { sealBackup, unsealBackup } from './backup-archive.js';

const tempRoots: string[] = [];

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function treeDigest(files: { path: string; size: number; sha256: string }[]): string {
  const hash = createHash('sha256');
  for (const file of [...files].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))) {
    hash.update(`${file.path}\0${file.size}\0${file.sha256}\n`);
  }
  return hash.digest('hex');
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv = {}): string {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, LC_ALL: 'C', ...env },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} failed (${result.status ?? 'unknown'}): ${(result.stderr || '').slice(0, 500)}`);
  }
  return result.stdout;
}

async function privateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
}

async function writePrivateFile(file: string, content: string | Buffer): Promise<void> {
  await writeFile(file, content, { mode: 0o600 });
  await chmod(file, 0o600);
}

async function collectFileHashes(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const walk = async (directory: string, relative: string): Promise<void> => {
    for (const name of (await readdir(directory)).sort()) {
      const full = path.join(directory, name);
      const rel = relative ? `${relative}/${name}` : name;
      const stats = await stat(full);
      if (stats.isDirectory()) await walk(full, rel);
      else if (stats.isFile()) files[rel] = sha256(await readFile(full));
    }
  };
  await walk(root, '');
  return files;
}

async function treeManifest(root: string): Promise<TreeManifest> {
  const files: { path: string; size: number; sha256: string }[] = [];
  const walk = async (directory: string, relative: string): Promise<void> => {
    for (const name of (await readdir(directory)).sort()) {
      const full = path.join(directory, name);
      const rel = relative ? `${relative}/${name}` : name;
      const stats = await stat(full);
      if (stats.isDirectory()) await walk(full, rel);
      else if (stats.isFile()) {
        const data = await readFile(full);
        files.push({ path: rel, size: data.length, sha256: sha256(data) });
      }
    }
  };
  await walk(root, '');
  files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return {
    fileCount: files.length,
    totalBytes: files.reduce((sum, file) => sum + file.size, 0),
    sha256: treeDigest(files),
    files,
  };
}

async function createSyntheticBackup(root: string, backupId: string, payload: string): Promise<string> {
  const backupDir = path.join(root, `backup-${backupId}`);
  await privateDir(backupDir);
  await privateDir(path.join(backupDir, 'static', 'audio'));
  await privateDir(path.join(backupDir, 'staging', 'op-1'));
  await writePrivateFile(path.join(backupDir, 'static', 'audio', 'synthetic.mp3'), payload);
  await writePrivateFile(path.join(backupDir, 'staging', 'op-1', 'audio.upload'), `${payload}:original`);
  const staticManifest = await treeManifest(path.join(backupDir, 'static'));
  const stagingManifest = await treeManifest(path.join(backupDir, 'staging'));
  const now = new Date().toISOString();
  const manifest: BackupManifest = {
    schemaVersion: 1,
    backupId,
    createdAt: now,
    source: {
      database: 'gurach_test_archive',
      appVersion: { revision: 'synthetic-archive-revision', node: process.version },
    },
    consistency: {
      writersStopped: true,
      snapshotStartedAt: now,
      snapshotCompletedAt: now,
      databaseUnchanged: true,
      filesUnchanged: true,
      databaseDigest: sha256('synthetic-database'),
    },
    collections: [],
    documentCount: 0,
    media: { static: staticManifest, staging: stagingManifest },
    migration: { states: [], journalCount: 0, journalOutcomes: {}, journalDigest: sha256('') },
    quotas: {
      usersWithQuotaReady: 0, reservedEntries: 0, committedEntries: 0, reservedBytes: 0, committedBytes: 0,
    },
    unfinished: { mediaOperations: 0, mediaOperationStates: {}, pendingCacheEvents: 0 },
    keyring: { active: 'v1', keyIds: ['v1'], sha256: sha256('synthetic-keyring-metadata'), storage: 'separate' },
    quarantine: { present: false },
    retention: { days: 30, expiresAt: new Date(Date.now() + 86_400_000).toISOString() },
  };
  await writePrivateFile(path.join(backupDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return backupDir;
}

async function createGpgKeypair(root: string, label: string): Promise<{
  fingerprint: string;
  publicKey: string;
  secretKey: string;
}> {
  const keyRoot = path.join(root, `keys-${label}`);
  const home = path.join(keyRoot, 'home');
  const publicDir = path.join(keyRoot, 'public');
  const secretDir = path.join(keyRoot, 'secret');
  for (const dir of [keyRoot, home, publicDir, secretDir]) await privateDir(dir);
  const unique = randomUUID().slice(0, 8);
  const params = path.join(keyRoot, 'generate.params');
  await writePrivateFile(params, [
    '%no-protection',
    'Key-Type: eddsa',
    'Key-Curve: Ed25519',
    'Key-Usage: sign',
    'Subkey-Type: ecdh',
    'Subkey-Curve: Curve25519',
    'Subkey-Usage: encrypt',
    `Name-Real: Gurach Backup ${label} ${unique}`,
    `Name-Email: backup-${label.toLowerCase()}-${unique}@example.invalid`,
    'Expire-Date: 0',
    '%commit',
    '',
  ].join('\n'));
  const env = { GNUPGHOME: home };
  try {
    run('gpg', [
      '--batch', '--no-tty', '--homedir', home, '--pinentry-mode', 'loopback', '--passphrase', '',
      '--generate-key', params,
    ], env);
    const listed = run('gpg', ['--batch', '--no-tty', '--homedir', home, '--with-colons', '--list-keys'], env);
    const lines = listed.split('\n').map((line) => line.split(':'));
    const fprIndex = lines.findIndex((fields) => fields[0] === 'pub');
    const fingerprint = lines.slice(fprIndex + 1).find((fields) => fields[0] === 'fpr')?.[9]?.trim() ?? '';
    if (!/^[A-F0-9]{40,64}$/.test(fingerprint)) throw new Error('Could not read synthetic GPG fingerprint');
    const publicKey = path.join(publicDir, `${label}.asc`);
    const secretKey = path.join(secretDir, `${label}.asc`);
    await writePrivateFile(publicKey, run('gpg', [
      '--batch', '--no-tty', '--homedir', home, '--armor', '--export', fingerprint,
    ], env));
    await writePrivateFile(secretKey, run('gpg', [
      '--batch', '--no-tty', '--homedir', home, '--pinentry-mode', 'loopback', '--passphrase', '',
      '--armor', '--export-secret-keys', fingerprint,
    ], env));
    return { fingerprint, publicKey, secretKey };
  } finally {
    spawnSync('gpgconf', ['--kill', 'all'], { env: { ...process.env, GNUPGHOME: home, LC_ALL: 'C' }, stdio: 'ignore' });
  }
}

afterEach(async () => {
  for (const root of tempRoots.splice(0)) {
    if (root.startsWith(path.join(os.tmpdir(), 'gurach-archive-test-'))) {
      await rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
  }
});

describe('encrypted backup archive procedure (GnuPG OpenPGP sandbox)', () => {
  it('isolates keys, rejects foreign keys and restores old and new archives across rotation', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'gurach-archive-test-'));
    await chmod(root, 0o700);
    tempRoots.push(root);
    const sealedDir = path.join(root, 'sealed');
    const restoredDir = path.join(root, 'restored');
    await privateDir(sealedDir);
    await privateDir(restoredDir);

    const original = await createSyntheticBackup(root, 'synthetic-backup-a', 'synthetic audio payload A');
    const originalHashes = await collectFileHashes(original);
    const keyA = await createGpgKeypair(root, 'A');

    const outputA = path.join(sealedDir, 'backup-a.tar.gz.gpg');
    const sealedA = await sealBackup({
      backupDir: original,
      recipientKeyFiles: [keyA.publicKey],
      outputFile: outputA,
    });
    expect(sealedA.recipientFingerprints).toEqual([keyA.fingerprint]);
    expect(sealedA.toolVersion).toMatch(/GnuPG/);
    expect((await stat(outputA)).mode & 0o077).toBe(0);
    expect((await stat(sealedA.sealManifestFile)).mode & 0o077).toBe(0);
    expect(await readdir(sealedDir)).toEqual(['backup-a.tar.gz.gpg', 'backup-a.tar.gz.gpg.seal.json']);
    const ciphertext = await readFile(outputA);
    expect(sha256(ciphertext)).toBe(sealedA.archiveSha256);
    expect(ciphertext.includes(Buffer.from('synthetic audio payload A'))).toBe(false);
    const sealManifest = JSON.parse(await readFile(sealedA.sealManifestFile, 'utf8')) as {
      recipients: { fingerprints: string[] };
      archive: { sha256: string };
      tool: { name: string; format: string };
    };
    expect(sealManifest).toMatchObject({
      tool: { name: 'GnuPG', format: 'OpenPGP' },
      archive: { sha256: sealedA.archiveSha256 },
      recipients: { fingerprints: [keyA.fingerprint] },
    });

    const badRecipientOutput = path.join(sealedDir, 'secret-as-recipient.tar.gz.gpg');
    await expect(sealBackup({
      backupDir: original,
      recipientKeyFiles: [keyA.secretKey],
      outputFile: badRecipientOutput,
    })).rejects.toThrow(/public key/);
    await expect(stat(badRecipientOutput)).rejects.toMatchObject({ code: 'ENOENT' });

    const restoredA = await unsealBackup({
      archiveFile: outputA,
      secretKeyFile: keyA.secretKey,
      outputDir: path.join(restoredDir, 'a'),
      sealManifestFile: sealedA.sealManifestFile,
    });
    expect(restoredA).toMatchObject({
      backupId: 'synthetic-backup-a',
      sealManifestVerified: true,
      recipientFingerprints: [keyA.fingerprint],
    });
    expect(restoredA.secretKeyFingerprints).toContain(keyA.fingerprint);
    expect(await collectFileHashes(path.join(restoredDir, 'a'))).toEqual(originalHashes);
    expect(await readdir(path.join(restoredDir, 'a'))).not.toContain('A.asc');
    expect((await readBackupManifest(path.join(restoredDir, 'a'))).backupId).toBe('synthetic-backup-a');

    const keyB = await createGpgKeypair(root, 'B');
    await expect(unsealBackup({
      archiveFile: outputA,
      secretKeyFile: keyB.secretKey,
      outputDir: path.join(restoredDir, 'wrong-b'),
      sealManifestFile: sealedA.sealManifestFile,
    })).rejects.toThrow(/not a recipient/);
    await expect(unsealBackup({
      archiveFile: outputA,
      secretKeyFile: keyB.secretKey,
      outputDir: path.join(restoredDir, 'wrong-b-no-manifest'),
    })).rejects.toThrow(/^Archive could not be decrypted with the supplied secret key \(exit \d+; [A-Z_,a-z=0-9 ]*NO_SECKEY[A-Z_,a-z=0-9 ]*\)$/);
    await expect(stat(path.join(restoredDir, 'wrong-b'))).rejects.toMatchObject({ code: 'ENOENT' });

    const postRotation = await createSyntheticBackup(root, 'synthetic-backup-b', 'synthetic audio payload B');
    const outputB = path.join(sealedDir, 'backup-b.tar.gz.gpg');
    const sealedB = await sealBackup({
      backupDir: postRotation,
      recipientKeyFiles: [keyB.publicKey],
      outputFile: outputB,
    });
    expect(sealedB.recipientFingerprints).toEqual([keyB.fingerprint]);
    const restoredB = await unsealBackup({
      archiveFile: outputB,
      secretKeyFile: keyB.secretKey,
      outputDir: path.join(restoredDir, 'b'),
      sealManifestFile: sealedB.sealManifestFile,
    });
    expect(restoredB).toMatchObject({ backupId: 'synthetic-backup-b', sealManifestVerified: true });
    expect(await collectFileHashes(path.join(restoredDir, 'b'))).toEqual(await collectFileHashes(postRotation));
    await expect(unsealBackup({
      archiveFile: outputB,
      secretKeyFile: keyA.secretKey,
      outputDir: path.join(restoredDir, 'old-key-on-new'),
      sealManifestFile: sealedB.sealManifestFile,
    })).rejects.toThrow(/not a recipient/);

    // The pre-rotation archive remains recoverable with its retired key.
    const restoredOldAfterRotation = await unsealBackup({
      archiveFile: outputA,
      secretKeyFile: keyA.secretKey,
      outputDir: path.join(restoredDir, 'a-after-rotation'),
      sealManifestFile: sealedA.sealManifestFile,
    });
    expect(restoredOldAfterRotation.backupId).toBe('synthetic-backup-a');

    // Overlapping rotation window: encrypt to both recipients; either secret key opens it.
    const outputBoth = path.join(sealedDir, 'backup-ab.tar.gz.gpg');
    const sealedBoth = await sealBackup({
      backupDir: postRotation,
      recipientKeyFiles: [keyA.publicKey, keyB.publicKey],
      outputFile: outputBoth,
    });
    expect(sealedBoth.recipientFingerprints).toEqual([keyA.fingerprint, keyB.fingerprint].sort());
    for (const [name, secretKey] of [['a', keyA.secretKey], ['b', keyB.secretKey]] as const) {
      const opened = await unsealBackup({
        archiveFile: outputBoth,
        secretKeyFile: secretKey,
        outputDir: path.join(restoredDir, `both-${name}`),
        sealManifestFile: sealedBoth.sealManifestFile,
      });
      expect(opened).toMatchObject({ backupId: 'synthetic-backup-b', sealManifestVerified: true });
    }

    const tampered = path.join(sealedDir, 'tampered.tar.gz.gpg');
    const tamperedBytes = Buffer.from(ciphertext);
    tamperedBytes[tamperedBytes.length - 1] ^= 0x01;
    await writePrivateFile(tampered, tamperedBytes);
    await expect(unsealBackup({
      archiveFile: tampered,
      secretKeyFile: keyA.secretKey,
      outputDir: path.join(restoredDir, 'tampered'),
      sealManifestFile: sealedA.sealManifestFile,
    })).rejects.toThrow(/checksum/);
    await expect(stat(path.join(restoredDir, 'tampered'))).rejects.toMatchObject({ code: 'ENOENT' });
  }, 60_000);
});
