import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { redactSecrets, validateMongoUri } from '../common/env-validation.js';
import { assertPrivateSecretFile } from '../common/secrets.js';
import {
  applyRetention,
  backupStatus,
  createBackup,
  planRetention,
  restoreBackup,
  validateBackupDatabaseName,
  verifyBackupArchive,
} from './lib/backup.js';

type BackupCommand = 'create' | 'verify' | 'restore' | 'status' | 'prune';

const VALUE_OPTIONS: Record<BackupCommand, readonly string[]> = {
  create: [
    '--backup-root', '--key-backup-root', '--keyring-file', '--static-dir', '--staging-dir',
    '--quarantine-dir', '--quarantine-backup-root', '--retention-days', '--app-version',
    '--database', '--uri-file',
  ],
  verify: ['--backup', '--keyring-backup', '--quarantine-backup'],
  restore: [
    '--backup', '--keyring-backup', '--quarantine-backup', '--restored-quarantine',
    '--restored-keyring', '--target-static-dir', '--target-staging-dir',
    '--target-database', '--target-uri-file',
  ],
  status: ['--backup-root', '--max-age-minutes'],
  prune: ['--backup-root', '--expected-fingerprint'],
};

const FLAG_OPTIONS: Record<BackupCommand, readonly string[]> = {
  create: ['--writers-stopped'],
  verify: [],
  restore: ['--allow-same-database-name'],
  status: [],
  prune: ['--apply'],
};

interface ParsedArguments {
  command: BackupCommand;
  values: Map<string, string>;
  flags: Set<string>;
}

function parseArguments(argv: string[]): ParsedArguments {
  const command = argv[0] as BackupCommand | undefined;
  if (!command || !Object.hasOwn(VALUE_OPTIONS, command)) {
    throw new Error('Usage: backup.js create|verify|restore|status|prune [options]');
  }
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith('--')) throw new Error('Unexpected positional argument');
    const separator = argument.indexOf('=');
    const name = separator < 0 ? argument : argument.slice(0, separator);
    if (FLAG_OPTIONS[command].includes(name)) {
      if (separator >= 0) throw new Error(`${name} does not accept a value`);
      if (flags.has(name)) throw new Error(`Option supplied more than once: ${name}`);
      flags.add(name);
      continue;
    }
    if (!VALUE_OPTIONS[command].includes(name)) throw new Error(`Unknown option: ${name}`);
    if (values.has(name)) throw new Error(`Option supplied more than once: ${name}`);
    const value = separator >= 0 ? argument.slice(separator + 1) : argv[++index];
    if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`);
    values.set(name, value);
  }
  return { command, values, flags };
}

function requiredValue(args: ParsedArguments, name: string): string {
  const value = args.values.get(name);
  if (!value) throw new Error(`${name} is required`);
  return value;
}

async function readPrivateFile(rawPath: string, label: string): Promise<string> {
  if (!path.isAbsolute(rawPath)) throw new Error(`${label} path must be absolute`);
  assertPrivateSecretFile(label, rawPath);
  return (await readFile(rawPath, 'utf8')).trim();
}

async function readSourceUri(args: ParsedArguments): Promise<string> {
  const file = args.values.get('--uri-file');
  const direct = process.env.MONGODB_URI?.trim();
  if (file && direct) throw new Error('Use either --uri-file or MONGODB_URI, not both');
  const raw = file ? await readPrivateFile(file, 'Source MongoDB URI') : direct;
  if (!raw) throw new Error('MONGODB_URI or --uri-file is required');
  return validateMongoUri('MONGODB_URI', raw);
}

function databaseFromUri(uri: string): string | undefined {
  const pathname = new URL(uri).pathname.replace(/^\//, '');
  const name = pathname.split('/')[0];
  return name || undefined;
}

async function readTargetUri(args: ParsedArguments): Promise<string> {
  const file = args.values.get('--target-uri-file');
  const direct = process.env.BACKUP_TARGET_MONGODB_URI?.trim();
  if (file && direct) throw new Error('Use either --target-uri-file or BACKUP_TARGET_MONGODB_URI, not both');
  const raw = file ? await readPrivateFile(file, 'Backup target MongoDB URI') : direct;
  if (!raw) throw new Error('BACKUP_TARGET_MONGODB_URI or --target-uri-file is required for restore');
  return validateMongoUri('BACKUP_TARGET_MONGODB_URI', raw);
}

async function resolveAppVersion(explicit?: string) {
  let revision = explicit?.trim() || process.env.GURACH_APP_VERSION?.trim();
  if (!revision) {
    try {
      revision = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: process.cwd(),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      revision = 'unknown';
    }
  }
  if (!revision) revision = 'unknown';
  let serverPackage: string | undefined;
  try {
    const parsed = JSON.parse(await readFile(path.resolve(process.cwd(), 'package.json'), 'utf8')) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version) serverPackage = parsed.version;
  } catch {
    // Package metadata is optional outside the server directory.
  }
  return { revision, node: process.version, ...(serverPackage ? { serverPackage } : {}) };
}

async function runCreate(args: ParsedArguments): Promise<void> {
  if (!args.flags.has('--writers-stopped')) {
    throw new Error('create requires --writers-stopped to confirm API and workers are stopped');
  }
  const sourceUri = await readSourceUri(args);
  const database = args.values.get('--database') ?? databaseFromUri(sourceUri);
  if (!database) throw new Error('--database is required when the source URI has no database name');
  validateBackupDatabaseName(database);
  const backupRoot = requiredValue(args, '--backup-root');
  const keyBackupRoot = requiredValue(args, '--key-backup-root');
  const keyringFile = args.values.get('--keyring-file') ?? process.env.FIELD_ENCRYPTION_KEYRING_FILE?.trim();
  if (!keyringFile) throw new Error('--keyring-file or FIELD_ENCRYPTION_KEYRING_FILE is required');
  const staticDir = args.values.get('--static-dir') ?? process.env.STATIC_DIR?.trim() ?? 'static';
  const stagingDir = args.values.get('--staging-dir') ?? process.env.MEDIA_STAGING_DIR?.trim() ?? '.local/media-staging';
  const quarantineDir = args.values.get('--quarantine-dir');
  const quarantineBackupRoot = args.values.get('--quarantine-backup-root');
  const rawRetention = args.values.get('--retention-days') ?? '30';
  if (!/^\d+$/.test(rawRetention)) throw new Error('--retention-days must be a decimal integer');
  const retentionDays = Number(rawRetention);
  const appVersion = await resolveAppVersion(args.values.get('--app-version'));
  const result = await createBackup({
    sourceUri,
    database,
    staticDir: path.resolve(process.cwd(), staticDir),
    stagingDir: path.resolve(process.cwd(), stagingDir),
    backupRoot,
    keyringFile: path.resolve(process.cwd(), keyringFile),
    keyBackupRoot,
    ...(quarantineDir ? { quarantineDir: path.resolve(process.cwd(), quarantineDir) } : {}),
    ...(quarantineBackupRoot ? { quarantineBackupRoot } : {}),
    retentionDays,
    appVersion,
    writersStopped: true,
  });
  process.stdout.write(`${JSON.stringify({
    command: 'backup:create',
    backupId: result.backupId,
    backupDir: result.backupDir,
    keyBackupFile: result.keyBackupFile,
    ...(result.quarantineBackupDir ? { quarantineBackupDir: result.quarantineBackupDir } : {}),
    sourceDatabase: database,
    appVersion: result.manifest.source.appVersion,
    collections: result.manifest.collections.length,
    documents: result.manifest.documentCount,
    staticFiles: result.manifest.media.static.fileCount,
    stagingFiles: result.manifest.media.staging.fileCount,
    quarantineFiles: result.manifest.quarantine.present ? result.manifest.quarantine.fileCount : 0,
    migrationStates: result.manifest.migration.states.length,
    snapshotCompletedAt: result.manifest.consistency.snapshotCompletedAt,
    expiresAt: result.manifest.retention.expiresAt,
    durationMs: result.durationMs,
  }, null, 2)}\n`);
}

async function runVerify(args: ParsedArguments): Promise<void> {
  const backup = requiredValue(args, '--backup');
  const keyringBackup = requiredValue(args, '--keyring-backup');
  const result = await verifyBackupArchive(path.resolve(backup), {
    keyringBackupFile: path.resolve(keyringBackup),
    ...(args.values.get('--quarantine-backup')
      ? { quarantineBackupDir: path.resolve(args.values.get('--quarantine-backup')!) }
      : {}),
  });
  process.stdout.write(`${JSON.stringify({ command: 'backup:verify', verified: true, ...result }, null, 2)}\n`);
}

async function runRestore(args: ParsedArguments): Promise<void> {
  const backup = requiredValue(args, '--backup');
  const keyringBackup = requiredValue(args, '--keyring-backup');
  const restoredKeyring = requiredValue(args, '--restored-keyring');
  const targetStatic = requiredValue(args, '--target-static-dir');
  const targetStaging = requiredValue(args, '--target-staging-dir');
  const targetUri = await readTargetUri(args);
  const uriDatabase = databaseFromUri(targetUri);
  const explicitDatabase = args.values.get('--target-database');
  if (uriDatabase && explicitDatabase && uriDatabase !== explicitDatabase) {
    throw new Error('--target-database does not match the target URI database');
  }
  const targetDatabase = explicitDatabase ?? uriDatabase;
  if (!targetDatabase) throw new Error('--target-database or a database in the target URI is required');
  validateBackupDatabaseName(targetDatabase);
  const quarantineBackup = args.values.get('--quarantine-backup');
  const restoredQuarantine = args.values.get('--restored-quarantine');
  if (Boolean(quarantineBackup) !== Boolean(restoredQuarantine)) {
    throw new Error('--quarantine-backup and --restored-quarantine must be provided together');
  }
  const result = await restoreBackup({
    backupDir: path.resolve(backup),
    keyringBackupFile: path.resolve(keyringBackup),
    ...(quarantineBackup ? { quarantineBackupDir: path.resolve(quarantineBackup) } : {}),
    ...(restoredQuarantine ? { restoredQuarantineDir: path.resolve(restoredQuarantine) } : {}),
    targetUri,
    targetDatabase,
    targetStaticDir: path.resolve(targetStatic),
    targetStagingDir: path.resolve(targetStaging),
    restoredKeyringFile: path.resolve(restoredKeyring),
    allowSameDatabaseName: args.flags.has('--allow-same-database-name'),
  });
  process.stdout.write(`${JSON.stringify({ command: 'backup:restore', ...result }, null, 2)}\n`);
}

async function runStatus(args: ParsedArguments): Promise<void> {
  const backupRoot = requiredValue(args, '--backup-root');
  const rawMaxAge = args.values.get('--max-age-minutes') ?? '15';
  const maxAgeMinutes = Number(rawMaxAge);
  if (!/^\d+(?:\.\d+)?$/.test(rawMaxAge) || !Number.isFinite(maxAgeMinutes) || maxAgeMinutes < 0) {
    throw new Error('--max-age-minutes must be a non-negative number');
  }
  const result = await backupStatus(backupRoot, { maxAgeMinutes });
  process.stdout.write(`${JSON.stringify({ command: 'backup:status', ...result }, null, 2)}\n`);
  if (!result.ok) process.exitCode = 1;
}

async function runPrune(args: ParsedArguments): Promise<void> {
  const backupRoot = requiredValue(args, '--backup-root');
  if (args.flags.has('--apply')) {
    const fingerprint = requiredValue(args, '--expected-fingerprint');
    const result = await applyRetention(backupRoot, fingerprint);
    process.stdout.write(`${JSON.stringify({ command: 'backup:prune', mode: 'apply', ...result }, null, 2)}\n`);
  } else {
    if (args.values.has('--expected-fingerprint')) {
      throw new Error('--expected-fingerprint is valid only with --apply');
    }
    const plan = await planRetention(backupRoot);
    process.stdout.write(`${JSON.stringify({ command: 'backup:prune', mode: 'dry-run', plan }, null, 2)}\n`);
  }
}

async function main(): Promise<void> {
  const args = parseArguments(process.argv.slice(2));
  if (args.command === 'create') await runCreate(args);
  else if (args.command === 'verify') await runVerify(args);
  else if (args.command === 'restore') await runRestore(args);
  else if (args.command === 'status') await runStatus(args);
  else await runPrune(args);
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Backup command failed';
  process.stderr.write(`${redactSecrets(message)}\n`);
  process.exitCode = 1;
});
