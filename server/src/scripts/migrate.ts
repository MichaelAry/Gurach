import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MongoClient, MongoError } from 'mongodb';
import { redactSecrets } from '../common/env-validation.js';
import {
  migrationWorkspaceRoot,
  assertExistingTarget,
  assertSafeApplyTarget,
  assertStagingTarget,
  auditDatabase,
  createTargetFingerprint,
  databaseFromUri,
  databaseHasDomainData,
  getMongoUri,
  parseMigrationArguments,
  resolveReportPath,
} from './lib/migration-context.js';
import { MigrationRunner } from './lib/migration-runner.js';
import { migrationDefinitions } from './migrations/registry.js';

async function main(): Promise<void> {
  const options = parseMigrationArguments(process.argv.slice(2));
  if (options.report) resolveReportPath(options.report);
  const explicitMode = options.staging || options.existing;
  const mode = options.staging ? 'staging' : options.existing ? 'existing' : undefined;
  const uri = options.command === 'db:initialize'
    ? (process.env.MIGRATOR_MONGODB_URI || getMongoUri())
    : explicitMode ? process.env.MIGRATOR_MONGODB_URI : getMongoUri();
  if (!uri) {
    throw new Error(options.staging
      ? 'MIGRATOR_MONGODB_URI is required for staging'
      : options.existing ? 'MIGRATOR_MONGODB_URI is required for existing-database updates' : 'MONGODB_URI is required');
  }
  const databaseName = options.database ?? databaseFromUri(uri);
  const migration = options.migration
    ? migrationDefinitions.find((candidate) => candidate.id === options.migration)
    : undefined;
  if (options.migration && !migration) {
    const registered = migrationDefinitions.map(({ id }) => id);
    throw new Error(registered.length
      ? `Unknown migration ID. Registered IDs: ${registered.join(', ')}`
      : 'No domain migrations are registered yet; P4 will add the first migration.');
  }
  if (options.apply && !explicitMode && options.command !== 'db:initialize') assertSafeApplyTarget(databaseName);

  const client = new MongoClient(uri, {
    appName: 'gurach-migrations',
    serverSelectionTimeoutMS: 10_000,
  });
  try {
    await client.connect();
    const db = client.db(databaseName);
    const hello = await client.db('admin').command({ hello: 1 });
    const targetFingerprint = createTargetFingerprint(databaseName, hello);
    if (options.staging) await assertStagingTarget(db, options, uri, targetFingerprint);
    else if (options.existing) await assertExistingTarget(db, options, uri, targetFingerprint);
    if (options.command === 'db:initialize') {
      const runner = new MigrationRunner(db);
      const hasData = await databaseHasDomainData(db);
      const applied: string[] = [];
      const verified: string[] = [];
      for (const candidate of migrationDefinitions) {
        const state = await db.collection('_gurach_migration_state').findOne({ _id: candidate.id as never });
        const complete = state?.status === 'completed' && state.migrationVersion === candidate.version &&
          state.targetFingerprint === targetFingerprint;
        if (complete) {
          const verification = await runner.verify(candidate, {
            targetFingerprint, batchSize: options.batchSize,
          });
          if (verification.issueCount !== 0) throw new Error(`Schema verification failed for ${candidate.id}`);
          verified.push(candidate.id);
          continue;
        }
        if (hasData) throw new Error('Database initialization requires an empty database; use existing-database update workflow for populated collections');
        await runner.apply(candidate, { targetFingerprint, batchSize: options.batchSize });
        const verification = await runner.verify(candidate, {
          targetFingerprint, batchSize: options.batchSize,
        });
        if (verification.issueCount !== 0) throw new Error(`Schema verification failed for ${candidate.id}`);
        applied.push(candidate.id);
      }
      process.stdout.write(`${JSON.stringify({
        command: options.command, database: databaseName, targetFingerprint,
        initialized: true, idempotent: applied.length === 0, applied, verified,
      }, null, 2)}\n`);
      return;
    }
    let preflight: Record<string, unknown> | undefined;
    if (explicitMode && migration &&
        (options.command === 'db:migrate:preflight' || (options.command === 'db:migrate:apply' && options.apply))) {
      for (const predecessor of migrationDefinitions.slice(0, migrationDefinitions.indexOf(migration))) {
        const state = await db.collection('_gurach_migration_state').findOne({ _id: predecessor.id as never });
        if (state?.status !== 'completed' || state.migrationVersion !== predecessor.version || state.targetFingerprint !== targetFingerprint) {
          throw new Error(`Predecessor incomplete: ${predecessor.id}`);
        }
        if ((await predecessor.verify(db, options.batchSize)).issueCount) {
          throw new Error(`Predecessor verification failed: ${predecessor.id}`);
        }
      }
      // Scan the complete remaining plan before journaling or changing any records.
      preflight = { ...(await new MigrationRunner(db).plan(migration, options)) };
    }
    if (explicitMode && options.apply && options.report) {
      await writePrivateReport(options.report, {
        command: options.command, database: databaseName, targetFingerprint,
        migrator: process.env.GURACH_MIGRATOR_USER, mode, status: 'started',
        ...(options.existing ? { backupId: process.env.GURACH_EXISTING_BACKUP_ID } : {}),
        startedAt: new Date().toISOString(), preflight,
      });
    }
    if (options.command === 'db:migrate:rollback' && options.apply && options.expectedFingerprint !== targetFingerprint) {
      throw new Error('Mongo target fingerprint changed since the reviewed rollback dry-run');
    }
    let result: Record<string, unknown>;
    if (options.command === 'db:audit') {
      result = {
        command: options.command,
        database: databaseName,
        targetFingerprint,
        ...(await auditDatabase(db)),
      };
    } else if (!migration) {
      throw new Error('A registered migration is required');
    } else {
      const runner = new MigrationRunner(db);
      if (options.command === 'db:migrate:plan' || options.command === 'db:migrate:preflight') {
        result = {
          command: options.command,
          database: databaseName,
          targetFingerprint,
          description: migration.description,
          ...(preflight ?? await runner.plan(migration, options)),
        };
      } else if (options.command === 'db:migrate:apply') {
        result = {
          command: options.command,
          database: databaseName,
          targetFingerprint,
          dryRun: options.dryRun,
          ...(await runner.apply(migration, {
            targetFingerprint,
            batchSize: options.batchSize,
            ...(options.checkpoint ? { checkpoint: options.checkpoint } : {}),
            dryRun: options.dryRun,
          })),
        };
      } else if (options.command === 'db:migrate:rollback') {
        const rollbackOptions = { targetFingerprint, batchSize: options.batchSize, dryRun: true };
        const preview = await runner.rollback(migration, rollbackOptions);
        if (options.apply && options.report) {
          const initial = { command: options.command, database: databaseName, targetFingerprint, mode: 'apply-in-progress', ...preview };
          await writePrivateReport(options.report, initial, explicitMode);
          const applied = await runner.rollback(migration, { ...rollbackOptions, dryRun: false });
          result = { command: options.command, database: databaseName, targetFingerprint, mode: 'apply', ...applied };
        } else {
          result = { command: options.command, database: databaseName, targetFingerprint, mode: 'dry-run', ...preview };
        }
      } else {
        if (explicitMode) {
          const state = await db.collection('_gurach_migration_state').findOne({ _id: migration.id as never });
          if (state?.status !== 'completed' || state.migrationVersion !== migration.version || state.targetFingerprint !== targetFingerprint) {
            throw new Error(`${options.staging ? 'Staging' : 'Existing-database'} verification requires a completed migration of the expected version and fingerprint`);
          }
        }
        result = {
          command: options.command,
          database: databaseName,
          targetFingerprint,
          ...(await runner.verify(migration, {
            targetFingerprint,
            batchSize: options.batchSize,
            ...(options.checkpoint ? { checkpoint: options.checkpoint } : {}),
          })),
        };
      }
    }
    if (explicitMode) result = {
      ...result, recordedAt: new Date().toISOString(), mode,
      migrator: process.env.GURACH_MIGRATOR_USER,
      ...(options.existing && options.apply ? { backupId: process.env.GURACH_EXISTING_BACKUP_ID } : {}),
      ...(options.apply ? { status: 'completed', preflight } : {}),
    };
    if (options.report) {
      await writePrivateReport(options.report, result,
        options.apply && (explicitMode || options.command === 'db:migrate:rollback'));
    }
    const stdoutResult = { ...result };
    if (migration?.privateAudit && preflight && 'preflight' in stdoutResult) {
      stdoutResult.preflight = { ...preflight, audit: undefined };
    }
    if (migration?.privateAudit && typeof result.audit === 'object' && result.audit !== null) {
      const audit = result.audit as Record<string, unknown>;
      stdoutResult.audit = Object.fromEntries(
        ['commentCount', 'reverseReferenceCount', 'counts', 'reverseCounts', 'commentChecksum', 'reverseChecksum']
          .filter((key) => key in audit)
          .map((key) => [key, audit[key]]),
      );
    }
    process.stdout.write(`${JSON.stringify(stdoutResult, null, 2)}\n`);
    if (typeof result.issueCount === 'number' && result.issueCount !== 0) process.exitCode = 1;
  } finally {
    await client.close();
  }
}

async function writePrivateReport(rawPath: string, result: Record<string, unknown>, replace = false): Promise<void> {
  const destination = resolveReportPath(rawPath);
  const workspaceRoot = migrationWorkspaceRoot();
  const localRoot = path.join(workspaceRoot, '.local');
  const privateRoot = path.join(localRoot, 'migration-private');
  if (path.dirname(destination) !== privateRoot) {
    throw new Error('Report files must be placed directly inside .local/migration-private');
  }
  try {
    const localStats = await lstat(localRoot);
    if (!localStats.isDirectory() || localStats.isSymbolicLink()) {
      throw new Error('.local must be a real directory');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    await mkdir(localRoot, { recursive: false, mode: 0o700 });
  }
  try {
    const rootStats = await lstat(privateRoot);
    if (!rootStats.isDirectory() || rootStats.isSymbolicLink() || (rootStats.mode & 0o077) !== 0) {
      throw new Error('.local/migration-private must be a real directory with owner-only permissions');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    await mkdir(privateRoot, { recursive: false, mode: 0o700 });
  }
  const privateRealPath = await realpath(privateRoot);
  const parentRealPath = await realpath(path.dirname(destination));
  if (parentRealPath !== privateRealPath) {
    throw new Error('Report files must be placed directly inside .local/migration-private');
  }
  const body = `${JSON.stringify(result, null, 2)}\n`;
  if (!replace) {
    await writeFile(destination, body, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  } else {
    const existing = await lstat(destination);
    if (!existing.isFile() || existing.isSymbolicLink() || (existing.mode & 0o077) !== 0) throw new Error('Existing rollback report is not a private regular file');
    const handle = await open(destination, constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW);
    try { await handle.writeFile(body); await handle.sync(); } finally { await handle.close(); }
  }
}

void main().catch((error: unknown) => {
  const mongo = error instanceof MongoError ? error as MongoError & { codeName?: unknown } : undefined;
  const mongoCode = typeof mongo?.codeName === 'string' && /^[A-Za-z0-9_]+$/.test(mongo.codeName)
    ? ` (${mongo.codeName})` : '';
  const message = mongo
    ? `MongoDB operation failed${mongoCode}; no document values were printed.`
    : error instanceof Error ? error.message : 'Migration command failed';
  process.stderr.write(`${redactSecrets(message)}\n`);
  process.exitCode = 1;
});
