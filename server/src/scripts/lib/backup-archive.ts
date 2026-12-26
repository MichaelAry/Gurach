import { createHash, randomUUID } from 'node:crypto';
import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { constants } from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  unlink,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readBackupManifest } from './backup.js';

const MAX_KEY_FILE_BYTES = 64 * 1024;
const FINGERPRINT = /^[A-F0-9]{40,64}$/;
const COMMAND_TIMEOUT_MS = 120_000;

export interface SealBackupOptions {
  backupDir: string;
  recipientKeyFiles: string[];
  outputFile: string;
  sealManifestFile?: string;
  now?: Date;
  gpgPath?: string;
  tarPath?: string;
  gpgconfPath?: string;
}

export interface SealManifest {
  schemaVersion: 1;
  backupId: string;
  backupManifestSha256: string;
  createdAt: string;
  tool: {
    name: 'GnuPG';
    format: 'OpenPGP';
    version: string;
    container: 'tar+gzip';
  };
  archive: {
    file: string;
    sha256: string;
    size: number;
  };
  recipients: {
    fingerprints: string[];
  };
}

export interface SealBackupResult {
  backupId: string;
  outputFile: string;
  sealManifestFile: string;
  archiveSha256: string;
  archiveSize: number;
  recipientFingerprints: string[];
  toolVersion: string;
}

export interface UnsealBackupOptions {
  archiveFile: string;
  secretKeyFile: string;
  outputDir: string;
  sealManifestFile?: string;
  gpgPath?: string;
  tarPath?: string;
  gpgconfPath?: string;
}

export interface UnsealBackupResult {
  backupId: string;
  outputDir: string;
  archiveSha256: string;
  archiveSize: number;
  secretKeyFingerprints: string[];
  recipientFingerprints: string[] | null;
  sealManifestVerified: boolean;
}

function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function isInside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

async function lstatOrUndefined(filePath: string) {
  try {
    return await lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function assertExistingRealDirectory(dirPath: string, label: string): Promise<string> {
  const stats = await lstat(dirPath);
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error(`${label} must be a real directory`);
  if (typeof process.getuid === 'function' && stats.uid !== process.getuid()) {
    throw new Error(`${label} must be owned by the service user`);
  }
  return realpath(dirPath);
}

async function assertPrivateDirectory(dirPath: string, label: string): Promise<string> {
  const stats = await lstat(dirPath);
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error(`${label} must be a real directory`);
  if (typeof process.getuid === 'function' && stats.uid !== process.getuid()) {
    throw new Error(`${label} must be owned by the service user`);
  }
  if ((stats.mode & 0o077) !== 0) throw new Error(`${label} must have owner-only permissions`);
  return realpath(dirPath);
}

async function assertPrivateKeyFile(filePath: string, label: string): Promise<string> {
  if (!path.isAbsolute(filePath)) throw new Error(`${label} path must be absolute`);
  const stats = await lstat(filePath);
  if (!stats.isFile() || stats.isSymbolicLink()) throw new Error(`${label} must be a regular file`);
  if (typeof process.getuid === 'function' && stats.uid !== process.getuid()) {
    throw new Error(`${label} must be owned by the service user`);
  }
  if ((stats.mode & 0o077) !== 0) throw new Error(`${label} must have owner-only permissions`);
  if (stats.size === 0 || stats.size > MAX_KEY_FILE_BYTES) throw new Error(`${label} has an invalid size`);
  return filePath;
}

async function readRegularFile(filePath: string, maxBytes: number, label: string): Promise<Buffer> {
  const stats = await lstat(filePath);
  if (!stats.isFile() || stats.isSymbolicLink()) throw new Error(`${label} must be a regular file`);
  if (stats.size === 0 || stats.size > maxBytes) throw new Error(`${label} has an invalid size`);
  const handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

async function assertPrivateTree(rootDir: string, label: string): Promise<void> {
  const rootStats = await lstat(rootDir);
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) throw new Error(`${label} must be a real directory`);
  if (typeof process.getuid === 'function' && rootStats.uid !== process.getuid()) {
    throw new Error(`${label} must be owned by the service user`);
  }
  if ((rootStats.mode & 0o077) !== 0) throw new Error(`${label} must have owner-only permissions`);
  const walk = async (directory: string): Promise<void> => {
    for (const name of await readdir(directory)) {
      const entryPath = path.join(directory, name);
      const stats = await lstat(entryPath);
      if (stats.isSymbolicLink()) throw new Error(`${label} contains a symbolic link`);
      if (stats.isDirectory()) {
        if (typeof process.getuid === 'function' && stats.uid !== process.getuid()) {
          throw new Error(`${label} directory must be owned by the service user`);
        }
        if ((stats.mode & 0o077) !== 0) throw new Error(`${label} directory must have owner-only permissions`);
        await walk(entryPath);
      } else if (stats.isFile()) {
        if (typeof process.getuid === 'function' && stats.uid !== process.getuid()) {
          throw new Error(`${label} file must be owned by the service user`);
        }
        if ((stats.mode & 0o077) !== 0) throw new Error(`${label} file must have owner-only permissions`);
      } else {
        throw new Error(`${label} contains an unsupported filesystem entry`);
      }
    }
  };
  await walk(rootDir);
}

async function hashFile(filePath: string): Promise<{ size: number; sha256: string }> {
  const handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let size = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      size += bytesRead;
    }
    return { size, sha256: hash.digest('hex') };
  } finally {
    await handle.close();
  }
}

async function copyFileExclusive(sourcePath: string, destinationPath: string): Promise<{ size: number; sha256: string }> {
  const sourceHandle = await open(sourcePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  const destinationHandle = await open(
    destinationPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let size = 0;
    for (;;) {
      const { bytesRead } = await sourceHandle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      size += bytesRead;
      let offset = 0;
      while (offset < bytesRead) {
        const { bytesWritten } = await destinationHandle.write(buffer, offset, bytesRead - offset, null);
        if (bytesWritten <= 0) throw new Error('Could not write encrypted backup archive');
        offset += bytesWritten;
      }
    }
    await destinationHandle.sync();
    return { size, sha256: hash.digest('hex') };
  } finally {
    await sourceHandle.close();
    await destinationHandle.close();
  }
}

async function writePrivateJson(filePath: string, value: unknown): Promise<void> {
  const handle = await open(
    filePath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function run(
  command: string,
  args: string[],
  options: SpawnSyncOptions = {},
): ReturnType<typeof spawnSync> & { stdout: string; stderr: string } {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: COMMAND_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, LC_ALL: 'C' },
    ...options,
  });
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new Error(`Required standard tool ${command} is unavailable`);
    throw new Error(`Command ${command} could not run (${code ?? 'error'})`);
  }
  return result as ReturnType<typeof spawnSync> & { stdout: string; stderr: string };
}

function binary(options: { gpgPath?: string; tarPath?: string; gpgconfPath?: string }) {
  return {
    gpg: options.gpgPath?.trim() || process.env.GPG_PATH?.trim() || 'gpg',
    tar: options.tarPath?.trim() || process.env.TAR_PATH?.trim() || 'tar',
    gpgconf: options.gpgconfPath?.trim() || process.env.GPGCONF_PATH?.trim() || 'gpgconf',
  };
}

function killAgents(gpgconfPath: string, home: string): void {
  try {
    spawnSync(gpgconfPath, ['--kill', 'all'], {
      env: { ...process.env, GNUPGHOME: home, LC_ALL: 'C' },
      stdio: 'ignore',
      timeout: 5000,
    });
  } catch {
    // Best-effort cleanup of the isolated agent.
  }
}

function gpgFingerprints(gpgPath: string, home: string, secret: boolean): string[] {
  const result = run(gpgPath, [
    '--batch', '--no-tty', '--homedir', home, '--with-colons',
    secret ? '--list-secret-keys' : '--list-keys',
  ]);
  if (result.status !== 0) throw new Error('Could not read GPG key fingerprints');
  const lines = result.stdout.split('\n').map((line) => line.split(':')).filter((fields) => fields.length > 1);
  const fingerprints = new Set<string>();
  let afterPrimary = false;
  for (const fields of lines) {
    if (fields[0] === 'pub' || fields[0] === 'sec') {
      afterPrimary = true;
      continue;
    }
    if (fields[0] === 'sub' || fields[0] === 'ssb') {
      afterPrimary = false;
      continue;
    }
    if (fields[0] === 'fpr' && afterPrimary) {
      const fingerprint = fields[9]?.trim();
      if (fingerprint && FINGERPRINT.test(fingerprint)) fingerprints.add(fingerprint);
      afterPrimary = false;
    }
  }
  return [...fingerprints].sort();
}

function gpgVersion(gpgPath: string): string {
  const result = run(gpgPath, ['--version']);
  if (result.status !== 0) throw new Error('GnuPG version could not be determined');
  const firstLine = result.stdout.split('\n')[0]?.trim();
  if (!firstLine) throw new Error('GnuPG version could not be determined');
  return firstLine;
}

function gpgDecryptionStatus(output: string): string {
  const statuses = new Set<string>();
  for (const line of output.split('\n')) {
    const status = /^\[GNUPG:\] (NO_SECKEY|DECRYPTION_FAILED|BAD_PASSPHRASE|MISSING_PASSPHRASE|BADMDC)(?: |$)/.exec(line);
    if (status) statuses.add(status[1]);
    const failure = /^\[GNUPG:\] (?:ERROR|FAILURE) (pkdecrypt_failed|decrypt) (\d{1,10})$/.exec(line);
    if (failure) statuses.add(`${failure[1]}=${failure[2]}`);
  }
  return statuses.size ? `; ${[...statuses].join(', ')}` : '';
}

function importKey(gpgPath: string, home: string, keyFile: string, label: string): void {
  const result = run(gpgPath, [
    '--batch', '--no-tty', '--homedir', home, '--no-auto-check-trustdb',
    '--trust-model', 'always', '--import', keyFile,
  ]);
  if (result.status !== 0) throw new Error(`Could not import ${label}`);
}

async function createTempRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gurach-backup-gpg-'));
  await chmod(root, 0o700);
  return root;
}

async function makeGpgHome(root: string, name: string): Promise<string> {
  const home = path.join(root, name);
  await mkdir(home, { mode: 0o700 });
  await chmod(home, 0o700);
  return home;
}

function assertSafeTarEntry(name: string): void {
  if (!name || name.includes('\0') || name.includes('\\')) throw new Error('Archive contains an unsafe path');
  let normalized = name;
  while (normalized.startsWith('./')) normalized = normalized.slice(2);
  if (normalized === '' || normalized === '.') return;
  const withoutTrailing = normalized.replace(/\/+$/, '');
  if (!withoutTrailing || withoutTrailing.startsWith('/')) throw new Error('Archive contains an unsafe path');
  if (withoutTrailing.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    throw new Error('Archive contains an unsafe path');
  }
}

function validateTarArchive(tarPath: string, archivePath: string): void {
  const listing = run(tarPath, ['-tzf', archivePath]);
  if (listing.status !== 0) throw new Error('Unsealed payload is not a valid gzip tar archive');
  for (const name of listing.stdout.split('\n')) if (name) assertSafeTarEntry(name);
  const verbose = run(tarPath, ['-tvzf', archivePath]);
  if (verbose.status !== 0) throw new Error('Unsealed payload is not a valid gzip tar archive');
  for (const line of verbose.stdout.split('\n')) {
    if (!line) continue;
    if (line[0] !== '-' && line[0] !== 'd') throw new Error('Archive contains a link or unsupported entry type');
  }
}

async function hardenExtractedTree(rootDir: string): Promise<void> {
  const rootStats = await lstat(rootDir);
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) throw new Error('Unsealed directory is invalid');
  await chmod(rootDir, 0o700);
  const walk = async (directory: string): Promise<void> => {
    for (const name of await readdir(directory)) {
      const entryPath = path.join(directory, name);
      const stats = await lstat(entryPath);
      if (stats.isSymbolicLink()) throw new Error('Unsealed archive contains a symbolic link');
      if (stats.isDirectory()) {
        await chmod(entryPath, 0o700);
        await walk(entryPath);
      } else if (stats.isFile()) {
        await chmod(entryPath, 0o600);
      } else {
        throw new Error('Unsealed archive contains an unsupported entry');
      }
    }
  };
  await walk(rootDir);
}

function parseSealManifest(raw: unknown): SealManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Seal manifest must be an object');
  const value = raw as Record<string, unknown>;
  if (value.schemaVersion !== 1 || typeof value.backupId !== 'string' || !value.backupId ||
    typeof value.backupManifestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.backupManifestSha256) ||
    typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt))) {
    throw new Error('Seal manifest header is invalid');
  }
  const tool = value.tool as Record<string, unknown> | undefined;
  if (!tool || tool.name !== 'GnuPG' || tool.format !== 'OpenPGP' || tool.container !== 'tar+gzip' ||
    typeof tool.version !== 'string' || !tool.version) {
    throw new Error('Seal manifest tool is invalid');
  }
  const archive = value.archive as Record<string, unknown> | undefined;
  if (!archive || typeof archive.file !== 'string' || !archive.file ||
    typeof archive.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(archive.sha256) ||
    !Number.isSafeInteger(archive.size) || Number(archive.size) <= 0) {
    throw new Error('Seal manifest archive is invalid');
  }
  const recipients = value.recipients as Record<string, unknown> | undefined;
  if (!recipients || !Array.isArray(recipients.fingerprints) || recipients.fingerprints.length === 0 ||
    recipients.fingerprints.some((fingerprint) => typeof fingerprint !== 'string' || !FINGERPRINT.test(fingerprint))) {
    throw new Error('Seal manifest recipients are invalid');
  }
  return value as unknown as SealManifest;
}

export async function sealBackup(options: SealBackupOptions): Promise<SealBackupResult> {
  if (options.recipientKeyFiles.length === 0) throw new Error('At least one recipient public key is required');
  const backupDir = await assertPrivateDirectory(path.resolve(options.backupDir), 'Backup run directory');
  await assertPrivateTree(backupDir, 'Backup run directory');
  const manifestRaw = await readRegularFile(path.join(backupDir, 'manifest.json'), 16 * 1024 * 1024, 'Backup manifest');
  const manifest = await readBackupManifest(backupDir);
  const backupManifestSha256 = sha256Hex(manifestRaw);

  const recipientFiles: string[] = [];
  const seenRecipientFiles = new Set<string>();
  for (const rawFile of options.recipientKeyFiles) {
    const filePath = await assertPrivateKeyFile(path.resolve(rawFile), 'Recipient public key');
    if (seenRecipientFiles.has(filePath)) continue;
    seenRecipientFiles.add(filePath);
    const raw = await readRegularFile(filePath, MAX_KEY_FILE_BYTES, 'Recipient public key');
    if (raw.toString('utf8').includes('PRIVATE KEY BLOCK')) {
      throw new Error('Recipient key file must contain only a public key');
    }
    recipientFiles.push(filePath);
  }

  const outputFile = path.resolve(options.outputFile);
  const sealManifestFile = path.resolve(options.sealManifestFile ?? `${outputFile}.seal.json`);
  if (outputFile === sealManifestFile) throw new Error('Seal manifest path must differ from archive path');
  await assertExistingRealDirectory(path.dirname(outputFile), 'Encrypted archive output directory');
  await assertExistingRealDirectory(path.dirname(sealManifestFile), 'Seal manifest directory');
  if (await lstatOrUndefined(outputFile)) throw new Error('Encrypted archive destination already exists; refusing to overwrite it');
  if (await lstatOrUndefined(sealManifestFile)) throw new Error('Seal manifest destination already exists; refusing to overwrite it');

  const tools = binary(options);
  const toolVersion = gpgVersion(tools.gpg);
  const tempRoot = await createTempRoot();
  const publicHome = await makeGpgHome(tempRoot, 'gnupg-public');
  const tempTar = path.join(tempRoot, 'backup.tar.gz');
  const tempCipher = path.join(tempRoot, 'backup.tar.gz.gpg');
  try {
    for (const recipientFile of recipientFiles) {
      importKey(tools.gpg, publicHome, recipientFile, 'recipient public key');
    }
    const secretCheck = run(tools.gpg, [
      '--batch', '--no-tty', '--homedir', publicHome, '--with-colons', '--list-secret-keys',
    ]);
    if (secretCheck.stdout.split('\n').some((line) => line.startsWith('sec:'))) {
      throw new Error('Recipient key file must contain only public keys');
    }
    const recipientFingerprints = gpgFingerprints(tools.gpg, publicHome, false);
    if (recipientFingerprints.length === 0) throw new Error('Recipient key file does not contain a usable public key');

    const tar = run(tools.tar, ['-C', backupDir, '-czf', tempTar, '.']);
    if (tar.status !== 0) throw new Error(`tar failed to create backup archive (exit ${tar.status ?? 'unknown'})`);
    if (!(await lstatOrUndefined(tempTar))?.isFile()) throw new Error('tar did not produce an archive file');

    const encrypt = run(tools.gpg, [
      '--batch', '--no-tty', '--homedir', publicHome, '--trust-model', 'always', '--yes',
      '--cipher-algo', 'AES256', '--output', tempCipher, '--encrypt',
      ...recipientFingerprints.flatMap((fingerprint) => ['--recipient', fingerprint]),
      tempTar,
    ]);
    if (encrypt.status !== 0) throw new Error(`GnuPG encryption failed (exit ${encrypt.status ?? 'unknown'})`);
    if (!(await lstatOrUndefined(tempCipher))?.isFile()) throw new Error('GnuPG did not produce an encrypted archive');

    const copied = await copyFileExclusive(tempCipher, outputFile);
    const now = options.now ?? new Date();
    const sealManifest: SealManifest = {
      schemaVersion: 1,
      backupId: manifest.backupId,
      backupManifestSha256,
      createdAt: now.toISOString(),
      tool: {
        name: 'GnuPG',
        format: 'OpenPGP',
        version: toolVersion,
        container: 'tar+gzip',
      },
      archive: {
        file: path.basename(outputFile),
        sha256: copied.sha256,
        size: copied.size,
      },
      recipients: {
        fingerprints: recipientFingerprints,
      },
    };
    await writePrivateJson(sealManifestFile, sealManifest);
    return {
      backupId: manifest.backupId,
      outputFile,
      sealManifestFile,
      archiveSha256: copied.sha256,
      archiveSize: copied.size,
      recipientFingerprints,
      toolVersion,
    };
  } catch (error) {
    for (const candidate of [outputFile, sealManifestFile]) {
      if (await lstatOrUndefined(candidate)) await unlink(candidate).catch(() => undefined);
    }
    throw error;
  } finally {
    killAgents(tools.gpgconf, publicHome);
    await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function unsealBackup(options: UnsealBackupOptions): Promise<UnsealBackupResult> {
  const archiveFile = await assertPrivateKeyFile(path.resolve(options.archiveFile), 'Encrypted archive');
  const secretKeyFile = await assertPrivateKeyFile(path.resolve(options.secretKeyFile), 'Backup archive secret key');
  const outputDir = path.resolve(options.outputDir);
  await assertExistingRealDirectory(path.dirname(outputDir), 'Unsealed backup output directory');
  if (await lstatOrUndefined(outputDir)) throw new Error('Unsealed backup destination already exists; refusing to overwrite it');

  const archiveFileStats = await lstatOrUndefined(archiveFile);
  if (!archiveFileStats?.isFile() || archiveFileStats.isSymbolicLink()) throw new Error('Encrypted archive must be a regular file');
  const archiveHash = await hashFile(archiveFile);

  let seal: SealManifest | undefined;
  if (options.sealManifestFile) {
    const sealPath = path.resolve(options.sealManifestFile);
    const sealStats = await lstat(sealPath);
    if (!sealStats.isFile() || sealStats.isSymbolicLink()) throw new Error('Seal manifest must be a regular file');
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(sealPath, 'utf8')) as unknown;
    } catch {
      throw new Error('Seal manifest is not valid JSON');
    }
    seal = parseSealManifest(parsed);
    if (seal.archive.sha256 !== archiveHash.sha256 || seal.archive.size !== archiveHash.size) {
      throw new Error('Encrypted archive checksum does not match the seal manifest');
    }
  }

  const tools = binary(options);
  const tempRoot = await createTempRoot();
  const secretHome = await makeGpgHome(tempRoot, 'gnupg-secret');
  const tempTar = path.join(tempRoot, 'backup.tar.gz');
  const parent = path.dirname(outputDir);
  const partial = path.join(parent, `.${path.basename(outputDir)}.unseal-${randomUUID().slice(0, 8)}.partial`);
  try {
    importKey(tools.gpg, secretHome, secretKeyFile, 'secret key');
    const secretFingerprints = gpgFingerprints(tools.gpg, secretHome, true);
    if (secretFingerprints.length === 0) throw new Error('Secret key file does not contain a usable secret key');
    if (seal) {
      const allowed = new Set(seal.recipients.fingerprints);
      if (!secretFingerprints.some((fingerprint) => allowed.has(fingerprint))) {
        throw new Error('Secret key is not a recipient of this archive');
      }
    }
    const decrypt = run(tools.gpg, [
      '--batch', '--no-tty', '--homedir', secretHome, '--pinentry-mode', 'loopback',
      '--passphrase', '', '--status-fd', '1', '--yes', '--output', tempTar, '--decrypt', archiveFile,
    ]);
    if (decrypt.status !== 0) {
      const diagnostic = `exit ${decrypt.status ?? 'unknown'}${gpgDecryptionStatus(decrypt.stdout)}`;
      const reason = `${decrypt.stderr}\n${decrypt.stdout}`.toLowerCase();
      if (reason.includes('no secret key') || reason.includes('decryption failed') ||
        reason.includes('public key decryption failed') || reason.includes('decryption_failed')) {
        throw new Error(`Archive could not be decrypted with the supplied secret key (${diagnostic})`);
      }
      throw new Error(`GnuPG archive decryption failed (${diagnostic})`);
    }
    if (!(await lstatOrUndefined(tempTar))?.isFile()) throw new Error('GnuPG did not produce a decrypted archive');

    validateTarArchive(tools.tar, tempTar);
    await mkdir(partial, { mode: 0o700 });
    await chmod(partial, 0o700);
    const extract = run(tools.tar, [
      '-xzf', tempTar, '-C', partial, '--no-same-owner', '--no-same-permissions',
    ]);
    if (extract.status !== 0) throw new Error(`tar failed to extract backup archive (exit ${extract.status ?? 'unknown'})`);
    await hardenExtractedTree(partial);

    const extractedManifestRaw = await readRegularFile(
      path.join(partial, 'manifest.json'), 16 * 1024 * 1024, 'Unsealed backup manifest',
    );
    const manifest = await readBackupManifest(partial);
    if (seal) {
      if (sha256Hex(extractedManifestRaw) !== seal.backupManifestSha256) {
        throw new Error('Unsealed backup manifest does not match the seal manifest');
      }
      if (manifest.backupId !== seal.backupId) throw new Error('Unsealed backup ID does not match the seal manifest');
    }
    if (await lstatOrUndefined(outputDir)) throw new Error('Unsealed backup destination appeared during extraction');
    await rename(partial, outputDir);
    const parentReal = await realpath(parent);
    const outputReal = path.resolve(parentReal, path.basename(outputDir));
    if (!isInside(parentReal, outputReal)) throw new Error('Unsealed backup path is outside its parent');
    return {
      backupId: manifest.backupId,
      outputDir,
      archiveSha256: archiveHash.sha256,
      archiveSize: archiveHash.size,
      secretKeyFingerprints: secretFingerprints,
      recipientFingerprints: seal?.recipients.fingerprints ?? null,
      sealManifestVerified: Boolean(seal),
    };
  } catch (error) {
    await rm(partial, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  } finally {
    killAgents(tools.gpgconf, secretHome);
    await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}
