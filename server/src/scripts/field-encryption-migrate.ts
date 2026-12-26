import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { MongoClient, type Db } from 'mongodb';
import { redactSecrets } from '../common/env-validation.js';
import type { FieldEncryption } from '../common/field-encryption.js';
import { fieldEncryption } from '../common/field-encryption-config.js';
import {
  assertSafeApplyTarget,
  createTargetFingerprint,
  getMongoUri,
  resolveReportPath,
  validateDatabaseName,
} from './lib/migration-context.js';

interface FieldTarget {
  collection: string;
  field: string;
  purpose: string;
  context: (row: Record<string, unknown>) => string;
}

const TARGETS: readonly FieldTarget[] = [
  {
    collection: 'users',
    field: 'recoveryEmail',
    purpose: 'users.recoveryEmail',
    context: (row) => `user:${String(row._id)}`,
  },
  {
    collection: 'recoverytokens',
    field: 'email',
    purpose: 'recoverytokens.email',
    context: (row) => `user:${String(row.userId)}:${String(row.purpose)}`,
  },
  {
    collection: 'musicfindingentries',
    field: 'note',
    purpose: 'musicfindings.note',
    context: (row) => `musicfinding:${String(row._id)}`,
  },
  {
    collection: 'users',
    field: 'mfaSecret',
    purpose: 'users.mfaSecret',
    context: (row) => `user:${String(row._id)}`,
  },
  {
    collection: 'users',
    field: 'mfaPendingSecret',
    purpose: 'users.mfaPendingSecret',
    context: (row) => `user:${String(row._id)}`,
  },
];

export interface FieldMigrationCounts {
  checked: number;
  current: number;
  skipped: number;
  legacy: number;
  previousKey: number;
  applied: number;
  changed: number;
  unreadable: number;
}

export interface FieldMigrationRecord {
  collection: string;
  field: string;
  id: string;
  outcome: 'current' | 'skipped' | 'unreadable' | 'would-encrypt' | 'would-rewrap'
    | 'encrypted' | 'rewrapped' | 'changed-skip';
}

export interface FieldMigrationOptions {
  apply: boolean;
  onRecord?: (record: FieldMigrationRecord) => Promise<void> | void;
}

function emptyCounts(): FieldMigrationCounts {
  return { checked: 0, current: 0, skipped: 0, legacy: 0, previousKey: 0, applied: 0, changed: 0, unreadable: 0 };
}

export async function migratePersonalFields(
  db: Db,
  encryption: FieldEncryption,
  options: FieldMigrationOptions,
): Promise<FieldMigrationCounts> {
  const counts = emptyCounts();
  for (const target of TARGETS) {
    const cursor = db.collection(target.collection).find({ [target.field]: { $exists: true } }).sort({ _id: 1 }).batchSize(100);
    try {
      for await (const row of cursor) {
        const id = String(row._id);
        const value: unknown = row[target.field];
        if (typeof value !== 'string' || value === '') {
          counts.skipped += 1;
          await options.onRecord?.({ collection: target.collection, field: target.field, id, outcome: 'skipped' });
          continue;
        }
        counts.checked += 1;
        const context = target.context(row);
        let plaintext: string;
        try {
          plaintext = encryption.decrypt(value, target.purpose, context);
        } catch {
          counts.unreadable += 1;
          await options.onRecord?.({ collection: target.collection, field: target.field, id, outcome: 'unreadable' });
          continue;
        }
        const legacy = !value.startsWith('enc:');
        if (!legacy && !encryption.needsRewrap(value)) {
          counts.current += 1;
          await options.onRecord?.({ collection: target.collection, field: target.field, id, outcome: 'current' });
          continue;
        }
        if (legacy) counts.legacy += 1;
        else counts.previousKey += 1;
        if (!options.apply) {
          await options.onRecord?.({
            collection: target.collection,
            field: target.field,
            id,
            outcome: legacy ? 'would-encrypt' : 'would-rewrap',
          });
          continue;
        }
        const next = encryption.encrypt(plaintext, target.purpose, context);
        const result = await db.collection(target.collection).updateOne(
          { _id: row._id, [target.field]: value },
          { $set: { [target.field]: next } },
        );
        if (result.modifiedCount === 1) {
          counts.applied += 1;
          await options.onRecord?.({
            collection: target.collection,
            field: target.field,
            id,
            outcome: legacy ? 'encrypted' : 'rewrapped',
          });
        } else {
          counts.changed += 1;
          await options.onRecord?.({ collection: target.collection, field: target.field, id, outcome: 'changed-skip' });
        }
      }
    } finally {
      await cursor.close();
    }
  }
  return counts;
}

export async function verifyPersonalFields(
  db: Db,
  encryption: FieldEncryption,
): Promise<{ checked: number; issueCount: number }> {
  let checked = 0;
  let issueCount = 0;
  for (const target of TARGETS) {
    const cursor = db.collection(target.collection).find({ [target.field]: { $exists: true } }).sort({ _id: 1 }).batchSize(100);
    try {
      for await (const row of cursor) {
        const value: unknown = row[target.field];
        if (typeof value !== 'string' || value === '') continue;
        checked += 1;
        if (!value.startsWith('enc:')) {
          issueCount += 1;
          continue;
        }
        try {
          encryption.decrypt(value, target.purpose, target.context(row));
          if (encryption.needsRewrap(value)) issueCount += 1;
        } catch {
          issueCount += 1;
        }
      }
    } finally {
      await cursor.close();
    }
  }
  return { checked, issueCount };
}

function parseArguments(argv: string[]) {
  const values = new Map<string, string>();
  let apply = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--apply') {
      if (apply) throw new Error('--apply supplied more than once');
      apply = true;
      continue;
    }
    if (!['--database', '--report'].includes(argument) || values.has(argument)) throw new Error('Invalid or repeated option');
    const value = argv[++index];
    if (!value || value.startsWith('--')) throw new Error('Missing option value');
    values.set(argument, value);
  }
  const database = values.get('--database');
  if (!database) throw new Error('Usage: security:migrate-fields --database <gurach_test_name> [--report .local/migration-private/<new.jsonl>] [--apply]');
  validateDatabaseName(database);
  const report = values.get('--report');
  if (apply) {
    assertSafeApplyTarget(database);
    if (!report) throw new Error('--apply requires --report inside .local/migration-private');
  }
  return { database, apply, destination: report ? resolveReportPath(report) : undefined };
}

async function openPrivateReport(destination: string) {
  const directory = path.dirname(destination);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stats = await lstat(directory);
  if (!stats.isDirectory() || stats.isSymbolicLink() || (stats.mode & 0o077) !== 0
    || stats.uid !== process.getuid?.() || await realpath(directory) !== directory) {
    throw new Error('Report directory must be private, owned by the current user and contain no symlinks');
  }
  return open(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
}

async function main(): Promise<void> {
  const args = parseArguments(process.argv.slice(2));
  const encryption = fieldEncryption();
  if (!encryption) throw new Error('Configure FIELD_ENCRYPTION_KEYRING_FILE or FIELD_ENCRYPTION_KEYRING_BASE64');
  const client = new MongoClient(getMongoUri(), { appName: 'gurach-field-encryption-migrate', serverSelectionTimeoutMS: 10_000 });
  try {
    await client.connect();
    const db = client.db(args.database);
    const targetFingerprint = createTargetFingerprint(args.database, await client.db('admin').command({ hello: 1 }));
    const report = args.destination ? await openPrivateReport(args.destination) : null;
    const write = async (record: unknown) => {
      if (!report) return;
      await report.write(`${JSON.stringify(record)}\n`);
    };
    try {
      await write({ command: 'security:migrate-fields', database: args.database, targetFingerprint,
        mode: args.apply ? 'apply' : 'dry-run', activeKeyId: encryption.activeKeyId });
      const counts = await migratePersonalFields(db, encryption, {
        apply: args.apply,
        onRecord: write,
      });
      let verification: { checked: number; issueCount: number } | undefined;
      if (args.apply) {
        verification = await verifyPersonalFields(db, encryption);
        await write({ outcome: 'verification', ...verification });
      }
      await write({ outcome: 'summary', counts, ...(verification ? { verification } : {}) });
      process.stdout.write(`${JSON.stringify({
        targetFingerprint,
        mode: args.apply ? 'apply' : 'dry-run',
        activeKeyId: encryption.activeKeyId,
        counts,
        ...(verification ? { verification } : {}),
      })}\n`);
      if (counts.unreadable || counts.changed || (verification?.issueCount ?? 0)) process.exitCode = 2;
    } finally {
      await report?.close();
    }
  } finally {
    await client.close();
  }
}

if (process.argv[1] && path.basename(process.argv[1]) === 'field-encryption-migrate.js') {
  void main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'Field encryption migration failed';
    process.stderr.write(`${redactSecrets(message)}\n`);
    process.exitCode = 1;
  });
}
