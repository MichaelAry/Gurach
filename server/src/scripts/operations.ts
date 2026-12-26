import { constants } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient, MongoError } from 'mongodb';
import { redactSecrets } from '../common/env-validation.js';
import {
  assertSafeApplyTarget,
  createTargetFingerprint,
  getMongoUri,
  resolveReportPath,
} from './lib/migration-context.js';
import {
  applyOperationRetry,
  collectOperationsReport,
  parseOperationsArguments,
  planOperationRetry,
  type OperationsCliOptions,
} from './lib/operations-report.js';

async function writePrivateReport(destination: string, report: unknown): Promise<void> {
  const directory = path.dirname(destination);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stats = await lstat(directory);
  if (!stats.isDirectory() || stats.isSymbolicLink() || (stats.mode & 0o077) !== 0
    || stats.uid !== process.getuid?.()) {
    throw new Error('Report directory must be owner-only, owned by the current user and contain no symlinks');
  }
  const handle = await open(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(report, null, 2)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function main(): Promise<void> {
  const options: OperationsCliOptions = parseOperationsArguments(process.argv.slice(2));
  const destination = resolveReportPath(options.report);
  const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
  const client = new MongoClient(getMongoUri(), { appName: 'gurach-operations', serverSelectionTimeoutMS: 10_000 });
  try {
    await client.connect();
    const db = client.db(options.database);
    const targetFingerprint = createTargetFingerprint(
      options.database,
      await client.db('admin').command({ hello: 1 }),
    );
    const now = new Date();
    if (options.command === 'report') {
      const report = await collectOperationsReport(db, options.database, targetFingerprint, now);
      await writePrivateReport(destination, report);
      process.stdout.write(`${JSON.stringify({
        command: 'operations:report', database: options.database, targetFingerprint,
        counts: report.counts, timing: report.timing, report: path.relative(workspaceRoot, destination),
      }, null, 2)}\n`);
      return;
    }
    const operationId = options.operationId!;
    if (!options.apply) {
      const plan = await planOperationRetry(db, operationId, now);
      const report = {
        command: 'operations:retry', mode: 'dry-run', database: options.database, targetFingerprint,
        generatedAt: now.toISOString(), operationId, plan, updated: false,
      };
      await writePrivateReport(destination, report);
      process.stdout.write(`${JSON.stringify({
        command: 'operations:retry', mode: 'dry-run', database: options.database, targetFingerprint,
        operationId, eligible: plan.eligible, reason: plan.reason, action: plan.action,
        report: path.relative(workspaceRoot, destination),
      }, null, 2)}\n`);
      return;
    }
    assertSafeApplyTarget(options.database);
    if (targetFingerprint !== options.expectedFingerprint) {
      throw new Error('Target fingerprint differs from the reviewed dry-run');
    }
    const result = await applyOperationRetry(db, operationId, now);
    const report = {
      command: 'operations:retry', mode: 'apply', database: options.database, targetFingerprint,
      generatedAt: now.toISOString(), operationId, plan: result.plan, updated: result.updated,
    };
    await writePrivateReport(destination, report);
    process.stdout.write(`${JSON.stringify({
      command: 'operations:retry', mode: 'apply', database: options.database, targetFingerprint,
      operationId, eligible: result.plan.eligible, reason: result.plan.reason,
      action: result.plan.action, updated: result.updated,
      report: path.relative(workspaceRoot, destination),
    }, null, 2)}\n`);
    if (!result.updated) process.exitCode = 2;
  } finally {
    await client.close();
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof MongoError
    ? 'MongoDB operation failed; no document values were printed.'
    : error instanceof Error ? error.message : 'Operations command failed';
  process.stderr.write(`${redactSecrets(message)}\n`);
  process.exitCode = 1;
});
