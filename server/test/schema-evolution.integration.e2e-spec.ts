import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import mongoose from 'mongoose';
import { MongoClient, ObjectId } from 'mongodb';
import { HealthController } from '../src/health/health.controller.js';
import { ShutdownState } from '../src/health/shutdown-state.service.js';
import { createTargetFingerprint } from '../src/scripts/lib/migration-context.js';
import { MigrationRunner } from '../src/scripts/lib/migration-runner.js';
import { migrationDefinitions } from '../src/scripts/migrations/registry.js';
import { serviceIndexesMigration } from '../src/scripts/migrations/013-service-indexes.js';
import { env } from '../src/common/env.js';

const rootUri = process.env.MONGO_TEST_ROOT_URI;
if (!rootUri) throw new Error('MONGO_TEST_ROOT_URI is required for schema evolution copy tests');

describe('schema evolution on isolated copies', () => {
  let adminClient: MongoClient;
  let serverVersionHello: Record<string, unknown>;

  beforeAll(async () => {
    adminClient = new MongoClient(rootUri!, { serverSelectionTimeoutMS: 10_000 });
    await adminClient.connect();
    serverVersionHello = await adminClient.db('admin').command({ hello: 1 });
  });

  afterAll(async () => {
    await adminClient?.close();
  });

  it('initializes a copy with all registered migrations, resumes, verifies readiness and recovers a dropped index', async () => {
    const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
    const databaseName = `gurach_test_copy_${suffix}`;
    const db = adminClient.db(databaseName);
    const fixturePaths: string[] = [];
    const stagingDirs: string[] = [];
    let healthConnection: mongoose.Connection | undefined;
    try {
      const ownerId = new ObjectId();
      const trackA = new ObjectId();
      const trackB = new ObjectId();
      const missingParent = new ObjectId();
      const commentCorrect = new ObjectId();
      const commentRepair = new ObjectId();
      const commentAmbiguous = new ObjectId();
      const operationId = randomUUID();
      const audioA = `${randomUUID()}.mp3`;
      const pictureA = `${randomUUID()}.jpg`;
      const audioB = `${randomUUID()}.mp3`;
      const pictureB = `${randomUUID()}.jpg`;

      await db.collection('users').insertOne({
        _id: ownerId, username: `legacy_${suffix}`, displayName: 'Legacy User', role: 'user', disabled: false,
      });
      await db.collection('tracks').insertMany([
        {
          _id: trackA, name: 'Legacy One', artist: 'Artist', audio: audioA, picture: pictureA,
          ownerId, listens: 1, comments: [commentCorrect, commentRepair, commentAmbiguous],
        },
        {
          _id: trackB, name: 'Legacy Two', artist: 'Artist', audio: audioB, picture: pictureB,
          ownerId, lifecycle: 'active', listens: 2, comments: [commentAmbiguous],
        },
      ]);
      await db.collection('comments').insertMany([
        { _id: commentCorrect, track_id: trackA, username: 'legacy', text: 'authoritative' },
        { _id: commentRepair, track_id: missingParent, username: 'legacy', text: 'one reverse candidate' },
        { _id: commentAmbiguous, username: 'legacy', text: 'ambiguous reverse candidates' },
      ]);
      await db.collection('mediaoperations').insertOne({
        operationId, kind: 'upload', trackId: trackA, ownerId, state: 'done', result: 'published',
        upload: { name: 'Legacy One', artist: 'Artist', audioName: 'audio.mp3', pictureName: 'picture.jpg', audioSize: 1, pictureSize: 1 },
        attempts: 0, nextAttemptAt: new Date(),
      });

      const writeFixture = async (root: string, relative: string, size: number) => {
        const filePath = path.join(root, relative);
        await mkdir(path.dirname(filePath), { recursive: true });
        await writeFile(filePath, Buffer.alloc(size, 0x41), { flag: 'wx', mode: 0o600 });
        fixturePaths.push(filePath);
      };
      await writeFixture(env.staticDir, path.join('audio', audioA), 10);
      await writeFixture(env.staticDir, path.join('picture', pictureA), 20);
      await writeFixture(env.staticDir, path.join('audio', audioB), 5);
      await writeFixture(env.staticDir, path.join('picture', pictureB), 7);
      const stagingDir = path.join(env.mediaStagingDir, operationId);
      stagingDirs.push(stagingDir);
      await mkdir(stagingDir, { recursive: true, mode: 0o700 });
      const stagingAudio = path.join(stagingDir, 'audio.upload');
      await writeFixture(env.mediaStagingDir, path.join(operationId, 'audio.upload'), 30);
      await writeFixture(env.mediaStagingDir, path.join(operationId, 'picture.upload'), 40);

      const fingerprint = createTargetFingerprint(databaseName, serverVersionHello);
      const runner = new MigrationRunner(db);
      for (const migration of migrationDefinitions) {
        if (migration.id === '002-comment-parents') {
          await expect(runner.apply(migration, {
            targetFingerprint: fingerprint,
            batchSize: 1,
            afterCompareAndSet: async (count) => {
              if (count === 1) throw new Error('simulated interruption during comment-parent migration');
            },
          })).rejects.toThrow(/simulated interruption/);
          const resumed = await runner.apply(migration, { targetFingerprint: fingerprint, batchSize: 1 });
          expect(resumed.resumed).toBeGreaterThanOrEqual(1);
        } else if (migration.id === '012-controlled-registration') {
          await unlink(stagingAudio);
          await expect(runner.apply(migration, { targetFingerprint: fingerprint, batchSize: 2 }))
            .rejects.toThrow();
          expect(await db.collection('users').findOne({ _id: ownerId })).not.toHaveProperty('quotaReady');
          expect((await db.collection('_gurach_migration_state').findOne({ _id: migration.id as never }))?.status).toBe('running');
          await writeFile(stagingAudio, Buffer.alloc(30, 0x41), { flag: 'wx', mode: 0o600 });
          const resumed = await runner.apply(migration, { targetFingerprint: fingerprint, batchSize: 2 });
          expect(resumed.applied).toBeGreaterThanOrEqual(1);
        } else {
          await runner.apply(migration, { targetFingerprint: fingerprint, batchSize: 2 });
        }
        const verification = await runner.verify(migration, { targetFingerprint: fingerprint, batchSize: 2 });
        expect(verification.issueCount, migration.id).toBe(0);
        const secondPass = await runner.apply(migration, { targetFingerprint: fingerprint, batchSize: 2 });
        expect(secondPass, migration.id).toMatchObject({ planned: 0, applied: 0, resumed: 0 });
      }

      const repaired = await db.collection('comments').findOne({ _id: commentRepair });
      expect(repaired?.track_id).toEqual(trackA);
      const ambiguous = await db.collection('comments').findOne({ _id: commentAmbiguous });
      expect(ambiguous).toMatchObject({ migrationQuarantineId: '002-comment-parents' });
      expect(await db.collection('comment_quarantine').countDocuments({ originalId: commentAmbiguous })).toBe(1);
      expect(await db.collection('tracks').findOne({ _id: trackA })).not.toHaveProperty('comments');
      expect(await db.collection('tracks').findOne({ _id: trackA })).toMatchObject({
        lifecycle: 'active', nameKey: 'legacy one', artistKey: 'artist',
      });
      const owner = await db.collection('users').findOne({ _id: ownerId });
      expect(owner).toMatchObject({ quotaReady: true });
      const ownerEntries = (owner?.quotaEntries ?? []) as { state: string; bytes: number }[];
      expect(ownerEntries.map(({ state, bytes }) => ({ state, bytes })))
        .toEqual(expect.arrayContaining([
          { state: 'committed', bytes: 100 },
          { state: 'committed', bytes: 12 },
        ]));

      healthConnection = mongoose.createConnection(rootUri!, {
        dbName: databaseName, autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10_000,
      });
      await healthConnection.asPromise();
      const health = new HealthController(healthConnection, new ShutdownState());
      await expect(health.ready()).resolves.toEqual({ status: 'ok' });

      expect((await runner.verify(migrationDefinitions.find(({ id }) => id === '013-service-indexes')!, {
        targetFingerprint: fingerprint, batchSize: 2,
      })).issueCount).toBe(0);
      expect((await db.collection('_gurach_rate_limits').listIndexes().toArray()).some(index =>
        index.name === 'rate_limit_expiry' && index.expireAfterSeconds === 0)).toBe(true);
      expect((await db.collection('_gurach_upload_slots').listIndexes().toArray()).some(index =>
        index.name === 'upload_admission_expiry' && index.expireAfterSeconds === 0)).toBe(true);
      await db.collection('accountfavorites').dropIndex('account_favorite_unique');
      await expect(health.ready()).rejects.toMatchObject({ status: 503 });
      await runner.apply(serviceIndexesMigration, { targetFingerprint: fingerprint, batchSize: 2 });
      expect((await runner.verify(serviceIndexesMigration, { targetFingerprint: fingerprint, batchSize: 2 })).issueCount).toBe(0);
      await expect(health.ready()).resolves.toEqual({ status: 'ok' });
      await db.collection('_gurach_rate_limits').dropIndex('rate_limit_expiry');
      await expect(health.ready()).rejects.toMatchObject({ status: 503 });
      await runner.apply(serviceIndexesMigration, { targetFingerprint: fingerprint, batchSize: 2 });
      await expect(health.ready()).resolves.toEqual({ status: 'ok' });

      await db.collection('_gurach_migration_state').updateOne(
        { _id: '011-playlist-indexes' as never }, { $set: { status: 'running' } },
      );
      await expect(health.ready()).rejects.toMatchObject({ status: 503 });
      await db.collection('_gurach_migration_state').updateOne(
        { _id: '011-playlist-indexes' as never }, { $set: { status: 'completed' } },
      );
      await expect(health.ready()).resolves.toEqual({ status: 'ok' });
      expect((await runner.verify(migrationDefinitions.find(({ id }) => id === '014-auth-mfa-indexes')!, {
        targetFingerprint: fingerprint, batchSize: 2,
      })).issueCount).toBe(0);
      expect((await db.collection('mfa_challenges').listIndexes().toArray()).some(index =>
        index.name === 'mfa_challenge_token_unique' && index.unique === true)).toBe(true);
      expect((await db.collection('mfa_challenges').listIndexes().toArray()).some(index =>
        index.name === 'mfa_challenge_expiry' && index.expireAfterSeconds === 0)).toBe(true);
      expect((await db.collection('auth_confirmations').listIndexes().toArray()).some(index =>
        index.name === 'auth_confirmation_expiry' && index.expireAfterSeconds === 0)).toBe(true);
      expect((await db.collection('adminaudit').listIndexes().toArray()).some(index =>
        index.name === 'admin_audit_recent')).toBe(true);
      await db.collection('mfa_challenges').dropIndex('mfa_challenge_expiry');
      await expect(health.ready()).rejects.toMatchObject({ status: 503 });
      await runner.apply(migrationDefinitions.find(({ id }) => id === '014-auth-mfa-indexes')!, {
        targetFingerprint: fingerprint, batchSize: 2,
      });
      await expect(health.ready()).resolves.toEqual({ status: 'ok' });
      expect((await db.collection('comments').listIndexes().toArray()).some(index =>
        index.name === 'comment_author_timeline')).toBe(true);
      expect((await db.collection('tracks').listIndexes().toArray()).some(index =>
        index.name === 'track_owner_timeline')).toBe(true);
      await db.collection('tracks').dropIndex('track_owner_timeline');
      await expect(health.ready()).rejects.toMatchObject({ status: 503 });
      await runner.apply(migrationDefinitions.find(({ id }) => id === '015-activity-indexes')!, {
        targetFingerprint: fingerprint, batchSize: 2,
      });
      await expect(health.ready()).resolves.toEqual({ status: 'ok' });
      await expect(runner.verify(serviceIndexesMigration, {
        targetFingerprint: 'f'.repeat(64), batchSize: 2,
      })).rejects.toThrow(/different target/);
    } finally {
      await healthConnection?.close().catch(() => undefined);
      for (const stagingDir of stagingDirs) await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      for (const filePath of fixturePaths) await unlink(filePath).catch(() => undefined);
      await adminClient.db(databaseName).dropDatabase().catch(() => undefined);
    }
  }, 60_000);

  it('refuses duplicate active identities and missing media without deleting or corrupting rows', async () => {
    const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
    const databaseName = `gurach_test_copy_${suffix}`;
    const db = adminClient.db(databaseName);
    try {
      const fingerprint = createTargetFingerprint(databaseName, serverVersionHello);
      const runner = new MigrationRunner(db);
      const duplicateA = new ObjectId();
      const duplicateB = new ObjectId();
      await db.collection('tracks').insertMany([
        { _id: duplicateA, name: 'Same Name', artist: 'Same Artist', lifecycle: 'active', audio: 'a.mp3' },
        { _id: duplicateB, name: '  same   name ', artist: 'same artist', lifecycle: 'active', audio: 'b.mp3' },
      ]);
      await expect(runner.apply(migrationDefinitions.find(({ id }) => id === '008-track-identity')!, {
        targetFingerprint: fingerprint, batchSize: 10,
      })).rejects.toThrow(/duplicates require operator resolution/);
      expect(await db.collection('tracks').countDocuments()).toBe(2);
      expect(await db.collection('tracks').findOne({ _id: duplicateA })).not.toHaveProperty('nameKey');
      expect(await db.collection('_gurach_migration_journal').countDocuments({ migrationId: '008-track-identity' })).toBe(0);

      const userId = new ObjectId();
      const trackId = new ObjectId();
      await db.collection('users').insertOne({
        _id: userId, username: `missing_${suffix}`, displayName: 'Missing media', role: 'user', disabled: false,
      });
      await db.collection('tracks').insertOne({
        _id: trackId, name: 'Missing cover', artist: 'Artist', lifecycle: 'active', ownerId: userId,
        audio: `${randomUUID()}.mp3`, picture: `${randomUUID()}.jpg`,
      });
      await expect(runner.apply(migrationDefinitions.find(({ id }) => id === '012-controlled-registration')!, {
        targetFingerprint: fingerprint, batchSize: 10,
      })).rejects.toThrow();
      expect(await db.collection('users').findOne({ _id: userId })).not.toHaveProperty('quotaReady');
      expect((await db.collection('_gurach_migration_state').findOne({ _id: '012-controlled-registration' as never }))?.status).toBe('running');
    } finally {
      await adminClient.db(databaseName).dropDatabase().catch(() => undefined);
    }
  }, 30_000);
});
