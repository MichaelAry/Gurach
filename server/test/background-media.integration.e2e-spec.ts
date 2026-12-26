import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types, type Connection, type Model } from 'mongoose';
import type { Db } from 'mongodb';
import sharp from 'sharp';
import rawRequest from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { assertIsolatedTestDatabase } from '../src/common/test-database.js';
import { ApiErrorFilter } from '../src/common/api-error.filter.js';
import { RequestIdMiddleware } from '../src/common/request-id.middleware.js';
import { env } from '../src/common/env.js';
import { UPLOAD_RESERVE_BYTES } from '../src/file/account-quota.js';
import { FileService, FileType } from '../src/file/file.service.js';
import { MediaValidatorService } from '../src/file/media-validator.service.js';
import { StagingService } from '../src/file/staging.service.js';
import { MaintenanceService } from '../src/maintenance/maintenance.service.js';
import { MAX_UPLOAD_ATTEMPTS } from '../src/maintenance/media-operation-constants.js';
import { CacheEvent, type CacheEventDocument } from '../src/maintenance/schemas/cache-event.schema.js';
import { MediaOperation, type MediaOperationDocument } from '../src/maintenance/schemas/media-operation.schema.js';
import { Comment, type CommentDocument } from '../src/comment/schemas/comment.schema.js';
import { Track, type TrackDocument } from '../src/track/schemas/track.schema.js';
import { TrackUploadJobsService } from '../src/track/track-upload-jobs.service.js';
import {
  applyOperationRetry,
  collectOperationsReport,
  planOperationRetry,
} from '../src/scripts/lib/operations-report.js';

const mongoUri = process.env.MONGODB_URI;
if (!mongoUri) throw new Error('MONGODB_URI is required for integration tests');
const databaseName = new URL(mongoUri).pathname.slice(1);
assertIsolatedTestDatabase(databaseName);
const run = promisify(execFile);

describe('durable background media operations (Mongo integration)', () => {
  let app: INestApplication;
  let connection: Connection;
  let db: Db;
  let temporaryRoot: string;
  let audioFixture: string;
  let pictureFixture: string;
  let tracks: Model<TrackDocument>;
  let comments: Model<CommentDocument>;
  let operations: Model<MediaOperationDocument>;
  let events: Model<CacheEventDocument>;
  let fileService: FileService;
  let stagingService: StagingService;
  let mediaValidator: MediaValidatorService;
  let uploadJobs: TrackUploadJobsService;
  const owners: { id: Types.ObjectId; token: string }[] = [];
  const callbackRequests: { url: string; body: string }[] = [];
  let nextCallbackResponse: Response | Error | undefined;
  let fetchMock: ReturnType<typeof vi.fn>;

  const fetchResponse = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (typeof init?.body === 'string') callbackRequests.push({ url, body: init.body });
    const response = nextCallbackResponse;
    nextCallbackResponse = undefined;
    if (response instanceof Error) throw response;
    return response ?? new Response(null, { status: 202 });
  };

  const makeWorker = () => new MaintenanceService(
    tracks, comments, operations, events, connection, fileService, stagingService, uploadJobs,
  );

  const getOperation = (operationId: string) => db.collection('mediaoperations').findOne({ operationId });

  const getQuota = async (ownerId: Types.ObjectId) =>
    db.collection('users').findOne({ _id: ownerId }) as Promise<{
      quotaEntries?: { operationId: string; bytes: number; state: string; trackId?: Types.ObjectId }[];
    } | null>;

  async function createOwner() {
    const id = new Types.ObjectId();
    const token = randomBytes(32).toString('base64url');
    await db.collection('users').insertOne({
      _id: id, username: `bg_${id.toHexString()}`, displayName: 'Background Tester', role: 'user',
      disabled: false, quotaReady: true, quotaEntries: [],
    });
    await db.collection('sessions').insertOne({
      userId: id, tokenHash: createHash('sha256').update(token).digest('hex'),
      expiresAt: new Date(Date.now() + 600_000), revokedAt: null,
    });
    const owner = { id, token };
    owners.push(owner);
    return owner;
  }

  const auth = (owner: { token: string }) =>
    rawRequest.agent(app.getHttpServer()).set('Authorization', `Bearer ${owner.token}`);

  async function uploadBackground(owner: { token: string }, name: string) {
    const response = await auth(owner)
      .post('/tracks/uploads')
      .field('name', name)
      .field('artist', 'Background Artist')
      .field('text', 'private lyrics must stay private')
      .attach('audio', audioFixture, { filename: 'song.mp3' })
      .attach('picture', pictureFixture, { filename: 'cover.png' })
      .expect(202);
    return response.body as { operationId: string; trackId: string; status: string };
  }

  beforeAll(async () => {
    fetchMock = vi.fn(fetchResponse);
    vi.stubGlobal('fetch', fetchMock);
    temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'gurach-background-e2e-'));
    audioFixture = path.join(temporaryRoot, 'audio.mp3');
    pictureFixture = path.join(temporaryRoot, 'picture.png');
    await run(env.ffmpegPath, [
      '-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.25',
      '-c:a', 'libmp3lame', audioFixture,
    ], { timeout: 15_000 });
    await sharp({ create: { width: 8, height: 8, channels: 3, background: '#269ac7' } }).png().toFile(pictureFixture);

    const { AppModule } = await import('../src/app.module.js');
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    const requestIdMiddleware = new RequestIdMiddleware();
    app.use(requestIdMiddleware.use.bind(requestIdMiddleware));
    app.useGlobalFilters(new ApiErrorFilter());
    app.useGlobalPipes(new ValidationPipe({
      whitelist: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
    }));
    await app.init();
    connection = app.get(getConnectionToken());
    db = connection.db as Db;
    tracks = app.get(getModelToken(Track.name));
    comments = app.get(getModelToken(Comment.name));
    operations = app.get(getModelToken(MediaOperation.name));
    events = app.get(getModelToken(CacheEvent.name));
    fileService = app.get(FileService);
    stagingService = app.get(StagingService);
    mediaValidator = app.get(MediaValidatorService);
    uploadJobs = app.get(TrackUploadJobsService);
    await Promise.all([tracks.createIndexes(), operations.createIndexes(), events.createIndexes()]);
  }, 45_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    nextCallbackResponse = undefined;
    callbackRequests.splice(0);
    for (const owner of owners.splice(0)) {
      const ownOperations = await db.collection('mediaoperations').find({ ownerId: owner.id }).toArray();
      const ownTracks = await db.collection('tracks').find({ ownerId: owner.id }).toArray();
      const keys = new Set<string>();
      for (const operation of ownOperations) {
        if (typeof operation.audioKey === 'string') keys.add(`audio:${operation.audioKey}`);
        if (typeof operation.pictureKey === 'string') keys.add(`picture:${operation.pictureKey}`);
        if (typeof operation.operationId === 'string') {
          await stagingService.removeOperation(operation.operationId).catch(() => undefined);
        }
      }
      for (const track of ownTracks) {
        if (typeof track.audio === 'string') keys.add(`audio:${track.audio}`);
        if (typeof track.picture === 'string') keys.add(`picture:${track.picture}`);
      }
      for (const entry of keys) {
        const [kind, name] = entry.split(':') as ['audio' | 'picture', string];
        await fileService.removeFile(name, kind === 'audio' ? FileType.AUDIO : FileType.PICTURE).catch(() => undefined);
      }
      const trackIds = [
        ...ownTracks.map((track) => track._id as Types.ObjectId),
        ...ownOperations.map((operation) => operation.trackId as Types.ObjectId).filter(Boolean),
      ];
      if (trackIds.length) {
        await db.collection('cacheevents').deleteMany({ trackId: { $in: trackIds } }).catch(() => undefined);
        await db.collection('comments').deleteMany({ track_id: { $in: trackIds } }).catch(() => undefined);
        await db.collection('trackreports').deleteMany({ trackId: { $in: trackIds } }).catch(() => undefined);
      }
      await db.collection('mediaoperations').deleteMany({ ownerId: owner.id }).catch(() => undefined);
      await db.collection('tracks').deleteMany({ ownerId: owner.id }).catch(() => undefined);
      await db.collection('sessions').deleteMany({ userId: owner.id }).catch(() => undefined);
      await db.collection('users').deleteOne({ _id: owner.id }).catch(() => undefined);
    }
  });

  afterAll(async () => {
    await app?.close();
    vi.unstubAllGlobals();
    if (temporaryRoot) await rm(temporaryRoot, { recursive: true, force: true });
  });

  it('recovers a durable 202 upload after a stopped process and reports wait and processing time separately', async () => {
    const owner = await createOwner();
    const name = `Background ${randomUUID()}`;
    const accepted = await uploadBackground(owner, name);
    const operationId = accepted.operationId;
    let operation = await getOperation(operationId);
    expect(operation).toMatchObject({
      state: 'queued', attempts: 0, audioKey: expect.any(String), pictureKey: expect.any(String),
    });
    expect(operation?.upload).toMatchObject({ name, audioName: 'song.mp3', pictureName: 'cover.png' });
    expect(operation?.startedAt).toBeUndefined();
    expect(operation?.completedAt).toBeUndefined();
    await auth(owner).get(`/tracks/uploads/${operationId}`).expect(200)
      .expect((response) => expect(response.body.status).toBe('queued'));
    await auth(owner).get(`/tracks/${accepted.trackId}`).expect(404);
    expect((await getQuota(owner.id))?.quotaEntries).toEqual([
      expect.objectContaining({ operationId, state: 'reserved', bytes: UPLOAD_RESERVE_BYTES }),
    ]);
    await db.collection('mediaoperations').updateOne(
      { operationId }, { $set: { createdAt: new Date(Date.now() - 5_000) } },
    );

    const worker = makeWorker();
    const first = await worker.runOnce(1);
    expect(first).toMatchObject({ claimed: 1, completed: 1, retried: 0 });
    operation = await getOperation(operationId);
    expect(operation).toMatchObject({ state: 'done', result: 'published', attempts: 1 });
    expect(operation?.startedAt).toBeInstanceOf(Date);
    expect(operation?.completedAt).toBeInstanceOf(Date);
    expect((operation!.startedAt as Date).getTime()).toBeGreaterThanOrEqual((operation!.createdAt as Date).getTime());
    expect((operation!.completedAt as Date).getTime()).toBeGreaterThanOrEqual((operation!.startedAt as Date).getTime());
    await auth(owner).get(`/tracks/uploads/${operationId}`).expect(200)
      .expect((response) => expect(response.body.status).toBe('published'));
    await auth(owner).get(`/tracks/${accepted.trackId}`).expect(200)
      .expect((response) => expect(response.body.name).toBe(name));
    expect(await db.collection('tracks').countDocuments({ ownerId: owner.id, name })).toBe(1);
    expect(await db.collection('cacheevents').countDocuments({
      trackId: new Types.ObjectId(accepted.trackId), type: 'track.activated',
    })).toBe(1);
    const quotaAfter = await getQuota(owner.id);
    expect(quotaAfter?.quotaEntries).toHaveLength(1);
    expect(quotaAfter?.quotaEntries?.[0]).toMatchObject({
      operationId, state: 'committed', trackId: new Types.ObjectId(accepted.trackId),
    });
    expect(quotaAfter?.quotaEntries?.[0]?.bytes).toBeGreaterThan(0);
    expect(quotaAfter!.quotaEntries![0]!.bytes).toBeLessThanOrEqual(UPLOAD_RESERVE_BYTES);

    const report = await collectOperationsReport(db, databaseName, 'f'.repeat(64));
    const summary = report.operations.find((item) => item.operationId === operationId);
    expect(summary?.waitMs).toBeGreaterThanOrEqual(4_000);
    expect(summary?.processingMs).toBeGreaterThanOrEqual(0);
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(name);
    expect(serialized).not.toContain('private lyrics');
    expect(serialized).not.toContain(owner.token);

    expect((await worker.runOnce(1)).claimed).toBe(0);
    expect(await db.collection('tracks').countDocuments({ ownerId: owner.id, name })).toBe(1);
    expect(await db.collection('cacheevents').countDocuments({
      trackId: new Types.ObjectId(accepted.trackId),
    })).toBe(1);

    await auth(owner).delete(`/tracks/${accepted.trackId}`).expect(202);
    const deleted = await worker.runOnce(1);
    expect(deleted.claimed).toBeGreaterThanOrEqual(1);
    expect(await db.collection('tracks').findOne({ _id: new Types.ObjectId(accepted.trackId) }))
      .toMatchObject({ lifecycle: 'deleted' });
    expect((await getQuota(owner.id))?.quotaEntries ?? []).toEqual([]);
    await expect(stat(stagingService.resolveOperationPath(operationId))).rejects.toMatchObject({ code: 'ENOENT' });
  }, 45_000);

  it('resumes idempotently after one file was published and the activation transaction failed', async () => {
    const owner = await createOwner();
    const accepted = await uploadBackground(owner, `Retry ${randomUUID()}`);
    const operationId = accepted.operationId;
    const operation = await getOperation(operationId);
    const operationPath = stagingService.resolveOperationPath(operationId);
    const publicAudio = fileService.resolveStoredPath(operation!.audioKey, FileType.AUDIO);
    const worker = makeWorker();

    const originalPublish = fileService.publishStagedFile.bind(fileService);
    let publishCalls = 0;
    const publishSpy = vi.spyOn(fileService, 'publishStagedFile').mockImplementation(async (...args) => {
      publishCalls += 1;
      if (publishCalls === 2) throw Object.assign(new Error('simulated crash after first file'), { code: 'EIO' });
      return originalPublish(...args);
    });
    const first = await worker.runOnce(1);
    publishSpy.mockRestore();
    expect(first).toMatchObject({ claimed: 1, completed: 0, retried: 1 });
    let current = await getOperation(operationId);
    expect(current).toMatchObject({ state: 'queued', attempts: 1, lastErrorCode: 'EIO' });
    expect(await db.collection('tracks').countDocuments({ ownerId: owner.id })).toBe(0);
    expect(await db.collection('cacheevents').countDocuments({
      trackId: new Types.ObjectId(accepted.trackId),
    })).toBe(0);
    expect((await getQuota(owner.id))?.quotaEntries).toEqual([
      expect.objectContaining({ operationId, state: 'reserved' }),
    ]);
    await expect(stat(publicAudio)).resolves.toBeDefined();

    const createEvent = vi.spyOn(events, 'create').mockRejectedValueOnce(new Error('simulated crash before activation'));
    await db.collection('mediaoperations').updateOne(
      { operationId }, { $set: { nextAttemptAt: new Date(0) } },
    );
    const second = await worker.runOnce(1);
    createEvent.mockRestore();
    expect(second).toMatchObject({ claimed: 1, completed: 0, retried: 1 });
    current = await getOperation(operationId);
    expect(current).toMatchObject({ state: 'queued', attempts: 2 });
    expect(await db.collection('tracks').countDocuments({ ownerId: owner.id })).toBe(0);
    expect(await db.collection('cacheevents').countDocuments({
      trackId: new Types.ObjectId(accepted.trackId),
    })).toBe(0);
    expect((await getQuota(owner.id))?.quotaEntries).toEqual([
      expect.objectContaining({ operationId, state: 'reserved' }),
    ]);
    await expect(stat(publicAudio)).resolves.toBeDefined();

    await db.collection('mediaoperations').updateOne(
      { operationId }, { $set: { nextAttemptAt: new Date(0) } },
    );
    const third = await worker.runOnce(1);
    expect(third).toMatchObject({ claimed: 1, completed: 1 });
    current = await getOperation(operationId);
    expect(current).toMatchObject({ state: 'done', result: 'published', attempts: 3 });
    expect(await db.collection('tracks').countDocuments({ ownerId: owner.id })).toBe(1);
    expect(await db.collection('cacheevents').countDocuments({
      trackId: new Types.ObjectId(accepted.trackId), type: 'track.activated',
    })).toBe(1);
    expect((await getQuota(owner.id))?.quotaEntries).toEqual([
      expect.objectContaining({ operationId, state: 'committed' }),
    ]);
    const entries = await readdir(operationPath);
    expect(entries.filter((name) => name.endsWith('.mp3'))).toEqual([]);
  }, 60_000);

  it('fences a stale worker after lease loss and allows one recovery worker to publish', async () => {
    const owner = await createOwner();
    const accepted = await uploadBackground(owner, `Lease ${randomUUID()}`);
    const operationId = accepted.operationId;
    let releaseValidation!: () => void;
    let enterValidation!: () => void;
    const validationGate = new Promise<void>((resolve) => { releaseValidation = resolve; });
    const validationStarted = new Promise<void>((resolve) => { enterValidation = resolve; });
    const originalValidate = mediaValidator.validateAudio.bind(mediaValidator);
    let paused = false;
    vi.spyOn(mediaValidator, 'validateAudio').mockImplementation(async (...args) => {
      if (!paused) {
        paused = true;
        enterValidation();
        await validationGate;
      }
      return originalValidate(...args);
    });

    const workerA = makeWorker();
    const workerB = makeWorker();
    const runA = workerA.runOnce(1);
    await validationStarted;
    const processing = await getOperation(operationId);
    expect(processing).toMatchObject({ state: 'processing', attempts: 1 });
    expect(processing?.leaseToken).toBeTypeOf('string');
    await db.collection('mediaoperations').updateOne({ operationId }, {
      $set: { leaseToken: 'replacement-worker', leaseUntil: new Date(Date.now() + 30_000) },
    });
    const competitor = await workerB.runOnce(1);
    expect(competitor.claimed).toBe(0);
    releaseValidation();
    const staleResult = await runA;
    expect(staleResult).toMatchObject({ claimed: 1, completed: 0, retried: 1 });
    expect(await db.collection('tracks').countDocuments({ ownerId: owner.id })).toBe(0);
    expect(await db.collection('cacheevents').countDocuments({
      trackId: new Types.ObjectId(accepted.trackId),
    })).toBe(0);
    expect((await getQuota(owner.id))?.quotaEntries).toEqual([
      expect.objectContaining({ operationId, state: 'reserved' }),
    ]);

    await db.collection('mediaoperations').updateOne({ operationId }, {
      $set: { leaseUntil: new Date(Date.now() - 1_000), nextAttemptAt: new Date(0) },
    });
    const recovered = await workerB.runOnce(1);
    expect(recovered).toMatchObject({ claimed: 1, completed: 1 });
    expect((await getOperation(operationId))?.attempts).toBe(2);
    expect(await db.collection('tracks').countDocuments({ ownerId: owner.id })).toBe(1);
    expect(await db.collection('cacheevents').countDocuments({
      trackId: new Types.ObjectId(accepted.trackId), type: 'track.activated',
    })).toBe(1);
    expect((await getQuota(owner.id))?.quotaEntries).toEqual([
      expect.objectContaining({ operationId, state: 'committed' }),
    ]);
  }, 45_000);

  it('expires an abandoned quota hold and releases all reserved space during cleanup', async () => {
    const owner = await createOwner();
    const accepted = await uploadBackground(owner, `Quota ${randomUUID()}`);
    const operationId = accepted.operationId;
    await db.collection('users').updateOne(
      { _id: owner.id, 'quotaEntries.operationId': operationId },
      { $set: { 'quotaEntries.$.expiresAt': new Date(Date.now() - 1_000) } },
    );
    const result = await makeWorker().runOnce(1);
    expect(result).toMatchObject({ claimed: 1, completed: 1 });
    expect(await getOperation(operationId)).toMatchObject({
      state: 'done', result: 'failed', lastErrorCode: 'quota_expired',
      completedAt: expect.any(Date),
    });
    expect(await db.collection('tracks').countDocuments({ ownerId: owner.id })).toBe(0);
    expect(await db.collection('cacheevents').countDocuments({
      trackId: new Types.ObjectId(accepted.trackId),
    })).toBe(0);
    expect((await getQuota(owner.id))?.quotaEntries ?? []).toEqual([]);
    await expect(stat(stagingService.resolveOperationPath(operationId))).rejects.toMatchObject({ code: 'ENOENT' });
  }, 45_000);

  it('moves an upload to failed cleanup after the retry limit and releases quota', async () => {
    const owner = await createOwner();
    const accepted = await uploadBackground(owner, `Exhaust ${randomUUID()}`);
    const operationId = accepted.operationId;
    const worker = makeWorker();
    const publish = vi.spyOn(fileService, 'publishStagedFile')
      .mockRejectedValue(Object.assign(new Error('simulated disk full'), { code: 'ENOSPC' }));
    try {
      for (let attempt = 1; attempt <= MAX_UPLOAD_ATTEMPTS; attempt += 1) {
        await db.collection('mediaoperations').updateOne(
          { operationId }, { $set: { nextAttemptAt: new Date(0) } },
        );
        const result = await worker.runOnce(1);
        expect(result).toMatchObject({ claimed: 1, completed: 0, retried: 1 });
        const current = await getOperation(operationId);
        expect(current).toMatchObject({ attempts: attempt, lastErrorCode: 'ENOSPC' });
        if (attempt < MAX_UPLOAD_ATTEMPTS) expect(current).toMatchObject({ state: 'queued' });
        else expect(current).toMatchObject({ state: 'cleanup', result: 'failed' });
      }
      await db.collection('mediaoperations').updateOne(
        { operationId }, { $set: { nextAttemptAt: new Date(0) } },
      );
      const cleanup = await worker.runOnce(1);
      expect(cleanup).toMatchObject({ claimed: 1, completed: 1 });
      expect(await getOperation(operationId)).toMatchObject({
        state: 'done', result: 'failed', lastErrorCode: 'ENOSPC',
        attempts: MAX_UPLOAD_ATTEMPTS + 1, completedAt: expect.any(Date),
      });
      expect((await getQuota(owner.id))?.quotaEntries ?? []).toEqual([]);
      expect(await db.collection('tracks').countDocuments({ ownerId: owner.id })).toBe(0);
      expect(await db.collection('cacheevents').countDocuments({
        trackId: new Types.ObjectId(accepted.trackId),
      })).toBe(0);
      await expect(stat(stagingService.resolveOperationPath(operationId))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      publish.mockRestore();
    }
  }, 60_000);

  it('retries activation cache delivery without duplicating the track, event or quota', async () => {
    const owner = await createOwner();
    const accepted = await uploadBackground(owner, `Event ${randomUUID()}`);
    const operationId = accepted.operationId;
    const worker = makeWorker();
    const eventId = `${operationId}:activated`;
    nextCallbackResponse = new Response('unavailable', { status: 503 });
    const failed = await worker.runOnce(1);
    expect(failed).toMatchObject({ completed: 1, eventsRetried: 1 });
    expect(await db.collection('cacheevents').findOne({ eventId }))
      .toMatchObject({ state: 'pending', attempts: 1, lastErrorCode: 'CACHE_CALLBACK_503' });
    await db.collection('cacheevents').updateOne(
      { eventId },
      { $set: { nextAttemptAt: new Date(0), 'deliveries.$[].nextAttemptAt': new Date(0) } },
    );

    const other = makeWorker();
    const [first, second] = await Promise.all([worker.runOnce(1), other.runOnce(1)]);
    expect(first.eventsClaimed + second.eventsClaimed).toBe(1);
    expect(first.eventsDelivered + second.eventsDelivered).toBe(1);
    expect(await db.collection('cacheevents').findOne({ eventId }))
      .toMatchObject({ state: 'delivered', attempts: 2 });
    const eventCalls = fetchMock.mock.calls.filter(([, init]) => {
      if (typeof init?.body !== 'string') return false;
      return JSON.parse(init.body).eventId === eventId;
    });
    expect(eventCalls).toHaveLength(2);
    expect(await db.collection('tracks').countDocuments({ ownerId: owner.id })).toBe(1);
    expect((await getQuota(owner.id))?.quotaEntries).toHaveLength(1);
    expect((await getQuota(owner.id))?.quotaEntries?.[0]?.state).toBe('committed');
  }, 45_000);

  it('reports stuck operations and safely requeues only inactive non-terminal work', async () => {
    const now = new Date();
    const ids = {
      stuck: randomUUID(), cleanup: randomUUID(), done: randomUUID(), active: randomUUID(),
    };
    const trackIds = {
      stuck: new Types.ObjectId(), cleanup: new Types.ObjectId(), done: new Types.ObjectId(), active: new Types.ObjectId(),
    };
    await db.collection('mediaoperations').insertMany([
      {
        operationId: ids.stuck, kind: 'upload', trackId: trackIds.stuck, state: 'processing',
        attempts: MAX_UPLOAD_ATTEMPTS, leaseOwner: 'dead-worker', leaseToken: 'stale-token',
        leaseUntil: new Date(now.getTime() - 1_000), nextAttemptAt: new Date(now.getTime() - 10 * 60_000),
        createdAt: new Date(now.getTime() - 60_000), startedAt: new Date(now.getTime() - 50_000), updatedAt: now,
        upload: { name: 'private title', audioName: 'a.mp3', pictureName: 'p.png', audioSize: 1, pictureSize: 1 },
      },
      {
        operationId: ids.cleanup, kind: 'upload', trackId: trackIds.cleanup, state: 'cleanup', result: 'failed',
        lastErrorCode: 'EIO', attempts: MAX_UPLOAD_ATTEMPTS + 2,
        nextAttemptAt: new Date(now.getTime() - 10 * 60_000), createdAt: new Date(now.getTime() - 120_000),
        startedAt: new Date(now.getTime() - 100_000), updatedAt: now,
      },
      {
        operationId: ids.done, kind: 'delete', trackId: trackIds.done, state: 'done', result: 'failed',
        attempts: 1, nextAttemptAt: now, createdAt: new Date(now.getTime() - 10_000),
        startedAt: new Date(now.getTime() - 9_000), completedAt: new Date(now.getTime() - 5_000), updatedAt: now,
      },
      {
        operationId: ids.active, kind: 'upload', trackId: trackIds.active, state: 'processing',
        attempts: 1, leaseOwner: 'live-worker', leaseToken: 'active-token',
        leaseUntil: new Date(now.getTime() + 30_000), nextAttemptAt: now, createdAt: now, updatedAt: now,
      },
    ]);
    try {
      const report = await collectOperationsReport(db, databaseName, 'f'.repeat(64), now);
      const serialized = JSON.stringify(report);
      expect(serialized).not.toContain('private title');
      expect(serialized).not.toContain('stale-token');
      expect(serialized).not.toContain('active-token');
      expect(report.stuck.map((item) => item.operationId)).toEqual(expect.arrayContaining([ids.stuck, ids.cleanup]));
      const stuck = report.stuck.find((item) => item.operationId === ids.stuck);
      expect(stuck?.stuckReasons).toEqual(expect.arrayContaining([
        'attempts_exhausted', 'expired_lease_due', 'overdue',
      ]));
      const cleanup = report.stuck.find((item) => item.operationId === ids.cleanup);
      expect(cleanup?.stuckReasons).toEqual(expect.arrayContaining(['overdue', 'cleanup_retrying']));

      expect(await planOperationRetry(db, ids.active, now)).toMatchObject({
        eligible: false, reason: 'active_lease',
      });
      expect(await planOperationRetry(db, ids.done, now)).toMatchObject({
        eligible: false, reason: 'terminal',
      });
      expect(await planOperationRetry(db, ids.stuck, now)).toMatchObject({
        eligible: true, reason: 'eligible', action: 'requeue',
      });
      expect(await planOperationRetry(db, ids.cleanup, now)).toMatchObject({
        eligible: true, reason: 'eligible', action: 'retry_cleanup',
      });
      expect((await applyOperationRetry(db, ids.active, now)).updated).toBe(false);
      expect((await applyOperationRetry(db, ids.done, now)).updated).toBe(false);
      const requeued = await applyOperationRetry(db, ids.stuck, new Date(now.getTime() + 1_000));
      expect(requeued.updated).toBe(true);
      const updated = await getOperation(ids.stuck);
      expect(updated?.leaseToken).toBeUndefined();
      expect(updated?.leaseOwner).toBeUndefined();
      expect(updated?.attempts).toBe(MAX_UPLOAD_ATTEMPTS);
      expect(updated?.nextAttemptAt instanceof Date && updated.nextAttemptAt.getTime() === new Date(now.getTime() + 1_000).getTime()).toBe(true);
      const retriedCleanup = await applyOperationRetry(db, ids.cleanup, now);
      expect(retriedCleanup.updated).toBe(true);
      expect((await getOperation(ids.cleanup))?.completedAt).toBeUndefined();
    } finally {
      await db.collection('mediaoperations').deleteMany({ operationId: { $in: Object.values(ids) } });
    }
  });
});
