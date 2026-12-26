import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { MongoClient, ObjectId, type Db } from 'mongodb';
import rawRequest from 'supertest';
import sharp from 'sharp';
import { assertIsolatedTestDatabase } from '../src/common/test-database.js';
import {
  backupStatus,
  createBackup,
  restoreBackup,
  verifyBackupArchive,
  type CreateBackupResult,
  type RestoreBackupReport,
} from '../src/scripts/lib/backup.js';

const mongoUri = process.env.MONGODB_URI;
const rootMongoUri = process.env.MONGO_TEST_ROOT_URI;
if (!mongoUri) throw new Error('MONGODB_URI is required for isolated integration tests');
if (!rootMongoUri) throw new Error('MONGO_TEST_ROOT_URI is required; run npm run test:isolated');
assertIsolatedTestDatabase(new URL(mongoUri).pathname.slice(1));

const envKeys = [
  'MONGODB_URI',
  'STATIC_DIR',
  'MEDIA_STAGING_DIR',
  'FIELD_ENCRYPTION_KEYRING_FILE',
  'MAINTENANCE_POLL_INTERVAL_MS',
] as const;
const originalEnv = new Map<string, string | undefined>(
  envKeys.map((key) => [key, process.env[key]]),
);

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

async function privateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
}

async function createNestApp(): Promise<{ app: INestApplication; env: { ffmpegPath: string } }> {
  vi.resetModules();
  const [{ AppModule }, { env }, { RequestIdMiddleware }, { ApiErrorFilter }] = await Promise.all([
    import('../src/app.module.js'),
    import('../src/common/env.js'),
    import('../src/common/request-id.middleware.js'),
    import('../src/common/api-error.filter.js'),
  ]);
  const express = createRequire(import.meta.url)('express') as typeof import('express');
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = module.createNestApplication();
  const requestIdMiddleware = new RequestIdMiddleware();
  app.use(requestIdMiddleware.use.bind(requestIdMiddleware));
  app.use('/static', express.static(env.staticDir));
  app.useGlobalFilters(new ApiErrorFilter());
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    transform: true,
    transformOptions: { enableImplicitConversion: false },
  }));
  await app.init();
  return { app, env };
}

function bearer(server: Parameters<typeof rawRequest>[0], token: string) {
  return rawRequest.agent(server).set('Authorization', `Bearer ${token}`);
}

describe('coordinated backup and restore rehearsal (isolated Mongo and media)', () => {
  let rootClient: MongoClient;
  let tempRoot: string;
  let sourceStatic: string;
  let sourceStaging: string;
  let targetStatic: string;
  let targetStaging: string;
  let backupRoot: string;
  let keyBackupRoot: string;
  let quarantineSource: string;
  let quarantineBackupRoot: string;
  let targetQuarantine: string;
  let targetKeyDir: string;
  let sourceKeyring: string;
  let restoredKeyring: string;
  let sourceDatabase: string;
  let targetDatabase: string;
  let sourceUri: string;
  let targetUri: string;
  let sourceApp: INestApplication | undefined;
  let targetApp: INestApplication | undefined;
  let source: CreateBackupResult;
  let restoreReport: RestoreBackupReport;
  let failureAt = 0;
  let readyAt = 0;
  let ownerId = '';
  let trackId = '';
  let pendingOperationId = '';
  let validToken = '';
  let revokedToken = '';
  let audioKey = '';
  let pictureKey = '';
  let audioFixture = '';
  let postRestoreAudioFixture = '';
  let pictureFixture = '';
  let quarantineFileSha = '';
  const note = 'Synthetic private note for restore access rehearsal';

  beforeAll(async () => {
    const runId = randomUUID().replaceAll('-', '').slice(0, 12);
    sourceDatabase = `gurach_test_backup_src_${runId}`;
    targetDatabase = `gurach_test_backup_dst_${runId}`;
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'gurach-backup-e2e-'));
    await chmod(tempRoot, 0o700);
    sourceStatic = path.join(tempRoot, 'source-static');
    sourceStaging = path.join(tempRoot, 'source-staging');
    targetStatic = path.join(tempRoot, 'target-static');
    targetStaging = path.join(tempRoot, 'target-staging');
    backupRoot = path.join(tempRoot, 'catalog');
    keyBackupRoot = path.join(tempRoot, 'key-backup');
    quarantineSource = path.join(tempRoot, 'quarantine-source');
    quarantineBackupRoot = path.join(tempRoot, 'quarantine-backup');
    targetQuarantine = path.join(tempRoot, 'target-quarantine');
    targetKeyDir = path.join(tempRoot, 'target-keys');
    for (const dir of [
      sourceStatic, sourceStaging, backupRoot, keyBackupRoot,
      quarantineSource, quarantineBackupRoot, targetKeyDir,
    ]) await privateDir(dir);
    sourceKeyring = path.join(tempRoot, 'source-keys', 'keyring.json');
    restoredKeyring = path.join(targetKeyDir, 'keyring.json');
    await privateDir(path.dirname(sourceKeyring));
    await writeFile(
      sourceKeyring,
      `${JSON.stringify({ active: 'v1', keys: { v1: randomBytes(32).toString('hex') } })}\n`,
      { mode: 0o600 },
    );

    const rootUrl = new URL(rootMongoUri!);
    const uriFor = (database: string): string => {
      const url = new URL(rootUrl);
      url.pathname = `/${database}`;
      return url.toString();
    };
    sourceUri = uriFor(sourceDatabase);
    targetUri = uriFor(targetDatabase);

    process.env.MONGODB_URI = sourceUri;
    process.env.STATIC_DIR = sourceStatic;
    process.env.MEDIA_STAGING_DIR = sourceStaging;
    process.env.FIELD_ENCRYPTION_KEYRING_FILE = sourceKeyring;
    process.env.MAINTENANCE_POLL_INTERVAL_MS = '600000';

    rootClient = new MongoClient(rootMongoUri, { serverSelectionTimeoutMS: 10_000 });
    await rootClient.connect();
    const [{ MigrationRunner }, { migrationDefinitions }, { createTargetFingerprint }] = await Promise.all([
      import('../src/scripts/lib/migration-runner.js'),
      import('../src/scripts/migrations/registry.js'),
      import('../src/scripts/lib/target-fingerprint.js'),
    ]);
    const hello = await rootClient.db('admin').command({ hello: 1 }) as Record<string, unknown>;
    const sourceFingerprint = createTargetFingerprint(sourceDatabase, hello);
    const sourceDb = rootClient.db(sourceDatabase);
    const runner = new MigrationRunner(sourceDb);
    for (const migration of migrationDefinitions) {
      await runner.apply(migration, { targetFingerprint: sourceFingerprint, batchSize: 100 });
      expect((await runner.verify(migration, { targetFingerprint: sourceFingerprint, batchSize: 100 })).issueCount).toBe(0);
    }
    // Integration with PROD-12 (5cd5abe0) adds migration 013 plus these two
    // shared coordination collections. They must pass through backup/restore
    // with their TTL indexes and documents intact.
    await sourceDb.collection('_gurach_rate_limits').createIndex(
      { expireAt: 1 }, { name: 'rate_limit_expiry', expireAfterSeconds: 0 },
    );
    await sourceDb.collection('_gurach_upload_slots').createIndex(
      { expireAt: 1 }, { name: 'upload_admission_expiry', expireAfterSeconds: 0 },
    );
    const serviceExpiry = new Date(Date.now() + 60_000);
    await sourceDb.collection<{ _id: string; hits: number; windowEndsAt: Date; expireAt: Date; isBlocked: boolean }>('_gurach_rate_limits').insertOne({
      _id: 'synthetic-rate-limit',
      hits: 1,
      windowEndsAt: serviceExpiry,
      expireAt: serviceExpiry,
      isBlocked: false,
    });
    await sourceDb.collection<{ _id: string; leases: unknown[]; expireAt: Date }>('_gurach_upload_slots').insertOne({
      _id: 'global',
      leases: [],
      expireAt: serviceExpiry,
    });

    const loaded = await createNestApp();
    sourceApp = loaded.app;
    const server = sourceApp.getHttpServer();
    const connection = sourceApp.get(getConnectionToken());
    const [{ provisionAccount }, { MaintenanceService }] = await Promise.all([
      import('../src/auth/provision.service.js'),
      import('../src/maintenance/maintenance.service.js'),
    ]);
    const username = `backup_${runId}`;
    const password = 'Synthetic backup password 123';
    const owner = await provisionAccount(connection, {
      username,
      displayName: 'Backup Fixture',
      role: 'user',
      password,
    });
    if (!owner.id) throw new Error('Provisioned account did not return an ID');
    ownerId = owner.id;
    const db = connection.db as Db;
    expect(await db.collection('users').findOne({ _id: new ObjectId(ownerId) })).toMatchObject({
      quotaReady: true,
      quotaEntries: [],
    });

    const firstLogin = await rawRequest(server).post('/auth/login').send({ username, password }).expect(200);
    validToken = firstLogin.body.token as string;
    const secondLogin = await rawRequest(server).post('/auth/login').send({ username, password }).expect(200);
    revokedToken = secondLogin.body.token as string;
    await rawRequest(server).post('/auth/logout')
      .set('Authorization', `Bearer ${revokedToken}`).expect(204);

    audioFixture = path.join(tempRoot, 'fixture.mp3');
    postRestoreAudioFixture = path.join(tempRoot, 'post-restore.mp3');
    pictureFixture = path.join(tempRoot, 'fixture.png');
    await promisify(execFile)(loaded.env.ffmpegPath, [
      '-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.0',
      '-c:a', 'libmp3lame', audioFixture,
    ], { timeout: 10_000 });
    await promisify(execFile)(loaded.env.ffmpegPath, [
      '-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=1.1',
      '-c:a', 'libmp3lame', postRestoreAudioFixture,
    ], { timeout: 10_000 });
    await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#269ac7' },
    }).png().toFile(pictureFixture);

    const auth = bearer(server, validToken);
    const publishedUpload = await auth.post('/tracks/uploads')
      .field('name', 'Synthetic restored track')
      .field('artist', 'Fixture')
      .attach('audio', audioFixture)
      .attach('picture', pictureFixture)
      .expect(202);
    trackId = publishedUpload.body.trackId as string;
    await sourceApp.get(MaintenanceService).runOnce();
    expect((await auth.get(`/tracks/uploads/${publishedUpload.body.operationId}`).expect(200)).body.status)
      .toBe('published');
    const trackRecord = await db.collection('tracks').findOne({ _id: new ObjectId(trackId) });
    audioKey = String(trackRecord?.audio);
    pictureKey = String(trackRecord?.picture);
    expect(audioKey).toMatch(/^[0-9a-f-]{36}\.mp3$/);
    expect(pictureKey).toMatch(/^[0-9a-f-]{36}\.png$/);
    await expect(stat(path.join(sourceStatic, 'audio', audioKey))).resolves.toBeDefined();
    await expect(stat(path.join(sourceStaging, String(publishedUpload.body.operationId), 'audio.upload')))
      .resolves.toBeDefined();
    await auth.put(`/account/favorites/${trackId}`).expect(204);
    await auth.put(`/account/music-findings/${ownerId}/${trackId}`)
      .send({ note, stamps: ['safekeeping'] }).expect(200);
    const storedNote = await db.collection<{ _id: string; note?: string }>('musicfindingentries')
      .findOne({ _id: `${ownerId}:${trackId}` });
    expect(String(storedNote?.note)).toMatch(/^enc:v1:/);
    expect(JSON.stringify(storedNote)).not.toContain(note);

    const pendingUpload = await auth.post('/tracks/uploads')
      .field('name', 'Pending restored upload')
      .field('artist', 'Fixture')
      .attach('audio', audioFixture)
      .attach('picture', pictureFixture)
      .expect(202);
    pendingOperationId = pendingUpload.body.operationId as string;
    expect(await db.collection('mediaoperations').findOne({ operationId: pendingOperationId }))
      .toMatchObject({ state: 'queued', stageDirectory: pendingOperationId });
    await expect(stat(path.join(sourceStaging, pendingOperationId, 'audio.upload'))).resolves.toBeDefined();

    const quarantineRun = path.join(quarantineSource, 'run-1');
    await privateDir(quarantineRun);
    const quarantineBytes = Buffer.from('synthetic quarantined media');
    quarantineFileSha = sha256(quarantineBytes);
    await writeFile(path.join(quarantineRun, 'quarantine-audio.bin'), quarantineBytes, { mode: 0o600 });

    await sourceApp.close();
    sourceApp = undefined;

    source = await createBackup({
      sourceUri,
      database: sourceDatabase,
      staticDir: sourceStatic,
      stagingDir: sourceStaging,
      backupRoot,
      keyringFile: sourceKeyring,
      keyBackupRoot,
      quarantineDir: quarantineSource,
      quarantineBackupRoot,
      retentionDays: 30,
      appVersion: 'synthetic-prod13-revision',
      writersStopped: true,
    });

    expect(source.manifest.source.appVersion.revision).toBe('synthetic-prod13-revision');
    expect(source.manifest.collections.map((collection) => collection.name))
      .toEqual(expect.arrayContaining([
        'tracks', 'users', 'mediaoperations', '_gurach_migration_state', '_gurach_migration_journal',
        '_gurach_rate_limits', '_gurach_upload_slots',
      ]));
    expect(source.manifest.media.static.files.some((file) => file.path === `audio/${audioKey}`)).toBe(true);
    expect(source.manifest.media.staging.files.some((file) => file.path === `${pendingOperationId}/audio.upload`)).toBe(true);
    expect(source.manifest.quarantine.present).toBe(true);
    expect(source.manifest.keyring.storage).toBe('separate');
    expect(source.manifest.keyring.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(source.manifest.unfinished.mediaOperations).toBeGreaterThanOrEqual(1);
    expect(source.manifest.unfinished.pendingCacheEvents).toBeGreaterThanOrEqual(1);
    expect(source.manifest.migration.states.length).toBeGreaterThan(0);
    expect((await backupStatus(backupRoot, { maxAgeMinutes: 15 })).ok).toBe(true);
    const verified = await verifyBackupArchive(source.backupDir, {
      keyringBackupFile: source.keyBackupFile,
      quarantineBackupDir: source.quarantineBackupDir!,
    });
    expect(verified).toMatchObject({
      backupId: source.backupId,
      keyringActive: 'v1',
      quarantineFiles: 1,
    });

    // Simulate a committed write after the last consistent backup point.
    await rootClient.db(sourceDatabase).collection('tracks').insertOne({
      _id: new ObjectId(),
      lifecycle: 'deleted',
      name: 'Post-backup lost write',
      artist: 'Sentinel',
      audio: 'lost.mp3',
    });
    failureAt = Date.now();
  }, 180_000);

  it('fails closed when the separately stored key backup is wrong', async () => {
    const wrongKeyDir = path.join(tempRoot, 'wrong-key');
    await privateDir(wrongKeyDir);
    const wrongKey = path.join(wrongKeyDir, 'keyring.json');
    await writeFile(
      wrongKey,
      `${JSON.stringify({ active: 'v1', keys: { v1: randomBytes(32).toString('hex') } })}\n`,
      { mode: 0o600 },
    );
    await expect(restoreBackup({
      backupDir: source.backupDir,
      keyringBackupFile: wrongKey,
      quarantineBackupDir: source.quarantineBackupDir!,
      targetUri,
      targetDatabase,
      targetStaticDir: targetStatic,
      targetStagingDir: targetStaging,
      restoredKeyringFile: restoredKeyring,
      restoredQuarantineDir: targetQuarantine,
    })).rejects.toThrow(/Keyring backup checksum/);
    expect(await rootClient.db(targetDatabase).listCollections({ nameOnly: true }).toArray()).toEqual([]);
    await expect(stat(targetStatic)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('restores database, static, staging, originals, jobs and separate keys into an isolated copy', async () => {
    const restoreStart = Date.now();
    restoreReport = await restoreBackup({
      backupDir: source.backupDir,
      keyringBackupFile: source.keyBackupFile,
      quarantineBackupDir: source.quarantineBackupDir!,
      targetUri,
      targetDatabase,
      targetStaticDir: targetStatic,
      targetStagingDir: targetStaging,
      restoredKeyringFile: restoredKeyring,
      restoredQuarantineDir: targetQuarantine,
    });
    expect(restoreReport.backupId).toBe(source.backupId);
    expect(restoreReport.collections.map((collection) => collection.name))
      .toEqual(expect.arrayContaining([
        'tracks', 'users', 'mediaoperations', '_gurach_migration_state',
        '_gurach_rate_limits', '_gurach_upload_slots',
      ]));
    expect(restoreReport.media).toMatchObject({ staticFiles: source.manifest.media.static.fileCount, quarantineFiles: 1 });
    expect(restoreReport.keyring).toMatchObject({ activeKeyId: 'v1', encryptedFields: 1, legacyFields: 0 });
    expect(restoreReport.migration.journalDigestBeforeRebind).toBe(source.manifest.migration.journalDigest);
    expect(restoreReport.migration.reboundStates).toBeGreaterThan(0);
    expect(restoreReport.links.issues).toBe(0);
    expect(restoreReport.restoreDurationMs).toBeGreaterThan(0);
    expect(restoreReport.restoreDurationMs).toBeLessThanOrEqual(Date.now() - restoreStart);

    const targetDb = rootClient.db(targetDatabase);
    expect(await targetDb.collection<{ _id: string }>('_gurach_rate_limits').findOne({ _id: 'synthetic-rate-limit' }))
      .toMatchObject({ hits: 1, isBlocked: false });
    expect(await targetDb.collection<{ _id: string }>('_gurach_upload_slots').findOne({ _id: 'global' }))
      .toMatchObject({ leases: [] });
    const rateIndexes = await targetDb.collection('_gurach_rate_limits').listIndexes().toArray();
    const slotIndexes = await targetDb.collection('_gurach_upload_slots').listIndexes().toArray();
    expect(rateIndexes.some((index) => index.name === 'rate_limit_expiry' && index.expireAfterSeconds === 0)).toBe(true);
    expect(slotIndexes.some((index) => index.name === 'upload_admission_expiry' && index.expireAfterSeconds === 0)).toBe(true);
    expect(await targetDb.collection('tracks').countDocuments({ name: 'Post-backup lost write' })).toBe(0);
    expect(await targetDb.collection('tracks').countDocuments({ _id: new ObjectId(trackId), lifecycle: 'active' })).toBe(1);
    expect(await targetDb.collection('mediaoperations').findOne({ operationId: pendingOperationId }))
      .toMatchObject({ state: 'queued', stageDirectory: pendingOperationId });
    expect((await stat(restoredKeyring)).mode & 0o077).toBe(0);
    expect((await stat(path.join(targetStaging, pendingOperationId, 'audio.upload'))).isFile()).toBe(true);
    expect((await stat(path.join(targetStaging, pendingOperationId, 'picture.upload'))).isFile()).toBe(true);
    const restoredQuarantine = await readFile(path.join(targetQuarantine, 'run-1', 'quarantine-audio.bin'));
    expect(sha256(restoredQuarantine)).toBe(quarantineFileSha);
    const targetStaticNames = await readdir(targetStatic, { recursive: true });
    expect(targetStaticNames.some((name) => String(name).includes('quarantine'))).toBe(false);
    expect(targetStaticNames.some((name) => String(name).includes('keyring'))).toBe(false);
    expect(path.relative(targetStatic, targetStaging).startsWith('..')).toBe(true);
    expect(await readFile(path.join(targetStatic, 'audio', audioKey))).toEqual(
      await readFile(path.join(sourceStatic, 'audio', audioKey)),
    );
    expect(await readFile(restoredKeyring)).toEqual(await readFile(sourceKeyring));
  }, 120_000);

  it('serves restored access, real audio, a new upload and access revocation', async () => {
    process.env.MONGODB_URI = targetUri;
    process.env.STATIC_DIR = targetStatic;
    process.env.MEDIA_STAGING_DIR = targetStaging;
    process.env.FIELD_ENCRYPTION_KEYRING_FILE = restoredKeyring;
    const loaded = await createNestApp();
    targetApp = loaded.app;
    const server = targetApp.getHttpServer();
    const { MaintenanceService } = await import('../src/maintenance/maintenance.service.js');

    await rawRequest(server).get('/health/ready').expect(200);
    const detail = await rawRequest(server).get(`/tracks/${trackId}`).expect(200);
    expect(detail.body).toMatchObject({ _id: trackId, name: 'Synthetic restored track' });
    expect(detail.body.audio).toContain(`/static/audio/${audioKey}`);
    const audioPath = `/static/audio/${audioKey}`;
    const expectedAudio = await readFile(path.join(targetStatic, 'audio', audioKey));
    const fullAudio = await rawRequest(server).get(audioPath).expect(200);
    expect(fullAudio.headers['content-type']).toMatch(/^audio\/mpeg/);
    expect(Number(fullAudio.headers['content-length'])).toBe(expectedAudio.length);
    expect(Buffer.from(fullAudio.body)).toEqual(expectedAudio);
    const rangedAudio = await rawRequest(server).get(audioPath).set('Range', 'bytes=0-3').expect(206);
    expect(rangedAudio.headers['content-range']).toMatch(/^bytes 0-3\//);
    expect(rangedAudio.body).toHaveLength(4);
    await rawRequest(server).get(`/static/picture/${pictureKey}`).expect(200);
    await rawRequest(server).get('/static/audio/audio.upload').expect(404);

    await rawRequest(server).get('/account/preferences').expect(401);
    await bearer(server, revokedToken).get('/account/preferences').expect(401);
    await bearer(server, validToken).get('/account/preferences').expect(200);
    const finding = await bearer(server, validToken)
      .get(`/account/music-findings/${ownerId}/${trackId}`).expect(200);
    expect(finding.body).toEqual({ note, stamps: ['safekeeping'] });
    const favorites = await bearer(server, validToken).get('/account/favorites?count=10').expect(200);
    expect(favorites.body.items.map((item: { _id: string }) => item._id)).toContain(trackId);

    const auth = bearer(server, validToken);
    const newUpload = await auth.post('/tracks/uploads')
      .field('name', 'Post-restore upload')
      .field('artist', 'Fixture')
      .attach('audio', postRestoreAudioFixture)
      .attach('picture', pictureFixture)
      .expect(202);
    await targetApp.get(MaintenanceService).runOnce();
    const uploadStatus = await auth.get(`/tracks/uploads/${newUpload.body.operationId}`).expect(200);
    expect(uploadStatus.body.status).toBe('published');
    const newTrack = await rootClient.db(targetDatabase).collection('tracks')
      .findOne({ _id: new ObjectId(newUpload.body.trackId as string) });
    expect(newTrack).toMatchObject({ name: 'Post-restore upload', lifecycle: 'active' });
    await rawRequest(server).get(`/static/audio/${String(newTrack?.audio)}`).expect(200);

    readyAt = Date.now();
    const rpoMs = failureAt - Date.parse(source.manifest.consistency.snapshotCompletedAt);
    const rtoMs = readyAt - failureAt;
    expect(rpoMs).toBeGreaterThanOrEqual(0);
    expect(rpoMs).toBeLessThanOrEqual(15 * 60_000);
    expect(rtoMs).toBeLessThanOrEqual(2 * 60 * 60_000);
    expect(rtoMs).toBeGreaterThanOrEqual(0);

    await auth.post('/auth/logout').expect(204);
    await auth.get('/account/preferences').expect(401);

    console.log(`PROD13_REHEARSAL ${JSON.stringify({
      backupId: source.backupId,
      backupDurationMs: source.durationMs,
      restoreDurationMs: restoreReport.restoreDurationMs,
      rpoMs,
      rpoLostWrites: 1,
      rtoMs,
      backupTargets: {
        collections: source.manifest.collections.length,
        documents: source.manifest.documentCount,
        staticFiles: source.manifest.media.static.fileCount,
        stagingFiles: source.manifest.media.staging.fileCount,
        keyringActive: source.manifest.keyring.active,
        quarantineFiles: source.manifest.quarantine.present ? source.manifest.quarantine.fileCount : 0,
      },
      restored: {
        collections: restoreReport.collections.length,
        media: restoreReport.media,
        keyring: restoreReport.keyring,
        unfinished: restoreReport.unfinished,
        links: restoreReport.links,
      },
    })}\n`);
  }, 120_000);

  afterAll(async () => {
    if (sourceApp) await sourceApp.close().catch(() => undefined);
    if (targetApp) await targetApp.close().catch(() => undefined);
    if (rootClient) {
      if (sourceDatabase) await rootClient.db(sourceDatabase).dropDatabase().catch(() => undefined);
      if (targetDatabase) await rootClient.db(targetDatabase).dropDatabase().catch(() => undefined);
      await rootClient.close().catch(() => undefined);
    }
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    vi.resetModules();
    if (tempRoot && path.basename(tempRoot).startsWith('gurach-backup-e2e-') &&
      path.dirname(tempRoot) === os.tmpdir()) {
      await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  });
});
