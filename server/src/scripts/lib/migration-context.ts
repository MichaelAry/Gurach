import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import type { Db } from 'mongodb';
import { env } from '../../common/env.js';
import { createTargetFingerprint } from './target-fingerprint.js';
import { parseMongoUri } from '../../common/env-validation.js';

export { createTargetFingerprint };

export type MigrationCommand =
  | 'db:audit'
  | 'db:migrate:preflight'
  | 'db:migrate:plan'
  | 'db:migrate:apply'
  | 'db:migrate:verify'
  | 'db:migrate:rollback'
  | 'db:initialize';

export interface MigrationCliOptions {
  command: MigrationCommand;
  migration?: string;
  database?: string;
  batchSize: number;
  checkpoint?: string;
  report?: string;
  expectedFingerprint?: string;
  dryRun: boolean;
  apply: boolean;
  staging: boolean;
  existing: boolean;
}

const DATABASE_NAME = /^[a-zA-Z0-9_-]{1,63}$/;
const MIGRATION_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const CHECKPOINT = /^[a-zA-Z0-9._:-]{1,256}$/;
const SYSTEM_DATABASES = new Set(['admin', 'config', 'local']);

export function parseMigrationArguments(argv: string[]): MigrationCliOptions {
  const command = argv[0] as MigrationCommand | undefined;
  const commands: MigrationCommand[] = [
    'db:audit', 'db:migrate:preflight', 'db:migrate:plan', 'db:migrate:apply',
    'db:migrate:verify', 'db:migrate:rollback', 'db:initialize',
  ];
  if (!command || !commands.includes(command)) {
    throw new Error('Usage: db:audit|db:migrate:preflight|db:migrate:plan|db:migrate:apply|db:migrate:verify|db:migrate:rollback|db:initialize [options]');
  }
  const values = new Map<string, string>();
  const flags = new Set<string>();
  const flagNames = new Set(['--dry-run', '--apply', '--staging', '--existing']);
  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith('--')) throw new Error('Unexpected positional argument');
    const separator = argument.indexOf('=');
    const name = separator < 0 ? argument : argument.slice(0, separator);
    if (!['--migration', '--database', '--batch-size', '--checkpoint', '--report', '--expected-fingerprint', ...flagNames].includes(name)) {
      throw new Error(`Unknown option: ${name}`);
    }
    if (values.has(name) || flags.has(name)) throw new Error(`Option supplied more than once: ${name}`);
    if (flagNames.has(name)) {
      if (separator >= 0) throw new Error(`${name} does not accept a value`);
      flags.add(name);
      continue;
    }
    const value = separator >= 0 ? argument.slice(separator + 1) : argv[++index];
    if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`);
    values.set(name, value);
  }

  const staging = flags.has('--staging');
  const existing = flags.has('--existing');
  if (staging && existing) throw new Error('--staging and --existing cannot be combined');
  const migration = values.get('--migration');
  const database = values.get('--database');
  const rawBatchSize = values.get('--batch-size');
  const batchSize = rawBatchSize === undefined ? 100 : Number(rawBatchSize);
  if (rawBatchSize !== undefined && (!/^\d+$/.test(rawBatchSize) || !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 1000)) {
    throw new Error('--batch-size must be a decimal integer from 1 to 1000');
  }
  if (migration && !MIGRATION_ID.test(migration)) throw new Error('--migration has an invalid ID');
  if (database) validateDatabaseName(database);

  const migrationCommands: MigrationCommand[] = [
    'db:migrate:preflight', 'db:migrate:plan', 'db:migrate:apply',
    'db:migrate:verify', 'db:migrate:rollback',
  ];
  if (migrationCommands.includes(command)) {
    if (!migration) throw new Error('--migration is required for migration commands');
    if (!database) throw new Error('--database is required for migration commands');
  } else if (command === 'db:audit' && migration) {
    throw new Error('--migration is not valid with db:audit');
  } else if (command === 'db:initialize') {
    if (migration) throw new Error('--migration is not valid with db:initialize');
    if (!database) throw new Error('db:initialize requires an explicit --database');
  }

  const checkpoint = values.get('--checkpoint');
  if (checkpoint && !CHECKPOINT.test(checkpoint)) throw new Error('--checkpoint has an invalid format');
  const apply = flags.has('--apply');
  const dryRun = flags.has('--dry-run') || (command === 'db:migrate:rollback' && !apply);
  if (command === 'db:migrate:apply' && !dryRun && !apply) {
    throw new Error('db:migrate:apply requires --apply; use --dry-run to preview without writes');
  }
  if (command === 'db:initialize' && (!apply || flags.has('--dry-run'))) {
    throw new Error('db:initialize requires --apply and cannot use --dry-run');
  }
  if (command === 'db:migrate:apply' && dryRun && apply) {
    throw new Error('--apply and --dry-run cannot be combined');
  }
  if (command === 'db:migrate:rollback' && (dryRun && apply)) throw new Error('--apply and --dry-run cannot be combined');
  if (apply && !['db:migrate:apply', 'db:migrate:rollback', 'db:initialize'].includes(command)) {
    throw new Error('--apply is valid only with migration apply, rollback or initialization');
  }
  if (flags.has('--dry-run') && !['db:migrate:apply', 'db:migrate:rollback'].includes(command)) {
    throw new Error('--dry-run is valid only with migration apply or rollback');
  }
  if (command === 'db:initialize' && (staging || existing || values.has('--expected-fingerprint') || values.has('--checkpoint') || values.has('--report'))) {
    throw new Error('db:initialize does not accept staging/existing, checkpoint, report or fingerprint options');
  }
  const expectedFingerprint = values.get('--expected-fingerprint');
  if (expectedFingerprint && (!/^[a-f0-9]{64}$/.test(expectedFingerprint) ||
      (!staging && !existing && (command !== 'db:migrate:rollback' || !apply)))) {
    throw new Error('--expected-fingerprint requires db:migrate:rollback --apply and a lowercase SHA-256 fingerprint');
  }
  if (command === 'db:migrate:rollback') {
    if (!values.get('--report')) throw new Error('db:migrate:rollback requires --report inside .local/migration-private');
    if (apply && !expectedFingerprint) throw new Error('db:migrate:rollback --apply requires --expected-fingerprint from the reviewed dry-run');
  }
  if (migration === '002-comment-parents' && ['db:migrate:preflight', 'db:migrate:plan', 'db:migrate:apply'].includes(command) && !values.has('--report')) {
    throw new Error('Comment-parent plan/apply requires a private --report path');
  }
  if (command === 'db:migrate:apply' && expectedFingerprint && !staging && !existing) {
    throw new Error('--expected-fingerprint is only valid with db:migrate:rollback --apply');
  }
  if (staging && (!database || !values.get('--report'))) {
    throw new Error('Staging commands require an explicit --database and private --report');
  }
  if (existing && (!database || !values.get('--report'))) {
    throw new Error('Existing-database commands require an explicit --database and private --report');
  }
  if (existing && ['db:migrate:apply', 'db:migrate:rollback'].includes(command) && apply && !expectedFingerprint) {
    throw new Error('Existing-database writes require a reviewed --expected-fingerprint');
  }

  return {
    command,
    staging,
    existing,
    ...(migration ? { migration } : {}),
    ...(database ? { database } : {}),
    batchSize,
    ...(checkpoint ? { checkpoint } : {}),
    ...(values.get('--report') ? { report: values.get('--report') } : {}),
    ...(expectedFingerprint ? { expectedFingerprint } : {}),
    dryRun,
    apply,
  };
}

export function validateDatabaseName(databaseName: string): void {
  if (!DATABASE_NAME.test(databaseName) || SYSTEM_DATABASES.has(databaseName)) {
    throw new Error('Target database name is invalid or reserved');
  }
}

export function databaseFromUri(uri: string): string {
  const name = parseMongoUri(uri).database || 'test';
  validateDatabaseName(name);
  return name;
}

export function assertSafeApplyTarget(databaseName: string): void {
  validateDatabaseName(databaseName);
  if (!/^gurach_test_[a-zA-Z0-9_-]+$/.test(databaseName)) {
    throw new Error('Apply is restricted to an isolated gurach_test_* database in this migration-framework phase');
  }
}

export async function auditDatabase(db: Db): Promise<{
  collections: { name: string; estimatedDocuments: number }[];
  collectionCount: number;
  estimatedDocumentCount: number;
  checksum: string;
}> {
  const names = (await db.listCollections({}, { nameOnly: true }).toArray())
    .map(({ name }) => name)
    .filter((name) => !name.startsWith('system.'))
    .sort();
  const collections: { name: string; estimatedDocuments: number }[] = [];
  for (const name of names) {
    const estimatedDocuments = await db.collection(name).estimatedDocumentCount();
    collections.push({ name, estimatedDocuments });
  }
  const estimatedDocumentCount = collections.reduce((sum, collection) => sum + collection.estimatedDocuments, 0);
  const checksum = createHash('sha256').update(JSON.stringify(collections)).digest('hex');
  return { collections, collectionCount: collections.length, estimatedDocumentCount, checksum };
}

export function resolveReportPath(rawPath: string): string {
  const workspaceRoot = migrationWorkspaceRoot();
  const privateRoot = path.join(workspaceRoot, '.local', 'migration-private');
  const destination = path.resolve(workspaceRoot, rawPath);
  if (destination === privateRoot || !destination.startsWith(`${privateRoot}${path.sep}`)) {
    throw new Error('--report must be placed inside .local/migration-private/');
  }
  return destination;
}

export function getMongoUri(): string {
  return env.mongodbUri;
}

/** Staging is an explicit CLI capability, never a relaxation of the test runner. */
export async function assertStagingTarget(db: Db, options: MigrationCliOptions, uri: string, fingerprint: string): Promise<void> {
  if (!/^gurach_staging_[a-zA-Z0-9_-]+$/.test(db.databaseName) ||
      process.env.GURACH_STAGING_DATABASE !== db.databaseName || databaseFromUri(uri) !== db.databaseName) {
    throw new Error('Staging requires matching gurach_staging_* URI, --database and GURACH_STAGING_DATABASE');
  }
  const expectedUser = process.env.GURACH_MIGRATOR_USER;
  const runtimeUri = parseMongoUri(getMongoUri());
  const migratorUri = parseMongoUri(uri);
  const status = await db.command({ connectionStatus: 1 });
  const users = status.authInfo?.authenticatedUsers as { user: string; db: string }[] | undefined;
  if (!runtimeUri.username || !expectedUser || expectedUser === runtimeUri.username ||
      migratorUri.username !== expectedUser || users?.length !== 1 || users[0].user !== expectedUser ||
      users[0].db !== db.databaseName) throw new Error('Staging requires a separate authenticated database-scoped migrator account');
  const roles = status.authInfo?.authenticatedUserRoles as { role: string; db: string }[] | undefined;
  if (!roles?.length || roles.some(role => role.db !== db.databaseName || !['readWrite', 'dbAdmin'].includes(role.role)) ||
      !['readWrite', 'dbAdmin'].every(role => roles.some(value => value.role === role))) {
    throw new Error('Migrator must have only readWrite and dbAdmin roles on the staging database');
  }
  const hello = await db.admin().command({ hello: 1 });
  if (!hello.isWritablePrimary || !hello.setName) throw new Error('Staging requires a writable replica set primary');
  if (options.apply && (options.expectedFingerprint !== fingerprint || !options.report ||
      process.env.GURACH_STAGING_WRITERS_STOPPED !== fingerprint)) {
    throw new Error('Staging writes require reviewed fingerprint, private report and GURACH_STAGING_WRITERS_STOPPED confirmation');
  }
}

export async function databaseHasDomainData(db: Db): Promise<boolean> {
  const internal = new Set(['_gurach_migration_state', '_gurach_migration_journal']);
  const collections = await db.listCollections({}, { nameOnly: true }).toArray();
  for (const { name } of collections) {
    if (name.startsWith('system.') || internal.has(name)) continue;
    if (await db.collection(name).findOne({}, { projection: { _id: 1 } })) return true;
  }
  return false;
}

/** Explicit confirmation path for updating an existing installed or production database. */
export async function assertExistingTarget(db: Db, options: MigrationCliOptions, uri: string, fingerprint: string): Promise<void> {
  if (db.databaseName === 'admin' || db.databaseName === 'local' || db.databaseName === 'config' ||
      /^gurach_(?:test|staging)_/.test(db.databaseName)) {
    throw new Error('Existing-database mode requires a non-test, non-staging target database');
  }
  if (process.env.GURACH_EXISTING_DATABASE !== db.databaseName || databaseFromUri(uri) !== db.databaseName) {
    throw new Error('Existing-database mode requires matching --database, URI database and GURACH_EXISTING_DATABASE');
  }
  const expectedUser = process.env.GURACH_MIGRATOR_USER;
  const runtimeUri = parseMongoUri(getMongoUri());
  const migratorUri = parseMongoUri(uri);
  const status = await db.command({ connectionStatus: 1 });
  const users = status.authInfo?.authenticatedUsers as { user: string; db: string }[] | undefined;
  if (!runtimeUri.username || !expectedUser || expectedUser === runtimeUri.username ||
      migratorUri.username !== expectedUser || users?.length !== 1 || users[0].user !== expectedUser ||
      users[0].db !== db.databaseName) {
    throw new Error('Existing-database mode requires a separate authenticated database-scoped migrator account');
  }
  const roles = status.authInfo?.authenticatedUserRoles as { role: string; db: string }[] | undefined;
  if (!roles?.length || roles.some(role => role.db !== db.databaseName || !['readWrite', 'dbAdmin'].includes(role.role)) ||
      !['readWrite', 'dbAdmin'].every(role => roles.some(value => value.role === role))) {
    throw new Error('Migrator must have only readWrite and dbAdmin roles on the existing database');
  }
  const hello = await db.admin().command({ hello: 1 });
  if (!hello.isWritablePrimary || !hello.setName) throw new Error('Existing-database updates require a writable replica set primary');
  if (!(await databaseHasDomainData(db))) {
    throw new Error('Existing-database mode requires populated collections; use db:initialize for an empty database');
  }
  const backupId = process.env.GURACH_EXISTING_BACKUP_ID ?? '';
  if (options.apply && (options.expectedFingerprint !== fingerprint || !options.report ||
      process.env.GURACH_EXISTING_WRITERS_STOPPED !== fingerprint ||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(backupId))) {
    throw new Error('Existing-database writes require reviewed fingerprint, private report, GURACH_EXISTING_WRITERS_STOPPED and GURACH_EXISTING_BACKUP_ID');
  }
}

// Resolve equally from src/ and compiled .tools/src/; never depend on cwd.
export function migrationWorkspaceRoot(): string {
  let directory = path.dirname(fileURLToPath(import.meta.url));
  while (!existsSync(path.join(directory, 'nest-cli.json'))) {
    const parent = path.dirname(directory);
    if (parent === directory) throw new Error('Cannot locate migration workspace');
    directory = parent;
  }
  return path.dirname(directory);
}
