import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { ObjectId, type Db } from 'mongodb';
import type { Connection } from 'mongoose';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { ApiErrorFilter } from '../src/common/api-error.filter.js';
import { RequestIdMiddleware } from '../src/common/request-id.middleware.js';
import { assertIsolatedTestDatabase } from '../src/common/test-database.js';
import { env } from '../src/common/env.js';
import {
  RATE_LIMIT_COLLECTION,
  SharedThrottlerStorage,
} from '../src/common/shared-throttler.storage.js';
import { UploadAdmissionService } from '../src/file/upload-admission.service.js';
import { UPLOAD_ADMISSION_COLLECTION } from '../src/file/upload-admission-store.js';

assertIsolatedTestDatabase(new URL(process.env.MONGODB_URI!).pathname.slice(1));

const actorIds = [new ObjectId(), new ObjectId()];
const tokens = actorIds.map(() => randomBytes(32).toString('base64url'));
const trackId = new ObjectId();
const proxySecret = randomBytes(32).toString('base64url');
let originalProxySecret: string | undefined;
const originalProxySecrets = env.proxySecrets;
let apps: INestApplication[] = [];
let db: Db;

function signBoundary(ip: string, timestamp = Date.now()): string {
  const identity = `${timestamp}|${ip}`;
  return `${identity}|${createHmac('sha256', proxySecret).update(identity).digest('hex')}`;
}

async function createApp(): Promise<INestApplication> {
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = module.createNestApplication();
  const requestIdMiddleware = new RequestIdMiddleware();
  app.use(requestIdMiddleware.use.bind(requestIdMiddleware));
  app.useGlobalFilters(new ApiErrorFilter());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.init();
  return app;
}

async function clearLimitStorage(): Promise<void> {
  await db.collection(RATE_LIMIT_COLLECTION).deleteMany({});
}

beforeAll(async () => {
  originalProxySecret = env.proxySecret;
  Object.assign(env, { proxySecret, proxySecrets: [proxySecret] });
  apps = [await createApp(), await createApp()];
  db = apps[0].get<Connection>(getConnectionToken()).db as Db;
  await db.collection('users').insertMany(actorIds.map((_id, index) => ({
    _id,
    username: `throttle_${String(_id)}`,
    displayName: `Throttle ${index}`,
    role: 'user',
    disabled: false,
    quotaReady: true,
    quotaEntries: [],
  })));
  await db.collection('sessions').insertMany(actorIds.map((userId, index) => ({
    userId,
    tokenHash: createHash('sha256').update(tokens[index]).digest('hex'),
    expiresAt: new Date(Date.now() + 600_000),
    revokedAt: null,
  })));
  await db.collection('tracks').insertOne({
    _id: trackId,
    name: 'Throttle fixture',
    lifecycle: 'active',
    audio: 'fixture.mp3',
    listens: 0,
  });
}, 30_000);

afterAll(async () => {
  await db.collection(RATE_LIMIT_COLLECTION).deleteMany({});
  await db.collection(UPLOAD_ADMISSION_COLLECTION).deleteMany({});
  await db.collection('tracks').deleteOne({ _id: trackId });
  await db.collection('sessions').deleteMany({ userId: { $in: actorIds } });
  await db.collection('users').deleteMany({ _id: { $in: actorIds } });
  for (const app of apps) await app.close();
  Object.assign(env, { proxySecret: originalProxySecret, proxySecrets: originalProxySecrets });
});

describe('PROD-10 shared throttling', () => {
  it('shares route limits across two app replicas and returns Retry-After', async () => {
    await clearLimitStorage();
    for (let index = 0; index < 5; index += 1) {
      await request(apps[index % 2].getHttpServer())
        .post('/auth/recovery/request')
        .send({ username: 'unknown_throttle_user' })
        .expect(200);
    }
    const limited = await request(apps[1].getHttpServer())
      .post('/auth/recovery/request')
      .send({ username: 'unknown_throttle_user' })
      .expect(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    expect(limited.headers['retry-after']).toMatch(/^\d+$/);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(Number(limited.headers['retry-after'])).toBeLessThanOrEqual(60);
    expect(limited.headers['x-request-id']).toBeTruthy();

    // The shared bucket is durable for another replica, not just the process
    // that observed the over-limit request.
    const stillLimited = await request(apps[0].getHttpServer())
      .post('/auth/recovery/request')
      .send({ username: 'unknown_throttle_user' })
      .expect(429);
    expect(stillLimited.headers['retry-after']).toMatch(/^\d+$/);
  });

  it('keeps account and signed IP buckets separate across shared NAT and replicas', async () => {
    await clearLimitStorage();
    const send = (app: INestApplication, token: string, ip: string, headers: Record<string, string> = {}) =>
      request(app.getHttpServer())
        .post('/auth/recovery/request')
        .set('Authorization', `Bearer ${token}`)
        .set('x-gurach-boundary', signBoundary(ip))
        .set(headers)
        .send({ username: 'unknown_throttle_user' });

    // Same account from two different signed IPs shares one account bucket.
    for (let index = 0; index < 5; index += 1) {
      await send(apps[index % 2], tokens[0], `203.0.113.${index + 10}`).expect(200);
    }
    const accountLimited = await send(apps[1], tokens[0], '203.0.113.99');
    expect(accountLimited.status).toBe(429);
    expect(accountLimited.body.error.code).toBe('RATE_LIMITED');
    expect(Number(accountLimited.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    // A second account behind the same shared NAT address is not blocked by
    // the first account's bucket.
    for (let index = 0; index < 5; index += 1) {
      await send(apps[index % 2], tokens[1], '203.0.113.10').expect(200);
    }
    await send(apps[0], tokens[1], '203.0.113.10').expect(429);

    // Anonymous signed IPs are independent too, and boggled forwarded headers
    // cannot select a bucket.
    await clearLimitStorage();
    const anonymous = (app: INestApplication, ip: string, proof = signBoundary(ip), headers: Record<string, string> = {}) =>
      request(app.getHttpServer())
        .post('/auth/recovery/request')
        .set('x-gurach-boundary', proof)
        .set(headers)
        .send({ username: 'unknown_throttle_user' });
    for (let index = 0; index < 5; index += 1) {
      await anonymous(apps[index % 2], '198.51.100.10').expect(200);
    }
    await anonymous(apps[1], '198.51.100.10').expect(429);
    await anonymous(apps[0], '198.51.100.11').expect(200);

    // Forged and stale proofs fall back to the physical peer bucket instead of
    // poisoning the IP they claim.
    await clearLimitStorage();
    const forged = `${Date.now()}|198.51.100.20|${'0'.repeat(64)}`;
    await anonymous(apps[0], '198.51.100.20', forged, { 'x-forwarded-for': '198.51.100.77' }).expect(200);
    await anonymous(apps[1], '198.51.100.20', signBoundary('198.51.100.20', Date.now() - 60_000)).expect(200);
    for (let index = 0; index < 5; index += 1) {
      await anonymous(apps[index % 2], '198.51.100.20').expect(200);
    }
    await anonymous(apps[0], '198.51.100.20').expect(429);
    // The peer bucket already had two fallback hits; three more reach its limit
    // and the sixth fallback is blocked while a fresh signed IP still works.
    for (let index = 0; index < 3; index += 1) {
      await anonymous(apps[index % 2], '198.51.100.21', forged).expect(200);
    }
    await anonymous(apps[0], '198.51.100.21', forged).expect(429);
    await anonymous(apps[1], '198.51.100.21').expect(200);
  });

  it('shares account login-attempt limits across replicas and signed IPs', async () => {
    await clearLimitStorage();
    for (let index = 0; index < 5; index += 1) {
      await request(apps[index % 2].getHttpServer())
        .post('/auth/login')
        .set('x-gurach-boundary', signBoundary(`192.0.2.${index + 10}`))
        .send({ username: 'shared_login_attempt_user', password: 'wrong-password' })
        .expect(401);
    }
    const limited = await request(apps[1].getHttpServer())
      .post('/auth/login')
      .set('x-gurach-boundary', signBoundary('192.0.2.99'))
      .send({ username: 'SHARED_LOGIN_ATTEMPT_USER', password: 'wrong-password' })
      .expect(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(Number(limited.headers['retry-after'])).toBeLessThanOrEqual(60);
  }, 30_000);

  it('recovers after the window and block expire and handles atomic concurrent hits', async () => {
    const connection = apps[0].get<Connection>(getConnectionToken());
    const storage = new SharedThrottlerStorage(connection);
    const key = `short-${randomUUID()}`;

    const first = await storage.increment(key, 180, 2, 0, 'test');
    const second = await storage.increment(key, 180, 2, 0, 'test');
    const blocked = await storage.increment(key, 180, 2, 0, 'test');
    expect(first).toMatchObject({ totalHits: 1, isBlocked: false });
    expect(second).toMatchObject({ totalHits: 2, isBlocked: false });
    expect(blocked.isBlocked).toBe(true);
    expect(blocked.timeToBlockExpire).toBeGreaterThanOrEqual(1);
    await new Promise((resolve) => setTimeout(resolve, 230));
    const recovered = await storage.increment(key, 180, 2, 0, 'test');
    expect(recovered.isBlocked).toBe(false);
    expect(recovered.totalHits).toBe(1);

    await clearLimitStorage();
    const concurrentKey = `concurrent-${randomUUID()}`;
    const results = await Promise.all(
      Array.from({ length: 8 }, () => storage.increment(concurrentKey, 5_000, 3, 0, 'test')),
    );
    expect(results.filter((result) => !result.isBlocked)).toHaveLength(3);
    expect(results.filter((result) => result.isBlocked)).toHaveLength(5);

    await clearLimitStorage();
    const blockKey = `block-${randomUUID()}`;
    await storage.increment(blockKey, 5_000, 1, 160, 'test');
    const blockedNow = await storage.increment(blockKey, 5_000, 1, 160, 'test');
    expect(blockedNow.isBlocked).toBe(true);
    expect(blockedNow.timeToBlockExpire).toBeGreaterThanOrEqual(1);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const afterBlock = await storage.increment(blockKey, 5_000, 1, 160, 'test');
    expect(afterBlock.isBlocked).toBe(false);
  });

  it('survives limited storage failure and recovers to the shared store', async () => {
    const realCollection = db.collection(RATE_LIMIT_COLLECTION);
    let failing = true;
    const failure = Object.assign(new Error('simulated limiter storage outage'), { code: 'ECONNREFUSED' });
    const fakeConnection = {
      db: {
        collection: () => ({
          createIndex: async (...args: unknown[]) => {
            if (failing) throw failure;
            return (realCollection.createIndex as (...input: unknown[]) => Promise<unknown>)(...args);
          },
          findOneAndUpdate: async (...args: unknown[]) => {
            if (failing) throw failure;
            return (realCollection.findOneAndUpdate as (...input: unknown[]) => Promise<unknown>)(...args);
          },
        }),
      },
    } as unknown as Connection;
    const storage = new SharedThrottlerStorage(fakeConnection);
    try {
      const key = `outage-${randomUUID()}`;
      expect((await storage.increment(key, 5_000, 2, 0, 'test')).isBlocked).toBe(false);
      expect((await storage.increment(key, 5_000, 2, 0, 'test')).isBlocked).toBe(false);
      const localBlocked = await storage.increment(key, 5_000, 2, 0, 'test');
      expect(localBlocked.isBlocked).toBe(true);
      expect(localBlocked.timeToBlockExpire).toBeGreaterThanOrEqual(1);

      // Once shared storage is reachable again, the next call uses MongoDB and
      // starts from the durable shared state (which was empty).
      failing = false;
      const recovered = await storage.increment(key, 5_000, 2, 0, 'test');
      expect(recovered.isBlocked).toBe(false);
      expect(await db.collection(RATE_LIMIT_COLLECTION).countDocuments()).toBeGreaterThan(0);

      // Losing the counter documents itself is also recoverable: the limit is
      // recreated without errors rather than wedging the service.
      await clearLimitStorage();
      const afterLoss = await storage.increment(key, 5_000, 2, 0, 'test');
      expect(afterLoss.isBlocked).toBe(false);
      expect(afterLoss.totalHits).toBe(1);
    } finally {
      storage.onApplicationShutdown();
    }
  });

  it('shares concurrent upload slots across replicas and recovers released slots', async () => {
    await db.collection(UPLOAD_ADMISSION_COLLECTION).deleteMany({});
    const admissions = apps.map((app) => app.get(UploadAdmissionService));
    const first = await admissions[0].reserveForAccount(String(actorIds[0]));
    const second = await admissions[1].reserveForAccount(String(actorIds[1]));
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    // Each process holds one local slot, but the shared limit of two is full.
    const third = await admissions[0].reserveForAccount(String(actorIds[0]));
    expect(third).toBeUndefined();
    try {
      first!.release();
      await first!.releaseShared?.();
      await first!.releaseQuota?.();
      const recovered = await admissions[1].reserveForAccount(String(actorIds[0]));
      expect(recovered).toBeDefined();
      recovered!.release();
      await recovered!.releaseShared?.();
      await recovered!.releaseQuota?.();
      expect(admissions[0].activeCount).toBe(0);
      expect(admissions[1].activeCount).toBe(1);
    } finally {
      second!.release();
      await second!.releaseShared?.();
      await second!.releaseQuota?.();
    }
    expect(admissions[0].activeCount).toBe(0);
    expect(admissions[1].activeCount).toBe(0);
    expect(await db.collection<{ _id: string; leases: unknown[] }>(UPLOAD_ADMISSION_COLLECTION)
      .findOne({ _id: 'global' })).toMatchObject({ leases: [] });
  });

  it('limits static GET/HEAD/Range requests through the shared store and returns Retry-After', async () => {
    await clearLimitStorage();
    const throttle = env.throttle as unknown as { limit: number };
    const previousLimit = throttle.limit;
    throttle.limit = 3;
    try {
      for (const method of ['get', 'head', 'get'] as const) {
        await request(apps[0].getHttpServer())[method]('/static/audio/missing.mp3')
          .set('Range', 'bytes=0-1')
          .expect(404);
      }
      const limited = await request(apps[1].getHttpServer())
        .get('/static/audio/missing.mp3')
        .set('Range', 'bytes=0-1')
        .expect(429);
      expect(limited.headers['retry-after']).toMatch(/^\d+$/);
      expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
      expect(limited.body.error.code).toBe('RATE_LIMITED');
    } finally {
      throttle.limit = previousLimit;
      await clearLimitStorage();
    }
  });

  it('keeps internal health endpoints free of shared Mongo throttling and auth', async () => {
    await clearLimitStorage();
    const incrementSpy = vi.spyOn(SharedThrottlerStorage.prototype, 'increment');
    try {
      incrementSpy.mockClear();
      const liveStarted = performance.now();
      await request(apps[0].getHttpServer())
        .get('/health/live')
        .set('Authorization', `Bearer ${'x'.repeat(43)}`)
        .expect(200, { status: 'ok' });
      expect(performance.now() - liveStarted).toBeLessThan(500);
      await request(apps[0].getHttpServer()).get('/health/ready').expect(200, { status: 'ok' });
      expect(incrementSpy).not.toHaveBeenCalled();

      // Authentication still applies to normal routes; throttling still runs there.
      await request(apps[0].getHttpServer()).get('/auth/me').expect(401);
      incrementSpy.mockClear();
      await request(apps[0].getHttpServer())
        .post('/auth/recovery/request')
        .set('x-gurach-boundary', signBoundary('203.0.113.150'))
        .send({ username: 'unknown_throttle_user' })
        .expect(200);
      expect(incrementSpy).toHaveBeenCalledTimes(1);
    } finally {
      incrementSpy.mockRestore();
      await clearLimitStorage();
    }
  });

  it('serves liveness immediately while Mongo is down and readiness fails closed without throttler', async () => {
    const app = await createApp();
    const incrementSpy = vi.spyOn(SharedThrottlerStorage.prototype, 'increment');
    try {
      const connection = app.get<Connection>(getConnectionToken());
      await connection.close();
      incrementSpy.mockClear();

      const liveStarted = performance.now();
      await request(app.getHttpServer())
        .get('/health/live')
        .set('Authorization', `Bearer ${'y'.repeat(43)}`)
        .timeout(1_000)
        .expect(200, { status: 'ok' });
      expect(performance.now() - liveStarted).toBeLessThan(500);

      const ready = await request(app.getHttpServer())
        .get('/health/ready')
        .timeout(15_000);
      expect(ready.status).toBe(503);
      expect(incrementSpy).not.toHaveBeenCalled();
    } finally {
      incrementSpy.mockRestore();
      await app.close();
    }
  });

  it('allows normal listening and background status polling under the limits', async () => {
    await clearLimitStorage();
    const app = apps[0];
    for (let index = 0; index < 3; index += 1) {
      await request(app.getHttpServer()).get('/tracks?count=1').expect(200);
      await request(app.getHttpServer())
        .post(`/tracks/${String(trackId)}/listen`)
        .expect(201);
      await request(app.getHttpServer())
        .get(`/tracks/uploads/${randomUUID()}`)
        .set('Authorization', `Bearer ${tokens[0]}`)
        .expect(404);
    }
  });
});
