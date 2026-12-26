import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  unlink,
} from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import {
  BSON,
  MongoClient,
  type CreateIndexesOptions,
  type Db,
  type Document,
  type IndexSpecification,
} from 'mongodb';
import { FieldEncryption, loadFieldKeyringFile, parseFieldKeyring } from '../../common/field-encryption.js';
import { assertPrivateSecretFile } from '../../common/secrets.js';
import { createTargetFingerprint } from './target-fingerprint.js';

const BACKUP_SCHEMA_VERSION = 1;
const DEFAULT_RETENTION_DAYS = 30;
const DATABASE_NAME = /^[a-zA-Z0-9_-]{1,63}$/;
const BACKUP_ID = /^[A-Za-z0-9._-]{1,160}$/;
const SYSTEM_DATABASES = new Set(['admin', 'config', 'local']);
const MIGRATION_STATE_COLLECTION = '_gurach_migration_state';
const MIGRATION_JOURNAL_COLLECTION = '_gurach_migration_journal';

const FIELD_TARGETS: readonly {
  collection: string;
  field: string;
  purpose: string;
  context: (row: Document) => string;
}[] = [
  { collection: 'users', field: 'recoveryEmail', purpose: 'users.recoveryEmail', context: (row) => `user:${String(row._id)}` },
  { collection: 'recoverytokens', field: 'email', purpose: 'recoverytokens.email', context: (row) => `user:${String(row.userId)}:${String(row.purpose)}` },
  { collection: 'musicfindingentries', field: 'note', purpose: 'musicfindings.note', context: (row) => `musicfinding:${String(row._id)}` },
  // Future PROD-08 common version (678e20d5) protects operator TOTP secrets with
  // the same PROD-07 AEAD envelope and user:<id> context.
  { collection: 'users', field: 'mfaSecret', purpose: 'users.mfaSecret', context: (row) => `user:${String(row._id)}` },
  { collection: 'users', field: 'mfaPendingSecret', purpose: 'users.mfaPendingSecret', context: (row) => `user:${String(row._id)}` },
];

export interface BackupFileEntry {
  path: string;
  size: number;
  sha256: string;
}

export interface TreeManifest {
  fileCount: number;
  totalBytes: number;
  sha256: string;
  files: BackupFileEntry[];
}

export interface CollectionManifest {
  name: string;
  file: string;
  documentCount: number;
  sha256: string;
  indexes: string[];
  options: string;
}

export interface MigrationStateSummary {
  id: string;
  migrationVersion: number;
  status: string;
  lastCheckpoint: string | null;
  targetFingerprint: string | null;
}

export interface MigrationSummary {
  states: MigrationStateSummary[];
  journalCount: number;
  journalOutcomes: Record<string, number>;
  journalDigest: string;
}

export interface QuotaSummary {
  usersWithQuotaReady: number;
  reservedEntries: number;
  committedEntries: number;
  reservedBytes: number;
  committedBytes: number;
}

export interface UnfinishedSummary {
  mediaOperations: number;
  mediaOperationStates: Record<string, number>;
  pendingCacheEvents: number;
}

export interface BackupAppVersion {
  revision: string;
  node: string;
  serverPackage?: string;
  clientPackage?: string;
}

export interface BackupManifest {
  schemaVersion: 1;
  backupId: string;
  createdAt: string;
  source: {
    database: string;
    appVersion: BackupAppVersion;
  };
  consistency: {
    writersStopped: true;
    snapshotStartedAt: string;
    snapshotCompletedAt: string;
    databaseUnchanged: true;
    filesUnchanged: true;
    databaseDigest: string;
  };
  collections: CollectionManifest[];
  documentCount: number;
  media: {
    static: TreeManifest;
    staging: TreeManifest;
  };
  migration: MigrationSummary;
  quotas: QuotaSummary;
  unfinished: UnfinishedSummary;
  keyring: {
    active: string;
    keyIds: string[];
    sha256: string;
    storage: 'separate';
  };
  quarantine:
    | { present: false }
    | ({ present: true } & TreeManifest);
  retention: {
    days: number;
    expiresAt: string;
  };
}

export interface CreateBackupOptions {
  sourceUri: string;
  database: string;
  staticDir: string;
  stagingDir: string;
  backupRoot: string;
  keyringFile: string;
  keyBackupRoot: string;
  quarantineDir?: string;
  quarantineBackupRoot?: string;
  retentionDays?: number;
  appVersion?: string | Partial<BackupAppVersion>;
  writersStopped: boolean;
  now?: Date;
}

export interface CreateBackupResult {
  backupId: string;
  backupDir: string;
  keyBackupFile: string;
  quarantineBackupDir?: string;
  manifest: BackupManifest;
  durationMs: number;
}

export interface VerifyBackupOptions {
  keyringBackupFile: string;
  quarantineBackupDir?: string;
}

export interface VerifyBackupResult {
  backupId: string;
  collectionCount: number;
  documentCount: number;
  staticFiles: number;
  stagingFiles: number;
  quarantineFiles: number;
  keyringActive: string;
  keyringSha256: string;
}

export interface RestoreBackupOptions {
  backupDir: string;
  keyringBackupFile: string;
  quarantineBackupDir?: string;
  targetUri: string;
  targetDatabase: string;
  targetStaticDir: string;
  targetStagingDir: string;
  restoredKeyringFile: string;
  restoredQuarantineDir?: string;
  allowSameDatabaseName?: boolean;
  /** Restore-time policy timestamp; defaults to the start of restore. */
  now?: Date;
  /** Test hook used to simulate legal TTL deletion before verification. */
  beforeVerification?: (db: Db) => Promise<void>;
}

export interface RestorePolicyReport {
  version: 1;
  appliedAt: string;
  removedDocuments: Record<string, number>;
  removedByReason: Record<string, number>;
  removedExpiredLeases: number;
  clearedExpiredLeaseFields: number;
  removedExpiredQuotaReservations: number;
  removedExpiredQuotaReservedBytes: number;
  clearedExpiredMfaPending: number;
  ttlDeletedDuringVerification: number;
}

export interface RestoreBackupReport {
  backupId: string;
  targetDatabase: string;
  targetFingerprint: string;
  restoredAt: string;
  restoreDurationMs: number;
  collections: { name: string; documents: number; indexes: number }[];
  media: { staticFiles: number; stagingFiles: number; quarantineFiles: number };
  keyring: { activeKeyId: string; encryptedFields: number; legacyFields: number; keyIds: string[] };
  migration: {
    states: number;
    journalCount: number;
    journalOutcomes: Record<string, number>;
    reboundStates: number;
    reboundJournalRecords: number;
    journalDigestBeforeRebind: string;
    journalDigestAfterRebind: string;
  };
  quotas: QuotaSummary;
  unfinished: UnfinishedSummary;
  links: { checked: number; issues: number };
  policy: RestorePolicyReport;
}

export interface BackupStatusResult {
  ok: boolean;
  overdue: boolean;
  maxAgeMinutes: number;
  now: string;
  validBackups: number;
  invalidBackups: number;
  latest: {
    backupId: string;
    createdAt: string;
    ageMs: number;
    expiresAt: string;
    expired: boolean;
  } | null;
}

export interface RetentionPlan {
  now: string;
  newest: string | null;
  protected: string[];
  eligible: { backupId: string; expiresAt: string }[];
  fingerprint: string;
}

interface SnapshotEntry {
  path: string;
  kind: 'file' | 'dir';
  size: number;
  mtimeMs: number;
}

interface ManifestHeader {
  schemaVersion: number;
  backupId: string;
  createdAt?: string;
  consistency?: { snapshotCompletedAt?: string };
  retention?: { expiresAt?: string };
}

function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function toEjson(value: unknown): string {
  return BSON.EJSON.stringify(value, { relaxed: false });
}

function fromEjson<T = Document>(value: string): T {
  return BSON.EJSON.parse(value, { relaxed: false }) as T;
}

function isInside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

export function validateBackupDatabaseName(databaseName: string): void {
  if (!DATABASE_NAME.test(databaseName) || SYSTEM_DATABASES.has(databaseName)) {
    throw new Error('Backup database name is invalid or reserved');
  }
}

function assertSafeRelativePath(relativePath: string, label: string): void {
  if (
    !relativePath ||
    relativePath.includes('\0') ||
    relativePath.includes('\\') ||
    path.posix.isAbsolute(relativePath) ||
    relativePath.split('/').some((part) => part === '' || part === '.' || part === '..')
  ) {
    throw new Error(`${label} contains an unsafe relative path`);
  }
}

function resolveInside(rootDir: string, relativePath: string, label: string): string {
  assertSafeRelativePath(relativePath, label);
  const candidate = path.resolve(rootDir, ...relativePath.split('/'));
  if (!isInside(path.resolve(rootDir), candidate) || candidate === path.resolve(rootDir)) {
    throw new Error(`${label} path escapes its root`);
  }
  return candidate;
}

async function lstatOrUndefined(filePath: string) {
  try {
    return await lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function validatePrivateDirectory(dirPath: string, label: string): Promise<void> {
  const stats = await lstat(dirPath);
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error(`${label} must be a real directory`);
  if (typeof process.getuid === 'function' && stats.uid !== process.getuid()) {
    throw new Error(`${label} must be owned by the service user`);
  }
  if ((stats.mode & 0o077) !== 0) throw new Error(`${label} must have owner-only permissions`);
}

async function ensurePrivateDirectory(dirPath: string, label: string): Promise<void> {
  try {
    await validatePrivateDirectory(dirPath, label);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    await mkdir(dirPath, { recursive: true, mode: 0o700 });
    await chmod(dirPath, 0o700);
    await validatePrivateDirectory(dirPath, label);
  }
}

async function validateSourceDirectory(dirPath: string, label: string, privateOnly: boolean): Promise<string> {
  const stats = await lstat(dirPath);
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error(`${label} must be a real directory`);
  if (privateOnly) {
    if (typeof process.getuid === 'function' && stats.uid !== process.getuid()) {
      throw new Error(`${label} must be owned by the service user`);
    }
    if ((stats.mode & 0o077) !== 0) throw new Error(`${label} must have owner-only permissions`);
  }
  return realpath(dirPath);
}

async function assertFreshOrAbsentDirectory(dirPath: string, label: string, mustBeEmpty = true): Promise<void> {
  const stats = await lstatOrUndefined(dirPath);
  if (!stats) {
    const parent = path.dirname(dirPath);
    const parentStats = await lstat(parent);
    if (!parentStats.isDirectory() || parentStats.isSymbolicLink()) throw new Error(`${label} parent must be a real directory`);
    return;
  }
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error(`${label} must be a real directory`);
  if (mustBeEmpty && (await readdir(dirPath)).length !== 0) throw new Error(`${label} must be empty`);
}

async function syncDirectory(dirPath: string): Promise<void> {
  const handle = await open(dirPath, constants.O_RDONLY);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function writePrivateFile(filePath: string, data: string | Buffer): Promise<void> {
  const handle = await open(
    filePath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function readNoFollow(filePath: string): Promise<{ size: number; sha256: string; data: Buffer }> {
  const stats = await lstat(filePath);
  if (!stats.isFile() || stats.isSymbolicLink()) throw new Error('Expected a regular file, not a symlink');
  const handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const data = await handle.readFile();
    return { size: data.length, sha256: sha256Hex(data), data };
  } finally {
    await handle.close();
  }
}

async function hashFileNoFollow(filePath: string): Promise<{ size: number; sha256: string }> {
  const stats = await lstat(filePath);
  if (!stats.isFile() || stats.isSymbolicLink()) throw new Error('Expected a regular file, not a symlink');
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

async function copyFileNoFollow(sourcePath: string, destinationPath: string): Promise<{ size: number; sha256: string }> {
  const sourceStats = await lstat(sourcePath);
  if (!sourceStats.isFile() || sourceStats.isSymbolicLink()) throw new Error('Source media must be a regular file');
  const destinationStats = await lstatOrUndefined(destinationPath);
  if (destinationStats) throw new Error('Backup destination file already exists');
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
        if (bytesWritten <= 0) throw new Error('Could not write backup file');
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

function metadataDigest(entries: readonly SnapshotEntry[]): string {
  const hash = createHash('sha256');
  for (const entry of entries) {
    hash.update(`${entry.kind}\0${entry.path}\0${entry.size}\0${entry.mtimeMs}\n`);
  }
  return hash.digest('hex');
}

async function snapshotTree(rootDir: string, label: string, privateTree: boolean): Promise<SnapshotEntry[]> {
  const rootStats = await lstat(rootDir);
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) throw new Error(`${label} must be a real directory`);
  if (privateTree) {
    if (typeof process.getuid === 'function' && rootStats.uid !== process.getuid()) {
      throw new Error(`${label} must be owned by the service user`);
    }
    if ((rootStats.mode & 0o077) !== 0) throw new Error(`${label} must have owner-only permissions`);
  }
  const entries: SnapshotEntry[] = [];
  const walk = async (absoluteDir: string, relativeDir: string): Promise<void> => {
    const names = (await readdir(absoluteDir)).sort();
    for (const name of names) {
      if (name.includes('\0')) throw new Error(`${label} contains an invalid filename`);
      const relativePath = relativeDir ? `${relativeDir}/${name}` : name;
      assertSafeRelativePath(relativePath, label);
      const absolutePath = path.join(absoluteDir, name);
      const stats = await lstat(absolutePath);
      if (stats.isSymbolicLink()) throw new Error(`${label} contains a symbolic link: ${relativePath}`);
      if (stats.isDirectory()) {
        if (privateTree) {
          if (typeof process.getuid === 'function' && stats.uid !== process.getuid()) {
            throw new Error(`${label} directory must be owned by the service user`);
          }
          if ((stats.mode & 0o077) !== 0) throw new Error(`${label} directory must be owner-only`);
        }
        entries.push({ path: relativePath, kind: 'dir', size: 0, mtimeMs: stats.mtimeMs });
        await walk(absolutePath, relativePath);
      } else if (stats.isFile()) {
        if (privateTree) {
          if (typeof process.getuid === 'function' && stats.uid !== process.getuid()) {
            throw new Error(`${label} file must be owned by the service user`);
          }
          if ((stats.mode & 0o077) !== 0) throw new Error(`${label} file must be owner-only`);
        }
        entries.push({ path: relativePath, kind: 'file', size: stats.size, mtimeMs: stats.mtimeMs });
      } else {
        throw new Error(`${label} contains an unsupported filesystem entry: ${relativePath}`);
      }
    }
  };
  await walk(rootDir, '');
  return entries;
}

function treeDigest(files: readonly BackupFileEntry[]): string {
  const hash = createHash('sha256');
  for (const file of [...files].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))) {
    hash.update(`${file.path}\0${file.size}\0${file.sha256}\n`);
  }
  return hash.digest('hex');
}

async function copyTree(
  sourceRoot: string,
  targetRoot: string,
  label: string,
  options: { privateSource: boolean; privateTarget: boolean },
): Promise<TreeManifest> {
  const before = await snapshotTree(sourceRoot, label, options.privateSource);
  await mkdir(targetRoot, { recursive: true, mode: 0o700 });
  if (options.privateTarget) {
    await chmod(targetRoot, 0o700);
    await validatePrivateDirectory(targetRoot, `${label} destination`);
  }
  const files: BackupFileEntry[] = [];
  let totalBytes = 0;
  for (const entry of before) {
    const destination = resolveInside(targetRoot, entry.path, `${label} destination`);
    if (entry.kind === 'dir') {
      await mkdir(destination, { mode: 0o700 });
      continue;
    }
    const source = resolveInside(sourceRoot, entry.path, label);
    await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
    const copied = await copyFileNoFollow(source, destination);
    if (copied.size !== entry.size) throw new Error(`${label} changed while being copied`);
    files.push({ path: entry.path, size: copied.size, sha256: copied.sha256 });
    totalBytes += copied.size;
  }
  for (const entry of [...before].reverse()) {
    if (entry.kind === 'dir') {
      const destination = resolveInside(targetRoot, entry.path, `${label} destination`);
      await syncDirectory(destination);
    }
  }
  await syncDirectory(targetRoot);
  const after = await snapshotTree(sourceRoot, label, options.privateSource);
  if (metadataDigest(before) !== metadataDigest(after)) {
    throw new Error(`${label} changed during backup; stop writers and retry`);
  }
  const manifest: TreeManifest = {
    fileCount: files.length,
    totalBytes,
    sha256: treeDigest(files),
    files,
  };
  // Verify that the archive copy matches the manifest before publishing it.
  await verifyTreeAgainstManifest(targetRoot, manifest, `${label} copy`, options.privateTarget);
  return manifest;
}

async function verifyTreeAgainstManifest(
  rootDir: string,
  manifest: TreeManifest,
  label: string,
  privateTree: boolean,
): Promise<void> {
  const entries = await snapshotTree(rootDir, label, privateTree);
  const diskFiles = entries.filter((entry) => entry.kind === 'file');
  const expectedFiles = [...manifest.files].sort((left, right) => left.path.localeCompare(right.path));
  if (diskFiles.length !== expectedFiles.length) throw new Error(`${label} file count does not match its manifest`);
  const byPath = new Map(diskFiles.map((entry) => [entry.path, entry]));
  let totalBytes = 0;
  const actual: BackupFileEntry[] = [];
  for (const expected of expectedFiles) {
    assertSafeRelativePath(expected.path, `${label} manifest`);
    if (!/^[a-f0-9]{64}$/.test(expected.sha256) || !Number.isSafeInteger(expected.size) || expected.size < 0) {
      throw new Error(`${label} manifest has an invalid file entry`);
    }
    const disk = byPath.get(expected.path);
    if (!disk || disk.size !== expected.size) throw new Error(`${label} file is missing or has a different size`);
    const hashed = await hashFileNoFollow(resolveInside(rootDir, expected.path, label));
    if (hashed.size !== expected.size || hashed.sha256 !== expected.sha256) {
      throw new Error(`${label} file checksum does not match its manifest`);
    }
    actual.push({ path: expected.path, size: expected.size, sha256: expected.sha256 });
    totalBytes += expected.size;
  }
  if (manifest.fileCount !== actual.length || manifest.totalBytes !== totalBytes || manifest.sha256 !== treeDigest(actual)) {
    throw new Error(`${label} tree checksum does not match its manifest`);
  }
}

async function copyTreeFromBytes(sourceRoot: string, targetRoot: string, label: string): Promise<TreeManifest> {
  return copyTree(sourceRoot, targetRoot, label, { privateSource: true, privateTarget: true });
}

async function listUserCollections(db: Db): Promise<{ name: string; type: string; options: Document }[]> {
  const infos = await db.listCollections({}, { nameOnly: false }).toArray();
  return infos
    .filter((info) => !info.name.startsWith('system.'))
    .map((info) => ({
      name: info.name,
      type: typeof info.type === 'string' ? info.type : 'collection',
      options: (info.options ?? {}) as Document,
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

async function readIndexesEjson(db: Db, collectionName: string): Promise<string[]> {
  try {
    const indexes = await db.collection(collectionName).listIndexes().toArray();
    return indexes.map((index) => toEjson(index)).sort();
  } catch (error) {
    if ((error as { code?: number }).code === 26) return [];
    throw error;
  }
}

function collectionsDigest(
  collections: readonly Pick<CollectionManifest, 'name' | 'documentCount' | 'sha256' | 'indexes'>[],
): string {
  const hash = createHash('sha256');
  for (const collection of collections) {
    hash.update(
      `${collection.name}\0${collection.documentCount}\0${collection.sha256}\0${collection.indexes.join('\0')}\n`,
    );
  }
  return hash.digest('hex');
}

async function databaseDigest(db: Db): Promise<string> {
  const collections: Pick<CollectionManifest, 'name' | 'documentCount' | 'sha256' | 'indexes'>[] = [];
  for (const info of await listUserCollections(db)) {
    const hash = createHash('sha256');
    let documentCount = 0;
    const cursor = db.collection(info.name).find({}, { promoteValues: false }).sort({ _id: 1 });
    for await (const document of cursor) {
      hash.update(`${toEjson(document)}\n`);
      documentCount += 1;
    }
    collections.push({
      name: info.name,
      documentCount,
      sha256: hash.digest('hex'),
      indexes: await readIndexesEjson(db, info.name),
    });
  }
  return collectionsDigest(collections);
}

async function dumpDatabase(
  db: Db,
  backupRoot: string,
): Promise<{ collections: CollectionManifest[]; documentCount: number; databaseDigest: string }> {
  const dbRoot = path.join(backupRoot, 'db');
  const collectionsRoot = path.join(dbRoot, 'collections');
  await mkdir(dbRoot, { mode: 0o700 });
  await mkdir(collectionsRoot, { mode: 0o700 });
  const collections: CollectionManifest[] = [];
  let documentCount = 0;
  let fileIndex = 0;
  for (const info of await listUserCollections(db)) {
    if (info.type !== 'collection') throw new Error(`Unsupported MongoDB collection type for ${info.name}`);
    const relativeFile = `db/collections/${String(fileIndex).padStart(4, '0')}.ndjson`;
    fileIndex += 1;
    const absoluteFile = path.join(backupRoot, ...relativeFile.split('/'));
    const hash = createHash('sha256');
    let count = 0;
    let pending = '';
    const handle = await open(
      absoluteFile,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    const flush = async () => {
      if (!pending) return;
      const buffer = Buffer.from(pending, 'utf8');
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset, null);
        if (bytesWritten <= 0) throw new Error('Could not write backup collection archive');
        offset += bytesWritten;
      }
      pending = '';
    };
    try {
      const cursor = db.collection(info.name).find({}, { promoteValues: false }).sort({ _id: 1 });
      for await (const document of cursor) {
        const line = `${toEjson(document)}\n`;
        hash.update(line);
        count += 1;
        pending += line;
        if (pending.length >= 1024 * 1024) await flush();
      }
      await flush();
      await handle.sync();
    } finally {
      await handle.close();
    }
    const collection: CollectionManifest = {
      name: info.name,
      file: relativeFile,
      documentCount: count,
      sha256: hash.digest('hex'),
      indexes: await readIndexesEjson(db, info.name),
      options: toEjson(info.options),
    };
    collections.push(collection);
    documentCount += count;
  }
  await syncDirectory(collectionsRoot);
  await syncDirectory(dbRoot);
  const digest = collectionsDigest(collections);
  if (digest !== await databaseDigest(db)) {
    throw new Error('MongoDB data changed during backup; stop writers and retry');
  }
  return { collections, documentCount, databaseDigest: digest };
}

async function captureMigrationSummary(db: Db): Promise<MigrationSummary> {
  const states: MigrationStateSummary[] = [];
  const stateRows = await db.collection(MIGRATION_STATE_COLLECTION).find({}).sort({ _id: 1 }).toArray();
  for (const row of stateRows) {
    states.push({
      id: String(row._id),
      migrationVersion: Number(row.migrationVersion),
      status: String(row.status),
      lastCheckpoint: row.lastCheckpoint == null ? null : String(row.lastCheckpoint),
      targetFingerprint: typeof row.targetFingerprint === 'string' ? row.targetFingerprint : null,
    });
  }
  const outcomes: Record<string, number> = {};
  const journalHash = createHash('sha256');
  let journalCount = 0;
  const journal = db.collection(MIGRATION_JOURNAL_COLLECTION).find({}, { promoteValues: false }).sort({ _id: 1 });
  for await (const row of journal) {
    journalCount += 1;
    const outcome = String(row.outcome);
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
    journalHash.update(`${toEjson(row)}\n`);
  }
  return {
    states,
    journalCount,
    journalOutcomes: outcomes,
    journalDigest: journalHash.digest('hex'),
  };
}

async function captureQuotaSummary(db: Db): Promise<QuotaSummary> {
  let usersWithQuotaReady = 0;
  let reservedEntries = 0;
  let committedEntries = 0;
  let reservedBytes = 0;
  let committedBytes = 0;
  const users = await db.collection('users')
    .find({}, { projection: { _id: 1, quotaReady: 1, quotaEntries: 1 } })
    .toArray();
  for (const user of users) {
    if (user.quotaReady !== true) continue;
    usersWithQuotaReady += 1;
    const entries = Array.isArray(user.quotaEntries) ? user.quotaEntries as Document[] : [];
    for (const entry of entries) {
      if (entry.state === 'reserved') {
        reservedEntries += 1;
        if (Number.isSafeInteger(entry.bytes)) reservedBytes += Number(entry.bytes);
      } else if (entry.state === 'committed') {
        committedEntries += 1;
        if (Number.isSafeInteger(entry.bytes)) committedBytes += Number(entry.bytes);
      }
    }
  }
  return { usersWithQuotaReady, reservedEntries, committedEntries, reservedBytes, committedBytes };
}

async function captureUnfinishedSummary(db: Db): Promise<UnfinishedSummary> {
  const operations = await db.collection('mediaoperations')
    .find({ state: { $ne: 'done' } }, { projection: { operationId: 1, state: 1 } })
    .toArray();
  const mediaOperationStates: Record<string, number> = {};
  for (const operation of operations) {
    const state = String(operation.state);
    mediaOperationStates[state] = (mediaOperationStates[state] ?? 0) + 1;
  }
  return {
    mediaOperations: operations.length,
    mediaOperationStates,
    pendingCacheEvents: await db.collection('cacheevents').countDocuments({ state: 'pending' }),
  };
}

function normalizeAppVersion(value: string | Partial<BackupAppVersion> | undefined): BackupAppVersion {
  const fallback = process.env.GURACH_APP_VERSION?.trim() || 'unknown';
  if (typeof value === 'string' && value.trim()) return { revision: value.trim(), node: process.version };
  const record = value && typeof value === 'object' ? value : {};
  return {
    revision: typeof record.revision === 'string' && record.revision.trim() ? record.revision.trim() : fallback,
    node: typeof record.node === 'string' && record.node.trim() ? record.node.trim() : process.version,
    ...(typeof record.serverPackage === 'string' ? { serverPackage: record.serverPackage } : {}),
    ...(typeof record.clientPackage === 'string' ? { clientPackage: record.clientPackage } : {}),
  };
}

async function acquireBackupLock(backupRoot: string, backupId: string): Promise<() => Promise<void>> {
  const lockPath = path.join(backupRoot, '.backup.lock');
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(lockPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    await handle.writeFile(`${JSON.stringify({ backupId, pid: process.pid, createdAt: new Date().toISOString() })}\n`);
    await handle.sync();
  } catch (error) {
    await handle?.close().catch(() => undefined);
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error('Another backup is running or a stale .backup.lock exists in the backup catalog');
    }
    throw error;
  } finally {
    await handle?.close();
  }
  return async () => {
    await unlink(lockPath).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    });
  };
}

export async function createBackup(options: CreateBackupOptions): Promise<CreateBackupResult> {
  const startedAt = Date.now();
  if (options.writersStopped !== true) {
    throw new Error('Backup requires confirmation that API and worker writers are stopped');
  }
  validateBackupDatabaseName(options.database);
  const retentionDays = options.retentionDays ?? DEFAULT_RETENTION_DAYS;
  if (!Number.isSafeInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) {
    throw new Error('Retention days must be between 1 and 3650');
  }
  const now = options.now ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new Error('Backup timestamp is invalid');
  const backupId = `${now.toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  if (!BACKUP_ID.test(backupId)) throw new Error('Generated backup ID is invalid');

  const backupRoot = path.resolve(options.backupRoot);
  const keyBackupRoot = path.resolve(options.keyBackupRoot);
  await ensurePrivateDirectory(backupRoot, 'Backup catalog');
  await ensurePrivateDirectory(keyBackupRoot, 'Key backup directory');
  const backupRootReal = await realpath(backupRoot);
  const keyRootReal = await realpath(keyBackupRoot);
  if (isInside(backupRootReal, keyRootReal) || isInside(keyRootReal, backupRootReal)) {
    throw new Error('Encryption key backups must be stored separately from the data backup catalog');
  }

  const staticReal = await validateSourceDirectory(path.resolve(options.staticDir), 'STATIC_DIR', false);
  const stagingReal = await validateSourceDirectory(path.resolve(options.stagingDir), 'MEDIA_STAGING_DIR', true);
  if (isInside(staticReal, stagingReal) || isInside(stagingReal, staticReal)) {
    throw new Error('MEDIA_STAGING_DIR must be separate from STATIC_DIR');
  }
  for (const [label, root] of [['Backup catalog', backupRootReal], ['Key backup directory', keyRootReal]] as const) {
    if (isInside(staticReal, root) || isInside(stagingReal, root)) {
      throw new Error(`${label} must be outside public static and media staging directories`);
    }
  }

  const quarantineDir = options.quarantineDir ? path.resolve(options.quarantineDir) : undefined;
  const quarantineBackupRoot = options.quarantineBackupRoot ? path.resolve(options.quarantineBackupRoot) : undefined;
  if (Boolean(quarantineDir) !== Boolean(quarantineBackupRoot)) {
    throw new Error('Quarantine backup requires both quarantine source and separate quarantine backup root');
  }
  let quarantineReal: string | undefined;
  let quarantineBackupRootReal: string | undefined;
  if (quarantineDir && quarantineBackupRoot) {
    quarantineReal = await validateSourceDirectory(quarantineDir, 'Quarantine directory', true);
    await ensurePrivateDirectory(quarantineBackupRoot, 'Quarantine backup directory');
    quarantineBackupRootReal = await realpath(quarantineBackupRoot);
    for (const [label, other] of [
      ['Backup catalog', backupRootReal],
      ['Key backup directory', keyRootReal],
      ['STATIC_DIR', staticReal],
      ['MEDIA_STAGING_DIR', stagingReal],
    ] as const) {
      if (isInside(other, quarantineBackupRootReal) || isInside(quarantineBackupRootReal, other)) {
        throw new Error(`Quarantine backup root must be separate from ${label}`);
      }
    }
    if (
      isInside(staticReal, quarantineReal) ||
      isInside(quarantineReal, staticReal) ||
      isInside(stagingReal, quarantineReal) ||
      isInside(quarantineReal, stagingReal)
    ) {
      throw new Error('Quarantine directory must be separate from STATIC_DIR and MEDIA_STAGING_DIR');
    }
  }

  assertPrivateSecretFile('FIELD_ENCRYPTION_KEYRING', options.keyringFile);
  const keyringRaw = await readNoFollow(options.keyringFile);
  const keyring = parseFieldKeyring(keyringRaw.data.toString('utf8'));

  const backupFinal = path.join(backupRootReal, backupId);
  const keyFinal = path.join(keyRootReal, backupId);
  const quarantineFinal = quarantineBackupRootReal ? path.join(quarantineBackupRootReal, backupId) : undefined;
  for (const candidate of [backupFinal, keyFinal, ...(quarantineFinal ? [quarantineFinal] : [])]) {
    if (await lstatOrUndefined(candidate)) throw new Error('Backup destination already exists; refusing to overwrite it');
  }

  const releaseLock = await acquireBackupLock(backupRootReal, backupId);
  const backupPartial = path.join(backupRootReal, `.${backupId}.partial`);
  const keyPartial = path.join(keyRootReal, `.${backupId}.partial`);
  const quarantinePartial = quarantineBackupRootReal ? path.join(quarantineBackupRootReal, `.${backupId}.partial`) : undefined;
  const client = new MongoClient(options.sourceUri, {
    appName: 'gurach-backup',
    serverSelectionTimeoutMS: 10_000,
  });
  try {
    const snapshotStartedAt = new Date();
    await client.connect();
    const db = client.db(options.database);
    const hello = await client.db('admin').command({ hello: 1 }) as Record<string, unknown>;
    if (hello.isWritablePrimary !== true) throw new Error('Backup requires a writable MongoDB primary');
    if (await db.collection(MIGRATION_STATE_COLLECTION).countDocuments({ status: 'running' })) {
      throw new Error('Cannot take a consistent backup while a migration is running');
    }
    const migration = await captureMigrationSummary(db);
    const quotas = await captureQuotaSummary(db);
    const unfinished = await captureUnfinishedSummary(db);

    await mkdir(backupPartial, { mode: 0o700 });
    await mkdir(keyPartial, { mode: 0o700 });
    if (quarantinePartial) await mkdir(quarantinePartial, { mode: 0o700 });

    await writePrivateFile(path.join(keyPartial, 'keyring.json'), keyringRaw.data);
    await syncDirectory(keyPartial);

    const dumped = await dumpDatabase(db, backupPartial);
    const staticManifest = await copyTree(staticReal, path.join(backupPartial, 'static'), 'STATIC_DIR', {
      privateSource: false,
      privateTarget: true,
    });
    const stagingManifest = await copyTree(stagingReal, path.join(backupPartial, 'staging'), 'MEDIA_STAGING_DIR', {
      privateSource: true,
      privateTarget: true,
    });
    let quarantineManifest: BackupManifest['quarantine'] = { present: false };
    if (quarantineReal && quarantinePartial) {
      const copied = await copyTree(quarantineReal, quarantinePartial, 'Quarantine directory', {
        privateSource: true,
        privateTarget: true,
      });
      quarantineManifest = { present: true, ...copied };
    }

    const postDigest = await databaseDigest(db);
    if (postDigest !== dumped.databaseDigest) {
      throw new Error('MongoDB data changed during backup; stop writers and retry');
    }
    const snapshotCompletedAt = new Date();
    const manifest: BackupManifest = {
      schemaVersion: BACKUP_SCHEMA_VERSION,
      backupId,
      createdAt: now.toISOString(),
      source: {
        database: options.database,
        appVersion: normalizeAppVersion(options.appVersion),
      },
      consistency: {
        writersStopped: true,
        snapshotStartedAt: snapshotStartedAt.toISOString(),
        snapshotCompletedAt: snapshotCompletedAt.toISOString(),
        databaseUnchanged: true,
        filesUnchanged: true,
        databaseDigest: dumped.databaseDigest,
      },
      collections: dumped.collections,
      documentCount: dumped.documentCount,
      media: { static: staticManifest, staging: stagingManifest },
      migration,
      quotas,
      unfinished,
      keyring: {
        active: keyring.active,
        keyIds: [...keyring.keys.keys()].sort(),
        sha256: keyringRaw.sha256,
        storage: 'separate',
      },
      quarantine: quarantineManifest,
      retention: {
        days: retentionDays,
        expiresAt: new Date(now.getTime() + retentionDays * 86_400_000).toISOString(),
      },
    };
    await writePrivateFile(path.join(backupPartial, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    await syncDirectory(backupPartial);

    // Publish only complete archives; the data manifest is renamed last.
    await rename(keyPartial, keyFinal);
    await syncDirectory(keyRootReal);
    if (quarantinePartial && quarantineFinal) {
      await rename(quarantinePartial, quarantineFinal);
      await syncDirectory(quarantineBackupRootReal!);
    }
    await rename(backupPartial, backupFinal);
    await syncDirectory(backupRootReal);
    return {
      backupId,
      backupDir: backupFinal,
      keyBackupFile: path.join(keyFinal, 'keyring.json'),
      ...(quarantineFinal ? { quarantineBackupDir: quarantineFinal } : {}),
      manifest,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    for (const candidate of [backupPartial, keyPartial, quarantinePartial]) {
      if (candidate) await rm(candidate, { recursive: true, force: true }).catch(() => undefined);
    }
    for (const candidate of [backupFinal, keyFinal, quarantineFinal]) {
      if (candidate) await rm(candidate, { recursive: true, force: true }).catch(() => undefined);
    }
    throw error;
  } finally {
    await client.close().catch(() => undefined);
    await releaseLock();
  }
}

function validateFileEntries(entries: unknown, label: string): BackupFileEntry[] {
  if (!Array.isArray(entries)) throw new Error(`${label} manifest files are invalid`);
  const result: BackupFileEntry[] = [];
  const seen = new Set<string>();
  for (const raw of entries) {
    if (!raw || typeof raw !== 'object') throw new Error(`${label} manifest has an invalid file entry`);
    const entry = raw as Record<string, unknown>;
    if (typeof entry.path !== 'string') throw new Error(`${label} manifest file path is invalid`);
    assertSafeRelativePath(entry.path, `${label} manifest`);
    if (seen.has(entry.path)) throw new Error(`${label} manifest has duplicate file paths`);
    seen.add(entry.path);
    if (!Number.isSafeInteger(entry.size) || Number(entry.size) < 0 ||
      typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
      throw new Error(`${label} manifest file entry is invalid`);
    }
    result.push({ path: entry.path, size: Number(entry.size), sha256: entry.sha256 });
  }
  return result;
}

function validateTreeManifest(raw: unknown, label: string): TreeManifest {
  if (!raw || typeof raw !== 'object') throw new Error(`${label} manifest is invalid`);
  const value = raw as Record<string, unknown>;
  const files = validateFileEntries(value.files, label);
  if (value.fileCount !== files.length || value.totalBytes !== files.reduce((sum, file) => sum + file.size, 0) ||
    typeof value.sha256 !== 'string' || value.sha256 !== treeDigest(files)) {
    throw new Error(`${label} manifest tree checksum is invalid`);
  }
  return { fileCount: files.length, totalBytes: value.totalBytes as number, sha256: value.sha256, files };
}

export async function readBackupManifest(backupDir: string): Promise<BackupManifest> {
  const stats = await lstat(backupDir);
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error('Backup directory must be a real directory');
  const manifestPath = path.join(backupDir, 'manifest.json');
  const manifestStats = await lstat(manifestPath);
  if (!manifestStats.isFile() || manifestStats.isSymbolicLink()) throw new Error('Backup manifest must be a regular file');
  if ((manifestStats.mode & 0o077) !== 0) throw new Error('Backup manifest must have owner-only permissions');
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(manifestPath, 'utf8')) as unknown;
  } catch {
    throw new Error('Backup manifest is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Backup manifest must be an object');
  const raw = parsed as Record<string, unknown>;
  if (raw.schemaVersion !== BACKUP_SCHEMA_VERSION) throw new Error('Unsupported backup manifest schema version');
  if (typeof raw.backupId !== 'string' || !BACKUP_ID.test(raw.backupId)) throw new Error('Backup manifest ID is invalid');
  if (typeof raw.createdAt !== 'string' || !Number.isFinite(Date.parse(raw.createdAt))) {
    throw new Error('Backup manifest timestamp is invalid');
  }
  const source = raw.source as Record<string, unknown> | undefined;
  if (!source || typeof source.database !== 'string') throw new Error('Backup manifest source is invalid');
  validateBackupDatabaseName(source.database);
  if (!source.appVersion || typeof source.appVersion !== 'object') throw new Error('Backup manifest app version is invalid');
  const consistency = raw.consistency as Record<string, unknown> | undefined;
  if (!consistency || consistency.writersStopped !== true || consistency.databaseUnchanged !== true ||
    consistency.filesUnchanged !== true || typeof consistency.snapshotStartedAt !== 'string' ||
    typeof consistency.snapshotCompletedAt !== 'string' || !Number.isFinite(Date.parse(consistency.snapshotStartedAt)) ||
    !Number.isFinite(Date.parse(consistency.snapshotCompletedAt)) ||
    typeof consistency.databaseDigest !== 'string' || !/^[a-f0-9]{64}$/.test(consistency.databaseDigest)) {
    throw new Error('Backup manifest consistency proof is missing or invalid');
  }
  if (!Array.isArray(raw.collections)) throw new Error('Backup manifest collections are invalid');
  const collections: CollectionManifest[] = [];
  const seenCollections = new Set<string>();
  for (const item of raw.collections) {
    if (!item || typeof item !== 'object') throw new Error('Backup manifest collection is invalid');
    const value = item as Record<string, unknown>;
    if (typeof value.name !== 'string' || !value.name || seenCollections.has(value.name)) {
      throw new Error('Backup manifest collection name is invalid');
    }
    seenCollections.add(value.name);
    if (typeof value.file !== 'string' || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256) ||
      !Number.isSafeInteger(value.documentCount) || Number(value.documentCount) < 0 ||
      !Array.isArray(value.indexes) || value.indexes.some((index) => typeof index !== 'string') ||
      typeof value.options !== 'string') {
      throw new Error('Backup manifest collection entry is invalid');
    }
    assertSafeRelativePath(value.file, 'Backup collection manifest');
    collections.push({
      name: value.name,
      file: value.file,
      documentCount: Number(value.documentCount),
      sha256: value.sha256,
      indexes: value.indexes as string[],
      options: value.options,
    });
  }
  if (raw.documentCount !== collections.reduce((sum, collection) => sum + collection.documentCount, 0)) {
    throw new Error('Backup manifest document total is invalid');
  }
  const mediaRaw = raw.media as Record<string, unknown> | undefined;
  if (!mediaRaw) throw new Error('Backup manifest media section is missing');
  const media = {
    static: validateTreeManifest(mediaRaw.static, 'Static media'),
    staging: validateTreeManifest(mediaRaw.staging, 'Staging media'),
  };
  const migration = raw.migration as Record<string, unknown> | undefined;
  if (!migration || !Array.isArray(migration.states) || !Number.isSafeInteger(migration.journalCount) ||
    !migration.journalOutcomes || typeof migration.journalOutcomes !== 'object' ||
    typeof migration.journalDigest !== 'string' || !/^[a-f0-9]{64}$/.test(migration.journalDigest)) {
    throw new Error('Backup manifest migration journal summary is invalid');
  }
  const quotas = raw.quotas as Record<string, unknown> | undefined;
  if (!quotas || ['usersWithQuotaReady', 'reservedEntries', 'committedEntries', 'reservedBytes', 'committedBytes']
    .some((field) => !Number.isSafeInteger(quotas[field]) || Number(quotas[field]) < 0)) {
    throw new Error('Backup manifest quota summary is invalid');
  }
  const unfinished = raw.unfinished as Record<string, unknown> | undefined;
  if (!unfinished || !Number.isSafeInteger(unfinished.mediaOperations) || Number(unfinished.mediaOperations) < 0 ||
    !unfinished.mediaOperationStates || typeof unfinished.mediaOperationStates !== 'object' ||
    !Number.isSafeInteger(unfinished.pendingCacheEvents) || Number(unfinished.pendingCacheEvents) < 0) {
    throw new Error('Backup manifest unfinished operations summary is invalid');
  }
  const keyring = raw.keyring as Record<string, unknown> | undefined;
  if (!keyring || keyring.storage !== 'separate' || typeof keyring.active !== 'string' ||
    !Array.isArray(keyring.keyIds) || keyring.keyIds.some((id) => typeof id !== 'string') ||
    typeof keyring.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(keyring.sha256)) {
    throw new Error('Backup manifest keyring summary is invalid');
  }
  const quarantineRaw = raw.quarantine as Record<string, unknown> | undefined;
  if (!quarantineRaw || typeof quarantineRaw.present !== 'boolean') {
    throw new Error('Backup manifest quarantine summary is invalid');
  }
  const quarantine: BackupManifest['quarantine'] = quarantineRaw.present
    ? { present: true, ...validateTreeManifest(quarantineRaw, 'Quarantine backup') }
    : { present: false };
  const retention = raw.retention as Record<string, unknown> | undefined;
  if (!retention || !Number.isSafeInteger(retention.days) || Number(retention.days) < 1 ||
    typeof retention.expiresAt !== 'string' || !Number.isFinite(Date.parse(retention.expiresAt))) {
    throw new Error('Backup manifest retention policy is invalid');
  }
  return {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    backupId: raw.backupId,
    createdAt: raw.createdAt,
    source: {
      database: source.database,
      appVersion: source.appVersion as BackupAppVersion,
    },
    consistency: {
      writersStopped: true,
      snapshotStartedAt: consistency.snapshotStartedAt,
      snapshotCompletedAt: consistency.snapshotCompletedAt,
      databaseUnchanged: true,
      filesUnchanged: true,
      databaseDigest: consistency.databaseDigest,
    },
    collections,
    documentCount: Number(raw.documentCount),
    media,
    migration: migration as unknown as MigrationSummary,
    quotas: quotas as unknown as QuotaSummary,
    unfinished: unfinished as unknown as UnfinishedSummary,
    keyring: {
      active: keyring.active,
      keyIds: keyring.keyIds as string[],
      sha256: keyring.sha256,
      storage: 'separate',
    },
    quarantine,
    retention: { days: Number(retention.days), expiresAt: retention.expiresAt },
  };
}

async function verifyCollectionArchive(backupDir: string, collections: readonly CollectionManifest[]): Promise<void> {
  for (const collection of collections) {
    const filePath = resolveInside(backupDir, collection.file, 'Backup collection archive');
    const hashed = await hashFileNoFollow(filePath);
    if (hashed.sha256 !== collection.sha256) throw new Error(`Backup collection archive ${collection.name} checksum mismatch`);
    let expectedCount = 0;
    const lineHash = createHash('sha256');
    const reader = createInterface({ input: createReadStream(filePath, { encoding: 'utf8' }), crlfDelay: Infinity });
    try {
      for await (const line of reader) {
        if (!line) continue;
        expectedCount += 1;
        lineHash.update(`${line}\n`);
        fromEjson<Document>(line);
      }
    } finally {
      reader.close();
    }
    if (expectedCount !== collection.documentCount || lineHash.digest('hex') !== collection.sha256) {
      throw new Error(`Backup collection archive ${collection.name} content checksum mismatch`);
    }
  }
}

async function verifyKeyringBackup(
  keyringBackupFile: string,
  manifest: BackupManifest,
): Promise<{ active: string; keyIds: string[]; sha256: string; data: Buffer }> {
  const absolute = path.resolve(keyringBackupFile);
  assertPrivateSecretFile('FIELD_ENCRYPTION_KEYRING', absolute);
  const file = await readNoFollow(absolute);
  if (file.sha256 !== manifest.keyring.sha256) throw new Error('Keyring backup checksum does not match the backup manifest');
  const parsed = parseFieldKeyring(file.data.toString('utf8'));
  const keyIds = [...parsed.keys.keys()].sort();
  if (parsed.active !== manifest.keyring.active || keyIds.join(',') !== [...manifest.keyring.keyIds].sort().join(',')) {
    throw new Error('Keyring backup key IDs do not match the backup manifest');
  }
  return { active: parsed.active, keyIds, sha256: file.sha256, data: file.data };
}

export async function verifyBackupArchive(
  backupDir: string,
  options: VerifyBackupOptions,
): Promise<VerifyBackupResult> {
  const manifest = await readBackupManifest(backupDir);
  await verifyCollectionArchive(backupDir, manifest.collections);
  const keyring = await verifyKeyringBackup(options.keyringBackupFile, manifest);
  await verifyTreeAgainstManifest(path.join(backupDir, 'static'), manifest.media.static, 'Static media backup', true);
  await verifyTreeAgainstManifest(path.join(backupDir, 'staging'), manifest.media.staging, 'Staging media backup', true);
  let quarantineFiles = 0;
  if (manifest.quarantine.present) {
    if (!options.quarantineBackupDir) throw new Error('Quarantine backup directory is required by this backup');
    await verifyTreeAgainstManifest(options.quarantineBackupDir, manifest.quarantine, 'Quarantine backup', true);
    quarantineFiles = manifest.quarantine.fileCount;
  } else if (options.quarantineBackupDir) {
    throw new Error('Backup does not contain a quarantine component');
  }
  return {
    backupId: manifest.backupId,
    collectionCount: manifest.collections.length,
    documentCount: manifest.documentCount,
    staticFiles: manifest.media.static.fileCount,
    stagingFiles: manifest.media.staging.fileCount,
    quarantineFiles,
    keyringActive: keyring.active,
    keyringSha256: keyring.sha256,
  };
}

interface TtlField {
  field: string;
  seconds: number;
}

interface ExpectedCollection {
  name: string;
  ttlFields: TtlField[];
  expectedCount: number;
  expectedHash?: string;
  ttlDocs?: Map<string, { hash: string; expiresAt: number }>;
}

function numericValue(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value && typeof value === 'object' && 'valueOf' in value && typeof value.valueOf === 'function') {
    const converted = Number((value as { valueOf: () => unknown }).valueOf());
    if (Number.isFinite(converted)) return converted;
  }
  return undefined;
}

function collectionTtlFields(collection: CollectionManifest): TtlField[] {
  const fields = new Map<string, number>();
  for (const indexEjson of collection.indexes) {
    let parsed: Record<string, unknown>;
    try {
      parsed = fromEjson<Record<string, unknown>>(indexEjson);
    } catch {
      continue;
    }
    const seconds = numericValue(parsed.expireAfterSeconds);
    const key = parsed.key;
    if (seconds === undefined || seconds < 0 ||
      !key || typeof key !== 'object' || Array.isArray(key)) continue;
    const keys = Object.keys(key as Record<string, unknown>);
    if (keys.length !== 1) continue;
    fields.set(keys[0], seconds);
  }
  return [...fields.entries()].map(([field, seconds]) => ({ field, seconds }));
}

function nestedFieldValue(document: Document, field: string): unknown {
  let current: unknown = document;
  for (const part of field.split('.')) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return undefined;
    current = (current as Document)[part];
  }
  return current;
}

function dateValue(value: unknown): Date | undefined {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value : undefined;
}

function isFutureDate(value: unknown, nowMs: number): boolean {
  const date = dateValue(value);
  return Boolean(date && date.getTime() > nowMs);
}

function earliestTtlExpiry(document: Document, ttlFields: readonly TtlField[]): number {
  let earliest = Number.POSITIVE_INFINITY;
  for (const ttl of ttlFields) {
    const value = dateValue(nestedFieldValue(document, ttl.field));
    if (value) earliest = Math.min(earliest, value.getTime() + ttl.seconds * 1000);
  }
  return earliest;
}

function emptyRestorePolicy(now: Date): RestorePolicyReport {
  return {
    version: 1,
    appliedAt: now.toISOString(),
    removedDocuments: {},
    removedByReason: {},
    removedExpiredLeases: 0,
    clearedExpiredLeaseFields: 0,
    removedExpiredQuotaReservations: 0,
    removedExpiredQuotaReservedBytes: 0,
    clearedExpiredMfaPending: 0,
    ttlDeletedDuringVerification: 0,
  };
}

function recordPolicyRemoval(stats: RestorePolicyReport, collectionName: string, reason: string): void {
  stats.removedDocuments[collectionName] = (stats.removedDocuments[collectionName] ?? 0) + 1;
  stats.removedByReason[reason] = (stats.removedByReason[reason] ?? 0) + 1;
}

function validateProtectedDocument(
  collectionName: string,
  document: Document,
  encryption: FieldEncryption,
): void {
  for (const target of FIELD_TARGETS) {
    if (target.collection !== collectionName) continue;
    const value: unknown = document[target.field];
    if (typeof value !== 'string' || value === '' || !value.startsWith('enc:')) continue;
    try {
      encryption.decrypt(value, target.purpose, target.context(document));
    } catch {
      throw new Error(`Restored encrypted field ${collectionName}.${target.field} could not be decrypted`);
    }
  }
}

function applyRestorePolicy(
  collectionName: string,
  document: Document,
  nowMs: number,
  ttlFields: readonly TtlField[],
  stats: RestorePolicyReport,
): Document | null {
  if (collectionName === 'sessions') {
    // Revoked sessions keep revokedAt and therefore stay invalid; expired or
    // malformed sessions must not be restored as usable credentials.
    if (!isFutureDate(document.expiresAt, nowMs)) {
      recordPolicyRemoval(stats, collectionName, 'expired-session');
      return null;
    }
  } else if (collectionName === 'recoverytokens') {
    if (!isFutureDate(document.expiresAt, nowMs)) {
      recordPolicyRemoval(stats, collectionName, 'expired-one-time-token');
      return null;
    }
  } else if (collectionName === 'mfa_challenges') {
    if (!isFutureDate(document.expiresAt, nowMs)) {
      recordPolicyRemoval(stats, collectionName, 'expired-mfa-challenge');
      return null;
    }
  } else if (collectionName === 'auth_confirmations') {
    if (!isFutureDate(document.expiresAt, nowMs)) {
      recordPolicyRemoval(stats, collectionName, 'expired-auth-confirmation');
      return null;
    }
  } else if (collectionName === 'users') {
    if (Array.isArray(document.quotaEntries)) {
      const kept: unknown[] = [];
      let removedCount = 0;
      let removedBytes = 0;
      for (const rawEntry of document.quotaEntries as unknown[]) {
        if (rawEntry && typeof rawEntry === 'object' && !Array.isArray(rawEntry)) {
          const entry = rawEntry as Record<string, unknown>;
          if (entry.state === 'reserved' && !isFutureDate(entry.expiresAt, nowMs)) {
            removedCount += 1;
            const bytes = numericValue(entry.bytes);
            if (bytes !== undefined && Number.isSafeInteger(bytes) && bytes >= 0) removedBytes += bytes;
            continue;
          }
        }
        kept.push(rawEntry);
      }
      if (removedCount > 0) {
        document.quotaEntries = kept;
        stats.removedExpiredQuotaReservations += removedCount;
        stats.removedExpiredQuotaReservedBytes += removedBytes;
      }
    }
    if ((document.mfaPendingSecret !== undefined || document.mfaPendingExpiresAt !== undefined) &&
      !isFutureDate(document.mfaPendingExpiresAt, nowMs)) {
      delete document.mfaPendingSecret;
      delete document.mfaPendingExpiresAt;
      stats.clearedExpiredMfaPending += 1;
    }
  } else if (collectionName === '_gurach_upload_slots') {
    if (Array.isArray(document.leases)) {
      const kept: Document[] = [];
      let removed = 0;
      let maxExpiry = 0;
      for (const rawLease of document.leases as unknown[]) {
        if (rawLease && typeof rawLease === 'object' && !Array.isArray(rawLease) &&
          isFutureDate((rawLease as Document).expiresAt, nowMs)) {
          const lease = rawLease as Document;
          kept.push(lease);
          const expiresAt = dateValue(lease.expiresAt)!.getTime();
          if (expiresAt > maxExpiry) maxExpiry = expiresAt;
        } else {
          removed += 1;
        }
      }
      if (removed > 0) stats.removedExpiredLeases += removed;
      if (kept.length === 0) {
        recordPolicyRemoval(stats, collectionName, 'expired-upload-slot');
        return null;
      }
      if (removed > 0) {
        document.leases = kept;
        document.expireAt = new Date(maxExpiry);
      }
    }
  } else if (collectionName === 'mediaoperations' || collectionName === 'cacheevents') {
    if ((document.leaseOwner !== undefined || document.leaseToken !== undefined || document.leaseUntil !== undefined) &&
      !isFutureDate(document.leaseUntil, nowMs)) {
      delete document.leaseOwner;
      delete document.leaseToken;
      delete document.leaseUntil;
      stats.clearedExpiredLeaseFields += 1;
    }
  } else if (collectionName === 'metadata_provider_slots') {
    if (document.token !== undefined && !isFutureDate(document.next, nowMs)) {
      delete document.token;
      stats.clearedExpiredLeaseFields += 1;
    }
  }
  if (ttlFields.length > 0 && earliestTtlExpiry(document, ttlFields) <= nowMs) {
    recordPolicyRemoval(stats, collectionName, 'ttl-expired');
    return null;
  }
  return document;
}

async function restoreCollections(
  db: Db,
  backupDir: string,
  manifest: BackupManifest,
  policy: { nowMs: number; stats: RestorePolicyReport; encryption: FieldEncryption },
): Promise<Map<string, ExpectedCollection>> {
  const expectedCollections = new Map<string, ExpectedCollection>();
  for (const collection of manifest.collections) {
    const exists = await db.listCollections({ name: collection.name }, { nameOnly: true }).hasNext();
    if (!exists) {
      let collectionOptions: Document = {};
      try {
        collectionOptions = fromEjson<Document>(collection.options);
      } catch {
        throw new Error(`Collection options for ${collection.name} are invalid`);
      }
      await db.createCollection(collection.name, collectionOptions);
    }
    const target = db.collection(collection.name);
    const filePath = resolveInside(backupDir, collection.file, 'Backup collection archive');
    const reader = createInterface({ input: createReadStream(filePath, { encoding: 'utf8' }), crlfDelay: Infinity });
    const ttlFields = collectionTtlFields(collection);
    const ttlDocs = ttlFields.length > 0
      ? new Map<string, { hash: string; expiresAt: number }>()
      : undefined;
    const expectedHash = createHash('sha256');
    let expectedCount = 0;
    let batch: Document[] = [];
    try {
      for await (const line of reader) {
        if (!line) continue;
        const raw = fromEjson<Document>(line);
        validateProtectedDocument(collection.name, raw, policy.encryption);
        const document = applyRestorePolicy(collection.name, raw, policy.nowMs, ttlFields, policy.stats);
        if (!document) continue;
        expectedCount += 1;
        if (ttlDocs) {
          ttlDocs.set(toEjson(document._id), {
            hash: sha256Hex(toEjson(document)),
            expiresAt: earliestTtlExpiry(document, ttlFields),
          });
        } else {
          expectedHash.update(`${toEjson(document)}\n`);
        }
        batch.push(document);
        if (batch.length >= 500) {
          await target.insertMany(batch, { ordered: true });
          batch = [];
        }
      }
      if (batch.length > 0) await target.insertMany(batch, { ordered: true });
    } finally {
      reader.close();
    }
    expectedCollections.set(collection.name, {
      name: collection.name,
      ttlFields,
      expectedCount,
      ...(ttlDocs ? { ttlDocs } : { expectedHash: expectedHash.digest('hex') }),
    });
    for (const indexEjson of collection.indexes) {
      const parsedIndex = fromEjson<Record<string, unknown>>(indexEjson);
      if (parsedIndex.name === '_id_') continue;
      const key = parsedIndex.key as IndexSpecification | undefined;
      if (!key) throw new Error(`Backup index definition for ${collection.name} is invalid`);
      const indexOptions = { ...parsedIndex } as Record<string, unknown>;
      delete indexOptions.key;
      delete indexOptions.v;
      delete indexOptions.ns;
      delete indexOptions.background;
      await target.createIndex(key, indexOptions as CreateIndexesOptions);
    }
  }
  return expectedCollections;
}

async function verifyRestoredCollections(
  db: Db,
  manifest: BackupManifest,
  expectedCollections: Map<string, ExpectedCollection>,
  policy: RestorePolicyReport,
): Promise<{ collections: { name: string; documents: number; indexes: number }[] }> {
  const actualNames = (await listUserCollections(db)).map((collection) => collection.name);
  const expectedNames = manifest.collections.map((collection) => collection.name).sort();
  if (actualNames.join('\n') !== expectedNames.join('\n')) {
    throw new Error('Restored MongoDB collection list does not match the backup manifest');
  }
  const result: { name: string; documents: number; indexes: number }[] = [];
  for (const collection of manifest.collections) {
    const expected = expectedCollections.get(collection.name);
    if (!expected) throw new Error(`Expected state for restored collection ${collection.name} is missing`);
    let count = 0;
    if (expected.ttlDocs) {
      const remaining = new Map(expected.ttlDocs);
      const cursor = db.collection(collection.name).find({}, { promoteValues: false }).sort({ _id: 1 });
      for await (const document of cursor) {
        count += 1;
        const idKey = toEjson(document._id);
        const expectedDocument = remaining.get(idKey);
        if (!expectedDocument) {
          throw new Error(`Restored collection ${collection.name} contains an unexpected document`);
        }
        if (sha256Hex(toEjson(document)) !== expectedDocument.hash) {
          throw new Error(`Restored collection ${collection.name} contains a changed document`);
        }
        remaining.delete(idKey);
      }
      const verifyNow = Date.now();
      for (const expectedDocument of remaining.values()) {
        if (expectedDocument.expiresAt <= verifyNow) {
          // MongoDB TTL monitor legally removed an already expired document
          // during restore verification; this is not archive corruption.
          policy.ttlDeletedDuringVerification += 1;
          continue;
        }
        throw new Error(`Restored collection ${collection.name} is missing an unexpired document`);
      }
    } else {
      const hash = createHash('sha256');
      const cursor = db.collection(collection.name).find({}, { promoteValues: false }).sort({ _id: 1 });
      for await (const document of cursor) {
        hash.update(`${toEjson(document)}\n`);
        count += 1;
      }
      if (!expected.expectedHash || count !== expected.expectedCount || hash.digest('hex') !== expected.expectedHash) {
        throw new Error(`Restored collection ${collection.name} does not match the expected restore policy checksum`);
      }
    }
    const indexes = await readIndexesEjson(db, collection.name);
    if (indexes.join('\n') !== [...collection.indexes].sort().join('\n')) {
      throw new Error(`Restored collection ${collection.name} indexes do not match the backup`);
    }
    result.push({ name: collection.name, documents: count, indexes: indexes.length });
  }
  return { collections: result };
}

async function rebindMigrationFingerprints(db: Db, targetFingerprint: string): Promise<{ states: number; journal: number }> {
  const filter = { targetFingerprint: { $type: 'string', $ne: targetFingerprint } };
  const states = await db.collection(MIGRATION_STATE_COLLECTION).updateMany(filter, { $set: { targetFingerprint } });
  const journal = await db.collection(MIGRATION_JOURNAL_COLLECTION).updateMany(filter, { $set: { targetFingerprint } });
  return { states: states.modifiedCount, journal: journal.modifiedCount };
}

async function verifyMigrationSummary(
  db: Db,
  manifest: BackupManifest,
  targetFingerprint: string,
): Promise<{ afterRebind: MigrationSummary; reboundStates: number; reboundJournal: number }> {
  const before = await captureMigrationSummary(db);
  if (before.journalCount !== manifest.migration.journalCount ||
    JSON.stringify(before.journalOutcomes) !== JSON.stringify(manifest.migration.journalOutcomes)) {
    throw new Error('Restored migration journal summary does not match the backup');
  }
  if (before.journalDigest !== manifest.migration.journalDigest) {
    throw new Error('Restored migration journal digest does not match the backup');
  }
  const expectedStates = manifest.migration.states;
  if (before.states.length !== expectedStates.length) throw new Error('Restored migration states do not match the backup');
  for (const state of expectedStates) {
    const actual = before.states.find((candidate) => candidate.id === state.id);
    if (!actual || actual.migrationVersion !== state.migrationVersion || actual.status !== state.status ||
      actual.lastCheckpoint !== state.lastCheckpoint) {
      throw new Error(`Restored migration state ${state.id} does not match the backup`);
    }
    if (actual.status === 'running') throw new Error('Restored backup still has a running migration');
  }
  const rebound = await rebindMigrationFingerprints(db, targetFingerprint);
  const after = await captureMigrationSummary(db);
  for (const state of expectedStates) {
    const actual = after.states.find((candidate) => candidate.id === state.id);
    if (!actual) throw new Error('Restored migration state disappeared after fingerprint rebinding');
    if (state.targetFingerprint !== null && actual.targetFingerprint !== targetFingerprint) {
      throw new Error(`Restored migration state ${state.id} was not rebound to the target topology`);
    }
    if (state.targetFingerprint === null && actual.targetFingerprint !== null) {
      throw new Error(`Restored migration state ${state.id} acquired an unexpected target fingerprint`);
    }
  }
  return {
    afterRebind: after,
    reboundStates: rebound.states,
    reboundJournal: rebound.journal,
  };
}

async function verifyProtectedFields(db: Db, keyringFile: string): Promise<{
  activeKeyId: string;
  keyIds: string[];
  encryptedFields: number;
  legacyFields: number;
  unreadable: number;
}> {
  const keyring = loadFieldKeyringFile(keyringFile);
  const encryption = new FieldEncryption(keyring);
  let encryptedFields = 0;
  let legacyFields = 0;
  let unreadable = 0;
  for (const target of FIELD_TARGETS) {
    const cursor = db.collection(target.collection).find({ [target.field]: { $exists: true } });
    for await (const row of cursor) {
      const value: unknown = row[target.field];
      if (typeof value !== 'string' || value === '') continue;
      if (!value.startsWith('enc:')) {
        legacyFields += 1;
        continue;
      }
      encryptedFields += 1;
      try {
        encryption.decrypt(value, target.purpose, target.context(row));
      } catch {
        unreadable += 1;
      }
    }
  }
  return {
    activeKeyId: keyring.active,
    keyIds: [...keyring.keys.keys()].sort(),
    encryptedFields,
    legacyFields,
    unreadable,
  };
}

function addDangling(issues: Map<string, number>, label: string, count: number): void {
  if (count > 0) issues.set(label, (issues.get(label) ?? 0) + count);
}

async function verifyRestoredLinks(
  db: Db,
  staticDir: string,
  stagingDir: string,
  manifest: BackupManifest,
  policy: RestorePolicyReport,
): Promise<{ checked: number; issues: string[] }> {
  const issues = new Map<string, number>();
  let checked = 0;
  const users = await db.collection('users').find({}, { projection: { _id: 1 } }).toArray();
  const userIds = new Set(users.map((row) => String(row._id)));
  const tracks = await db.collection('tracks')
    .find({}, { projection: { _id: 1, lifecycle: 1, audio: 1, picture: 1, ownerId: 1 } })
    .toArray();
  const trackIds = new Set(tracks.map((row) => String(row._id)));
  const trackById = new Map(tracks.map((row) => [String(row._id), row]));
  const comments = await db.collection('comments').find({}, { projection: { _id: 1, track_id: 1, authorId: 1, migrationQuarantineId: 1 } }).toArray();
  const commentIds = new Set(comments.map((row) => String(row._id)));

  const safeMediaKey = (key: string): boolean => !key.includes('/') && !key.includes('\\') && key !== '.' && key !== '..' && !key.startsWith('.');
  const checkFile = async (kind: 'audio' | 'picture', key: string): Promise<boolean> => {
    if (!safeMediaKey(key)) return false;
    const full = resolveInside(staticDir, `${kind}/${key}`, 'Restored media');
    const stats = await lstatOrUndefined(full);
    return Boolean(stats?.isFile() && !stats.isSymbolicLink());
  };
  let trackRefs = 0;
  let userRefs = 0;
  let mediaRefs = 0;
  for (const track of tracks) {
    if (track.ownerId !== undefined && track.ownerId !== null) {
      userRefs += 1;
      if (!userIds.has(String(track.ownerId))) addDangling(issues, 'tracks.ownerId', 1);
    }
    if (track.lifecycle === 'active' || track.lifecycle === undefined) {
      if (typeof track.audio !== 'string' || !track.audio || !await checkFile('audio', track.audio)) {
        addDangling(issues, 'tracks.audio', 1);
      } else {
        mediaRefs += 1;
      }
      if (track.picture !== undefined && track.picture !== null && track.picture !== '') {
        if (typeof track.picture !== 'string' || !await checkFile('picture', track.picture)) {
          addDangling(issues, 'tracks.picture', 1);
        } else {
          mediaRefs += 1;
        }
      }
    }
  }
  for (const comment of comments) {
    if (comment.migrationQuarantineId !== undefined) continue;
    trackRefs += 1;
    if (!trackIds.has(String(comment.track_id))) addDangling(issues, 'comments.track_id', 1);
    if (comment.authorId !== undefined && comment.authorId !== null) {
      userRefs += 1;
      if (!userIds.has(String(comment.authorId))) addDangling(issues, 'comments.authorId', 1);
    }
  }
  const checkUserId = async (collection: string, field: string): Promise<void> => {
    const rows = await db.collection(collection).find({ [field]: { $exists: true, $ne: null } }, { projection: { [field]: 1 } }).toArray();
    for (const row of rows) {
      userRefs += 1;
      if (!userIds.has(String(row[field]))) addDangling(issues, `${collection}.${field}`, 1);
    }
  };
  const checkTrackId = async (collection: string, field: string): Promise<void> => {
    const rows = await db.collection(collection).find({ [field]: { $exists: true, $ne: null } }, { projection: { [field]: 1 } }).toArray();
    for (const row of rows) {
      trackRefs += 1;
      if (!trackIds.has(String(row[field]))) addDangling(issues, `${collection}.${field}`, 1);
    }
  };
  await checkUserId('sessions', 'userId');
  await checkUserId('recoverytokens', 'userId');
  await checkUserId('mfa_challenges', 'userId');
  await checkUserId('auth_confirmations', 'userId');
  await checkUserId('accountfavorites', 'userId');
  await checkUserId('accountlistens', 'userId');
  await checkUserId('queues', 'userId');
  await checkUserId('playlists', 'ownerId');
  await checkUserId('friend_request_counters', 'userId');
  await checkUserId('mediaoperations', 'ownerId');
  await checkUserId('social_relations', 'userLowId');
  await checkUserId('social_relations', 'userHighId');
  await checkUserId('notifications', 'recipientId');
  await checkUserId('notifications', 'actorId');
  await checkUserId('trackreports', 'reporterId');
  await checkTrackId('accountfavorites', 'trackId');
  await checkTrackId('accountlistens', 'trackId');
  await checkTrackId('cacheevents', 'trackId');
  await checkTrackId('notifications', 'trackId');
  await checkTrackId('trackreports', 'trackId');
  // Pending upload operations intentionally hold a preallocated trackId before the track exists.
  const completedOperations = await db.collection('mediaoperations')
    .find({ $or: [{ kind: 'delete' }, { state: 'done', result: { $ne: 'failed' } }] }, { projection: { trackId: 1 } })
    .toArray();
  for (const operation of completedOperations) {
    trackRefs += 1;
    if (!trackIds.has(String(operation.trackId))) addDangling(issues, 'mediaoperations.trackId', 1);
  }

  const queues = await db.collection('queues').find({}, { projection: { entries: 1 } }).toArray();
  for (const queue of queues) {
    if (!Array.isArray(queue.entries)) {
      addDangling(issues, 'queues.entries', 1);
      continue;
    }
    for (const entry of queue.entries as Document[]) {
      trackRefs += 1;
      if (!trackIds.has(String(entry.trackId))) addDangling(issues, 'queues.entries.trackId', 1);
    }
  }
  const playlists = await db.collection('playlists').find({}, { projection: { trackIds: 1 } }).toArray();
  for (const playlist of playlists) {
    if (!Array.isArray(playlist.trackIds)) {
      addDangling(issues, 'playlists.trackIds', 1);
      continue;
    }
    for (const trackId of playlist.trackIds as unknown[]) {
      trackRefs += 1;
      if (!trackIds.has(String(trackId))) addDangling(issues, 'playlists.trackIds', 1);
    }
  }
  const quarantined = await db.collection('comment_quarantine').find({}, { projection: { originalId: 1 } }).toArray();
  for (const row of quarantined) {
    trackRefs += 1;
    if (!commentIds.has(String(row.originalId))) addDangling(issues, 'comment_quarantine.originalId', 1);
  }
  for (const collection of ['artworkwearresets', 'musicfindingentries']) {
    const rows = await db.collection(collection).find({}, { projection: { _id: 1 } }).toArray();
    for (const row of rows) {
      const entryId: unknown = row._id;
      if (typeof entryId !== 'string') continue;
      const [userId, trackId] = entryId.split(':');
      if (userId !== undefined && trackId !== undefined) {
        userRefs += 1;
        trackRefs += 1;
        if (!userIds.has(userId)) addDangling(issues, `${collection}.userId`, 1);
        if (!trackIds.has(trackId)) addDangling(issues, `${collection}.trackId`, 1);
      }
    }
  }

  const unfinished = await captureUnfinishedSummary(db);
  if (JSON.stringify(unfinished) !== JSON.stringify(manifest.unfinished)) {
    throw new Error('Restored unfinished operations summary does not match the backup');
  }
  for (const collectionName of ['users', 'tracks', 'comments']) {
    checked += await db.collection(collectionName).countDocuments();
  }
  const pendingOperations = await db.collection('mediaoperations')
    .find({ state: { $in: ['queued', 'processing', 'uploading', 'publishing'] } }, {
      projection: { operationId: 1, state: 1, stageDirectory: 1 },
    }).toArray();
  for (const operation of pendingOperations) {
    if (typeof operation.stageDirectory !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(operation.stageDirectory)) {
      addDangling(issues, 'mediaoperations.stageDirectory', 1);
      continue;
    }
    const stagePath = path.join(stagingDir, operation.stageDirectory);
    const stats = await lstatOrUndefined(stagePath);
    if (!stats?.isDirectory() || stats.isSymbolicLink()) {
      addDangling(issues, 'mediaoperations.staging', 1);
      continue;
    }
    for (const fileName of ['audio.upload', 'picture.upload']) {
      const fileStats = await lstatOrUndefined(path.join(stagePath, fileName));
      if (!fileStats?.isFile() || fileStats.isSymbolicLink()) addDangling(issues, 'mediaoperations.stagingFiles', 1);
    }
  }
  // Validate quota entries against restored data and compare the aggregate summary.
  const trackIdForQuota = new Set(trackById.keys());
  let quotaIssues = 0;
  const quotaUsers = await db.collection('users')
    .find({}, { projection: { _id: 1, quotaReady: 1, quotaEntries: 1 } })
    .toArray();
  for (const user of quotaUsers) {
    if (user.quotaReady !== true) continue;
    if (!Array.isArray(user.quotaEntries)) {
      quotaIssues += 1;
      continue;
    }
    const seenOperationIds = new Set<string>();
    for (const entry of user.quotaEntries as Document[]) {
      checked += 1;
      if (!entry || typeof entry !== 'object' || typeof entry.operationId !== 'string' || !entry.operationId ||
        seenOperationIds.has(entry.operationId) || !Number.isSafeInteger(entry.bytes) || Number(entry.bytes) < 0) {
        quotaIssues += 1;
        continue;
      }
      seenOperationIds.add(entry.operationId);
      if (entry.state === 'reserved') {
        if (!(entry.expiresAt instanceof Date) || !Number.isFinite(entry.expiresAt.getTime())) quotaIssues += 1;
      } else if (entry.state === 'committed') {
        if (entry.trackId === undefined || entry.trackId === null || !trackIdForQuota.has(String(entry.trackId))) quotaIssues += 1;
      } else {
        quotaIssues += 1;
      }
    }
  }
  addDangling(issues, 'users.quotaEntries', quotaIssues);
  const quotas = await captureQuotaSummary(db);
  const expectedReservedEntries = manifest.quotas.reservedEntries - policy.removedExpiredQuotaReservations;
  const expectedReservedBytes = manifest.quotas.reservedBytes - policy.removedExpiredQuotaReservedBytes;
  if (quotas.usersWithQuotaReady !== manifest.quotas.usersWithQuotaReady ||
    quotas.committedEntries !== manifest.quotas.committedEntries ||
    quotas.committedBytes !== manifest.quotas.committedBytes ||
    quotas.reservedEntries !== expectedReservedEntries ||
    quotas.reservedBytes !== expectedReservedBytes) {
    throw new Error('Restored quota summary does not match the backup after expiration policy');
  }
  return {
    checked: checked + mediaRefs,
    issues: [...issues.entries()].map(([label, count]) => `${label}: ${count}`),
  };
}

async function assertCleanTarget(db: Db): Promise<void> {
  const collections = (await db.listCollections({}, { nameOnly: true }).toArray())
    .filter((collection) => !collection.name.startsWith('system.'));
  if (collections.length > 0) throw new Error('Restore target database is not empty; refusing to overwrite it');
}

export async function restoreBackup(options: RestoreBackupOptions): Promise<RestoreBackupReport> {
  const startedAt = Date.now();
  validateBackupDatabaseName(options.targetDatabase);
  if (options.keyringBackupFile === options.restoredKeyringFile) {
    throw new Error('Restored keyring must be restored to a separate path outside the backup archive');
  }
  if (!path.isAbsolute(options.keyringBackupFile) || !path.isAbsolute(options.restoredKeyringFile)) {
    throw new Error('Keyring backup and restored keyring paths must be absolute');
  }
  const backupDir = path.resolve(options.backupDir);
  const manifest = await readBackupManifest(backupDir);
  if (manifest.source.database === options.targetDatabase && options.allowSameDatabaseName !== true) {
    throw new Error('Restore target uses the source database name without explicit confirmation');
  }
  const verified = await verifyBackupArchive(backupDir, {
    keyringBackupFile: options.keyringBackupFile,
    ...(options.quarantineBackupDir ? { quarantineBackupDir: options.quarantineBackupDir } : {}),
  });
  if (manifest.quarantine.present && !options.restoredQuarantineDir) {
    throw new Error('Restored quarantine directory is required by this backup');
  }
  const targetStatic = path.resolve(options.targetStaticDir);
  const targetStaging = path.resolve(options.targetStagingDir);
  if (isInside(targetStatic, targetStaging) || isInside(targetStaging, targetStatic)) {
    throw new Error('Restored MEDIA_STAGING_DIR must be separate from restored STATIC_DIR');
  }
  await assertFreshOrAbsentDirectory(targetStatic, 'Restore target STATIC_DIR');
  await assertFreshOrAbsentDirectory(targetStaging, 'Restore target MEDIA_STAGING_DIR');
  const restoredKeyring = path.resolve(options.restoredKeyringFile);
  if (isInside(targetStatic, restoredKeyring) || isInside(targetStaging, restoredKeyring)) {
    throw new Error('Restored keyring must be outside restored media directories');
  }
  const keyParent = path.dirname(restoredKeyring);
  await validatePrivateDirectory(keyParent, 'Restored keyring directory');
  if (await lstatOrUndefined(restoredKeyring)) throw new Error('Restored keyring path already exists');
  let restoredQuarantine: string | undefined;
  if (manifest.quarantine.present) {
    if (!options.quarantineBackupDir || !options.restoredQuarantineDir) {
      throw new Error('Quarantine backup and restore targets are required by this backup');
    }
    restoredQuarantine = path.resolve(options.restoredQuarantineDir);
    if (
      isInside(targetStatic, restoredQuarantine) || isInside(restoredQuarantine, targetStatic) ||
      isInside(targetStaging, restoredQuarantine) || isInside(restoredQuarantine, targetStaging) ||
      isInside(targetStatic, restoredQuarantine)
    ) {
      throw new Error('Restored quarantine must be separate from restored media directories');
    }
    await assertFreshOrAbsentDirectory(restoredQuarantine, 'Restore target quarantine directory');
  }
  const keyringBytes = await verifyKeyringBackup(options.keyringBackupFile, manifest);
  const client = new MongoClient(options.targetUri, {
    appName: 'gurach-backup-restore',
    serverSelectionTimeoutMS: 10_000,
  });
  const createdDirs: string[] = [];
  let createdKeyring = false;
  let databaseTouched = false;
  try {
    await client.connect();
    const db = client.db(options.targetDatabase);
    await assertCleanTarget(db);
    const hello = await client.db('admin').command({ hello: 1 }) as Record<string, unknown>;
    if (hello.isWritablePrimary !== true) throw new Error('Restore requires a writable MongoDB primary');
    const targetFingerprint = createTargetFingerprint(options.targetDatabase, hello);

    const keyParentReal = await realpath(path.dirname(restoredKeyring));
    const restoredKeyringReal = path.join(keyParentReal, path.basename(restoredKeyring));
    await writePrivateFile(restoredKeyringReal, keyringBytes.data);
    createdKeyring = true;
    await syncDirectory(keyParentReal);

    for (const target of [targetStatic, targetStaging, ...(restoredQuarantine ? [restoredQuarantine] : [])]) {
      await mkdir(target, { recursive: true, mode: 0o700 });
      await chmod(target, 0o700);
      createdDirs.push(target);
    }
    const staticManifest = await copyTree(path.join(backupDir, 'static'), targetStatic, 'Static media restore', {
      privateSource: true,
      privateTarget: true,
    });
    const stagingManifest = await copyTree(path.join(backupDir, 'staging'), targetStaging, 'Staging media restore', {
      privateSource: true,
      privateTarget: true,
    });
    if (staticManifest.sha256 !== manifest.media.static.sha256 || stagingManifest.sha256 !== manifest.media.staging.sha256) {
      throw new Error('Restored media tree checksum does not match the backup manifest');
    }
    let quarantineFiles = 0;
    if (manifest.quarantine.present && options.quarantineBackupDir && restoredQuarantine) {
      const quarantineManifest = await copyTreeFromBytes(options.quarantineBackupDir, restoredQuarantine, 'Quarantine restore');
      if (quarantineManifest.sha256 !== manifest.quarantine.sha256 || quarantineManifest.fileCount !== manifest.quarantine.fileCount) {
        throw new Error('Restored quarantine tree checksum does not match the backup manifest');
      }
      quarantineFiles = quarantineManifest.fileCount;
    }

    const policyNow = options.now ?? new Date();
    if (!(policyNow instanceof Date) || !Number.isFinite(policyNow.getTime())) {
      throw new Error('Restore policy timestamp is invalid');
    }
    const policyStats = emptyRestorePolicy(policyNow);
    const encryption = new FieldEncryption(parseFieldKeyring(keyringBytes.data.toString('utf8')));
    databaseTouched = true;
    const expectedCollections = await restoreCollections(db, backupDir, manifest, {
      nowMs: policyNow.getTime(),
      stats: policyStats,
      encryption,
    });
    if (options.beforeVerification) await options.beforeVerification(db);
    const restoredCollections = await verifyRestoredCollections(db, manifest, expectedCollections, policyStats);
    const migration = await verifyMigrationSummary(db, manifest, targetFingerprint);
    const fields = await verifyProtectedFields(db, restoredKeyringReal);
    if (fields.unreadable > 0) {
      throw new Error(`Restored encrypted fields could not be decrypted: ${fields.unreadable}`);
    }
    const links = await verifyRestoredLinks(db, targetStatic, targetStaging, manifest, policyStats);
    if (links.issues.length > 0) {
      throw new Error(`Restored data has broken references: ${links.issues.join('; ')}`);
    }
    const quotas = await captureQuotaSummary(db);
    const unfinished = await captureUnfinishedSummary(db);
    return {
      backupId: manifest.backupId,
      targetDatabase: options.targetDatabase,
      targetFingerprint,
      restoredAt: new Date().toISOString(),
      restoreDurationMs: Date.now() - startedAt,
      collections: restoredCollections.collections,
      media: {
        staticFiles: verified.staticFiles,
        stagingFiles: verified.stagingFiles,
        quarantineFiles,
      },
      keyring: {
        activeKeyId: fields.activeKeyId,
        encryptedFields: fields.encryptedFields,
        legacyFields: fields.legacyFields,
        keyIds: fields.keyIds,
      },
      migration: {
        states: manifest.migration.states.length,
        journalCount: migration.afterRebind.journalCount,
        journalOutcomes: migration.afterRebind.journalOutcomes,
        reboundStates: migration.reboundStates,
        reboundJournalRecords: migration.reboundJournal,
        journalDigestBeforeRebind: manifest.migration.journalDigest,
        journalDigestAfterRebind: migration.afterRebind.journalDigest,
      },
      quotas,
      unfinished,
      links: { checked: links.checked, issues: links.issues.length },
      policy: policyStats,
    };
  } catch (error) {
    if (databaseTouched) await client.db(options.targetDatabase).dropDatabase().catch(() => undefined);
    if (createdKeyring) await unlink(path.join(await realpath(path.dirname(restoredKeyring)).catch(() => path.dirname(restoredKeyring)), path.basename(restoredKeyring))).catch(() => undefined);
    for (const dir of createdDirs.reverse()) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  } finally {
    await client.close().catch(() => undefined);
  }
}

async function readManifestHeader(backupDir: string): Promise<ManifestHeader> {
  const manifestPath = path.join(backupDir, 'manifest.json');
  const stats = await lstat(manifestPath);
  if (!stats.isFile() || stats.isSymbolicLink()) throw new Error('Manifest is not a regular file');
  const parsed = JSON.parse(await readFile(manifestPath, 'utf8')) as Partial<ManifestHeader>;
  if (parsed.schemaVersion !== BACKUP_SCHEMA_VERSION || typeof parsed.backupId !== 'string' || !BACKUP_ID.test(parsed.backupId)) {
    throw new Error('Manifest header is invalid');
  }
  const completed = parsed.consistency?.snapshotCompletedAt ?? parsed.createdAt;
  const expiresAt = parsed.retention?.expiresAt;
  if (typeof completed !== 'string' || !Number.isFinite(Date.parse(completed)) ||
    typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt))) {
    throw new Error('Manifest timestamps are invalid');
  }
  return parsed as ManifestHeader;
}

async function listCatalog(backupRoot: string): Promise<{ backupId: string; dir: string }[]> {
  const root = path.resolve(backupRoot);
  await validatePrivateDirectory(root, 'Backup catalog');
  const entries = await readdir(root);
  const runs: { backupId: string; dir: string }[] = [];
  for (const name of entries.sort()) {
    if (name.startsWith('.')) continue;
    if (!BACKUP_ID.test(name)) continue;
    const dir = path.join(root, name);
    const stats = await lstat(dir);
    if (stats.isDirectory() && !stats.isSymbolicLink()) runs.push({ backupId: name, dir });
  }
  return runs;
}

function retentionPlanFromRuns(
  runs: { backupId: string; dir: string; createdAt: Date; expiresAt: Date }[],
  now: Date,
): RetentionPlan {
  const sorted = [...runs].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  const newest = sorted[0]?.backupId ?? null;
  const eligible = sorted.filter((run) => run.backupId !== newest && now.getTime() >= run.expiresAt.getTime());
  const eligibleIds = new Set(eligible.map((run) => run.backupId));
  const protectedRuns = sorted.filter((run) => !eligibleIds.has(run.backupId));
  const planEligible = eligible
    .sort((left, right) => left.backupId.localeCompare(right.backupId))
    .map((run) => ({ backupId: run.backupId, expiresAt: run.expiresAt.toISOString() }));
  const fingerprint = sha256Hex(JSON.stringify(planEligible.map((run) => run.backupId)));
  return {
    now: now.toISOString(),
    newest,
    protected: protectedRuns.map((run) => run.backupId),
    eligible: planEligible,
    fingerprint,
  };
}

export async function backupStatus(
  backupRoot: string,
  options: { maxAgeMinutes?: number; now?: Date } = {},
): Promise<BackupStatusResult> {
  const maxAgeMinutes = options.maxAgeMinutes ?? 15;
  if (!Number.isFinite(maxAgeMinutes) || maxAgeMinutes < 0) throw new Error('Maximum backup age is invalid');
  const now = options.now ?? new Date();
  const runs = await listCatalog(backupRoot);
  const valid: { backupId: string; createdAt: Date; expiresAt: Date }[] = [];
  let invalidBackups = 0;
  for (const run of runs) {
    try {
      const header = await readManifestHeader(run.dir);
      const completed = header.consistency?.snapshotCompletedAt ?? header.createdAt!;
      valid.push({
        backupId: run.backupId,
        createdAt: new Date(completed),
        expiresAt: new Date(header.retention!.expiresAt!),
      });
    } catch {
      invalidBackups += 1;
    }
  }
  valid.sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  const latest = valid[0];
  if (!latest) {
    return {
      ok: false,
      overdue: true,
      maxAgeMinutes,
      now: now.toISOString(),
      validBackups: 0,
      invalidBackups,
      latest: null,
    };
  }
  const ageMs = Math.max(0, now.getTime() - latest.createdAt.getTime());
  const expired = now.getTime() >= latest.expiresAt.getTime();
  const overdue = ageMs > maxAgeMinutes * 60_000;
  return {
    ok: !overdue && !expired,
    overdue,
    maxAgeMinutes,
    now: now.toISOString(),
    validBackups: valid.length,
    invalidBackups,
    latest: {
      backupId: latest.backupId,
      createdAt: latest.createdAt.toISOString(),
      ageMs,
      expiresAt: latest.expiresAt.toISOString(),
      expired,
    },
  };
}

export async function planRetention(
  backupRoot: string,
  options: { now?: Date } = {},
): Promise<RetentionPlan> {
  const now = options.now ?? new Date();
  const runs: { backupId: string; dir: string; createdAt: Date; expiresAt: Date }[] = [];
  for (const run of await listCatalog(backupRoot)) {
    try {
      const header = await readManifestHeader(run.dir);
      runs.push({
        backupId: run.backupId,
        dir: run.dir,
        createdAt: new Date(header.consistency?.snapshotCompletedAt ?? header.createdAt!),
        expiresAt: new Date(header.retention!.expiresAt!),
      });
    } catch {
      // Invalid/unfinished runs are never deleted automatically.
    }
  }
  return retentionPlanFromRuns(runs, now);
}

export async function applyRetention(
  backupRoot: string,
  expectedFingerprint: string,
  options: { now?: Date } = {},
): Promise<{ plan: RetentionPlan; removed: string[] }> {
  if (!/^[a-f0-9]{64}$/.test(expectedFingerprint)) {
    throw new Error('Retention apply requires the fingerprint from a reviewed dry-run plan');
  }
  const root = path.resolve(backupRoot);
  const plan = await planRetention(root, options);
  if (plan.fingerprint !== expectedFingerprint) {
    throw new Error('Retention plan changed since review; generate a fresh dry-run plan');
  }
  const removed: string[] = [];
  for (const item of plan.eligible) {
    const dir = path.join(root, item.backupId);
    if (path.dirname(dir) !== root || !isInside(root, dir)) throw new Error('Retention path is outside the backup catalog');
    await rm(dir, { recursive: true, force: false });
    removed.push(item.backupId);
  }
  if (removed.length > 0) await syncDirectory(root);
  return { plan, removed };
}
