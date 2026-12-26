import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MongoClient } from 'mongodb';
import { redactSecrets } from '../common/env-validation.js';
import {
  appendDeletionLedger,
  applyAccountDeletion,
  assertIsolatedPrivacyDatabase,
  collectAccountExport,
  createDeletionLedgerEntry,
  ensureOwnerOnlyDirectory,
  normalizePrivacyUsername,
  planAccountDeletion,
  planLedgerReapplication,
  readDeletionLedger,
  reapplyLedgerDeletions,
  rewritePrivateJsonFile,
  writePrivateJsonFile,
} from './lib/privacy-operations.js';
import {
  createTargetFingerprint,
  getMongoUri,
  migrationWorkspaceRoot,
  resolveReportPath,
  validateDatabaseName,
} from './lib/migration-context.js';

export type PrivacyCommand = 'privacy:export' | 'privacy:delete' | 'privacy:reapply';

export interface PrivacyCliOptions {
  command: PrivacyCommand;
  database: string;
  report: string;
  username?: string;
  ledger?: string;
  apply: boolean;
  expectedFingerprint?: string;
}

export function parsePrivacyArguments(argv: string[]): PrivacyCliOptions {
  const command = argv[0] as PrivacyCommand | undefined;
  if (!command || !['privacy:export', 'privacy:delete', 'privacy:reapply'].includes(command)) {
    throw new Error('Usage: privacy:export|privacy:delete|privacy:reapply [options]');
  }
  const values = new Map<string, string>();
  let apply = false;
  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith('--')) throw new Error('Unexpected positional argument');
    if (argument === '--apply') {
      if (apply) throw new Error('--apply supplied more than once');
      apply = true;
      continue;
    }
    const separator = argument.indexOf('=');
    const name = separator < 0 ? argument : argument.slice(0, separator);
    if (!['--database', '--username', '--report', '--ledger', '--expected-fingerprint'].includes(name)) {
      throw new Error(`Unknown option: ${name}`);
    }
    if (values.has(name)) throw new Error(`Option supplied more than once: ${name}`);
    const value = separator >= 0 ? argument.slice(separator + 1) : argv[++index];
    if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`);
    values.set(name, value);
  }
  const database = values.get('--database');
  const report = values.get('--report');
  const ledger = values.get('--ledger');
  const username = values.get('--username');
  const expectedFingerprint = values.get('--expected-fingerprint');
  if (!database || !report) throw new Error('--database and --report are required');
  validateDatabaseName(database);
  assertIsolatedPrivacyDatabase(database);
  resolveReportPath(report);
  if (ledger !== undefined) resolveReportPath(ledger);
  if (expectedFingerprint !== undefined && !/^[a-f0-9]{64}$/.test(expectedFingerprint)) {
    throw new Error('--expected-fingerprint must be a lowercase SHA-256 fingerprint');
  }
  if (command === 'privacy:export') {
    if (!username) throw new Error('privacy:export requires --username');
    if (apply) throw new Error('--apply is not valid with privacy:export');
    if (ledger) throw new Error('--ledger is not valid with privacy:export');
    if (expectedFingerprint) throw new Error('--expected-fingerprint is not valid with privacy:export');
  } else {
    if (!username && command === 'privacy:delete') throw new Error('privacy:delete requires --username');
    if (username && command === 'privacy:reapply') throw new Error('--username is not valid with privacy:reapply');
    if (!ledger) throw new Error(`${command} requires --ledger inside .local/migration-private`);
    if (apply && !expectedFingerprint) throw new Error('--apply requires --expected-fingerprint from the reviewed dry-run');
    if (!apply && expectedFingerprint) throw new Error('--expected-fingerprint is valid only with --apply');
  }
  return {
    command,
    database,
    report,
    apply,
    ...(username ? { username: normalizePrivacyUsername(username) } : {}),
    ...(ledger ? { ledger } : {}),
    ...(expectedFingerprint ? { expectedFingerprint } : {}),
  };
}

function privacyDirectories(): { root: string; reportPath: (raw: string) => string } {
  const root = migrationWorkspaceRoot();
  return {
    root,
    reportPath: (raw: string) => resolveReportPath(raw),
  };
}

async function connect() {
  const uri = getMongoUri();
  const client = new MongoClient(uri, { appName: 'gurach-privacy-operations', serverSelectionTimeoutMS: 10_000 });
  await client.connect();
  return client;
}

async function main(): Promise<void> {
  const options = parsePrivacyArguments(process.argv.slice(2));
  const directories = privacyDirectories();
  await ensureOwnerOnlyDirectory(path.join(directories.root, '.local'));
  await ensureOwnerOnlyDirectory(path.join(directories.root, '.local', 'migration-private'));
  const reportPath = directories.reportPath(options.report);
  const ledgerPath = options.ledger ? directories.reportPath(options.ledger) : undefined;

  const client = await connect();
  try {
    const db = client.db(options.database);
    const hello = await client.db('admin').command({ hello: 1 });
    const targetFingerprint = createTargetFingerprint(options.database, hello);
    if (options.apply && options.expectedFingerprint !== targetFingerprint) {
      throw new Error('Mongo target fingerprint changed since the reviewed dry-run');
    }

    if (options.command === 'privacy:export') {
      const exported = await collectAccountExport(db, options.username!);
      if (!exported) throw new Error('Account not found');
      const report = {
        command: options.command,
        database: options.database,
        targetFingerprint,
        generatedAt: new Date().toISOString(),
        export: exported,
      };
      await writePrivateJsonFile(reportPath, report);
      process.stdout.write(`${JSON.stringify({
        command: options.command,
        database: options.database,
        targetFingerprint,
        status: 'completed',
        counts: {
          playlists: exported.playlists.length,
          favorites: exported.favorites.length,
          listens: exported.listens.length,
          queueEntries: exported.queue?.entries.length ?? 0,
          musicFindings: exported.musicFindings.length,
          artworkWearResets: exported.artworkWearResets.length,
          uploads: exported.uploads.length,
          originalMedia: exported.originalMedia.length,
          comments: exported.comments.length,
          reports: exported.reports.length,
          relationships: exported.relationships.length,
          notifications: exported.notifications.length,
        },
      }, null, 2)}\n`);
      return;
    }

    if (!ledgerPath) throw new Error('Ledger path is required');
    if (options.command === 'privacy:delete') {
      const plan = await planAccountDeletion(db, { username: options.username! });
      if (!options.apply) {
        const ledger = await readDeletionLedger(ledgerPath);
        const report = {
          command: options.command,
          database: options.database,
          targetFingerprint,
          mode: 'dry-run',
          generatedAt: new Date().toISOString(),
          plan,
          alreadyInLedger: ledger.deletions.some((entry) =>
            entry.userId === plan.targetUserId || entry.usernameHash === plan.usernameHash),
        };
        await writePrivateJsonFile(reportPath, report);
        process.stdout.write(`${JSON.stringify({
          command: options.command,
          database: options.database,
          targetFingerprint,
          mode: 'dry-run',
          counts: plan.counts,
          ownedTracks: plan.ownedTrackIds.length,
        }, null, 2)}\n`);
        return;
      }
      await writePrivateJsonFile(reportPath, {
        command: options.command,
        database: options.database,
        targetFingerprint,
        mode: 'apply',
        status: 'started',
        startedAt: new Date().toISOString(),
        plan,
      });
      const entry = createDeletionLedgerEntry({
        userId: plan.targetUserId,
        username: options.username!,
        databaseName: options.database,
      });
      const ledger = await appendDeletionLedger(ledgerPath, entry);
      const execution = await applyAccountDeletion(db, { userId: plan.targetUserId });
      const recorded = ledger.deletions.find((item) => item.userId === execution.targetUserId) ?? entry;
      const report = {
        command: options.command,
        database: options.database,
        targetFingerprint,
        mode: 'apply',
        status: 'completed',
        completedAt: new Date().toISOString(),
        plan,
        execution,
        ledgerEntry: recorded,
      };
      await rewritePrivateJsonFile(reportPath, report);
      process.stdout.write(`${JSON.stringify({
        command: options.command,
        database: options.database,
        targetFingerprint,
        mode: 'apply',
        status: 'completed',
        counts: execution.counts,
        scheduledTrackDeletions: execution.scheduledTrackDeletions,
        insertedCacheEvents: execution.insertedCacheEvents,
        ledgerEntries: ledger.deletions.length,
      }, null, 2)}\n`);
      return;
    }

    if (options.command === 'privacy:reapply') {
      const ledger = await readDeletionLedger(ledgerPath);
      if (!ledger.deletions.length) throw new Error('Deletion ledger is empty');
      const plans = await planLedgerReapplication(db, ledger);
      if (!options.apply) {
        const report = {
          command: options.command,
          database: options.database,
          targetFingerprint,
          mode: 'dry-run',
          generatedAt: new Date().toISOString(),
          ledgerEntries: ledger.deletions.length,
          plans,
        };
        await writePrivateJsonFile(reportPath, report);
        process.stdout.write(`${JSON.stringify({
          command: options.command,
          database: options.database,
          targetFingerprint,
          mode: 'dry-run',
          ledgerEntries: ledger.deletions.length,
          targets: plans.map((plan) => ({ counts: plan.counts, ownedTracks: plan.ownedTrackIds.length })),
        }, null, 2)}\n`);
        return;
      }
      await writePrivateJsonFile(reportPath, {
        command: options.command,
        database: options.database,
        targetFingerprint,
        mode: 'apply',
        status: 'started',
        startedAt: new Date().toISOString(),
        ledgerEntries: ledger.deletions.length,
        plans,
      });
      const executions = await reapplyLedgerDeletions(db, ledger);
      const report = {
        command: options.command,
        database: options.database,
        targetFingerprint,
        mode: 'apply',
        status: 'completed',
        completedAt: new Date().toISOString(),
        ledgerEntries: ledger.deletions.length,
        executions,
      };
      await rewritePrivateJsonFile(reportPath, report);
      process.stdout.write(`${JSON.stringify({
        command: options.command,
        database: options.database,
        targetFingerprint,
        mode: 'apply',
        status: 'completed',
        ledgerEntries: ledger.deletions.length,
        targets: executions.map((execution) => ({
          counts: execution.counts,
          scheduledTrackDeletions: execution.scheduledTrackDeletions,
          insertedCacheEvents: execution.insertedCacheEvents,
        })),
      }, null, 2)}\n`);
      return;
    }
  } finally {
    await client.close();
  }
}

const invokedPath = process.argv[1];
if (invokedPath && import.meta.url === pathToFileURL(path.resolve(invokedPath)).href) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${redactSecrets(message)}\n`);
    process.exitCode = 1;
  });
}
