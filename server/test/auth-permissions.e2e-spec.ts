import { afterAll, beforeAll, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { ObjectId, type Db } from 'mongodb';
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { ApiErrorFilter } from '../src/common/api-error.filter.js';
import { AppModule } from '../src/app.module.js';
import { assertIsolatedTestDatabase } from '../src/common/test-database.js';

assertIsolatedTestDatabase(new URL(process.env.MONGODB_URI!).pathname.slice(1));
let app: INestApplication;
let db: Db;
const actors = ['user', 'user', 'admin'].map((role) => ({ id: new ObjectId(), role, token: randomBytes(32).toString('base64url') }));
const trackId = new ObjectId();
const legacyId = new ObjectId();
let commentId: string;
async function adminConfirmation(): Promise<{ 'x-gurach-confirm': string }> {
  const token = randomBytes(32).toString('base64url');
  await db.collection('auth_confirmations').insertOne({
    tokenHash: createHash('sha256').update(token).digest('hex'),
    userId: actors[2].id,
    sessionTokenHash: createHash('sha256').update(actors[2].token).digest('hex'),
    role: 'admin',
    expiresAt: new Date(Date.now() + 60000),
  });
  return { 'x-gurach-confirm': token };
}
beforeAll(async () => {
  app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
  app.useGlobalFilters(new ApiErrorFilter());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.init();
  db = app.get(getConnectionToken()).db;
  for (const actor of actors) {
    await db.collection('users').insertOne({ _id: actor.id, username: `permission_${String(actor.id)}`, displayName: 'Trusted identity', role: actor.role, disabled: false, mfaEnabled: actor.role === 'admin' });
    await db.collection('sessions').insertOne({ userId: actor.id, tokenHash: createHash('sha256').update(actor.token).digest('hex'), expiresAt: new Date(Date.now() + 600000), revokedAt: null });
  }
  await db.collection('tracks').insertMany([
    { _id: trackId, name: 'owned', lifecycle: 'active', ownerId: actors[0].id, audio: 'fixture.mp3' },
    { _id: legacyId, name: 'legacy', lifecycle: 'active' },
  ]);
  await db.collection('queues').createIndex({ userId: 1 }, { unique: true, name: 'queue_user_unique' });
});
afterAll(async () => {
  await db.collection('auth_confirmations').deleteMany({ userId: { $in: actors.map((a) => a.id) } });
  await db.collection('adminaudit').deleteMany({ actorId: { $in: actors.map((a) => String(a.id)) } });
  await db.collection('queues').deleteMany({ userId: { $in: actors.map((a) => a.id) } });
  await db.collection('users').deleteMany({ _id: { $in: actors.map((a) => a.id) } });
  await db.collection('sessions').deleteMany({ userId: { $in: actors.map((a) => a.id) } });
  await db.collection('comments').deleteMany({ track_id: { $in: [trackId, legacyId] } });
  await db.collection('tracks').deleteMany({ _id: { $in: [trackId, legacyId] } });
  await app.close();
});

it('keeps reads public and rejects forged identity before upload interception', async () => {
  await request(app.getHttpServer()).get(`/tracks/${String(trackId)}`).expect(200);
  await request(app.getHttpServer()).post('/tracks').set('x-user-id', String(actors[2].id)).expect(401);
  await request(app.getHttpServer()).post(`/tracks/${String(trackId)}/comments`).send({ text: 'anonymous' }).expect(401);
});
it.each([-1, 0, 1, 2])('checks public reads/listen and comment mutations for actor %s', async (index) => {
  const call = (method: 'get' | 'post' | 'delete', url: string) => {
    const pending = request(app.getHttpServer())[method](url);
    return index < 0 ? pending : pending.auth(actors[index].token, { type: 'bearer' });
  };
  for (const url of ['/tracks', '/tracks/search?query=owned', `/tracks/${String(trackId)}`, `/tracks/${String(trackId)}/comments`]) {
    const response = await call('get', url).expect(200);
    if (url === `/tracks/${String(trackId)}`) {
      expect(response.body).toMatchObject({ _id: String(trackId), ownerId: String(actors[0].id), name: 'owned' });
    }
  }
  await call('post', `/tracks/${String(trackId)}/listen`).expect(201);
  const created = await call('post', `/tracks/${String(trackId)}/comments`).send({ text: 'Matrix comment' }).expect(index < 0 ? 401 : 201);
  if (index >= 0) {
    if (index === 2) await request(app.getHttpServer()).delete(`/comments/${created.body._id}`).set(await adminConfirmation()).auth(actors[index].token, { type: 'bearer' }).expect(200);
    else await call('delete', `/comments/${created.body._id}`).expect(200);
  }
  const legacy = new ObjectId();
  await db.collection('comments').insertOne({ _id: legacy, track_id: trackId, text: 'Legacy matrix', username: 'Legacy' });
  try {
    if (index === 2) await request(app.getHttpServer()).delete(`/comments/${String(legacy)}`).set(await adminConfirmation()).auth(actors[index].token, { type: 'bearer' }).expect(200);
    else await call('delete', `/comments/${String(legacy)}`).expect(index < 0 ? 401 : 403);
  }
  finally { await db.collection('comments').deleteOne({ _id: legacy }); }
});
it('derives comment identity and denies a different user even when that user owns the track', async () => {
  const created = await request(app.getHttpServer()).post(`/tracks/${String(trackId)}/comments`).auth(actors[1].token, { type: 'bearer' })
    .send({ text: 'Owned comment', username: 'forged', authorId: String(actors[0].id), role: 'admin' }).expect(201);
  commentId = created.body._id;
  expect(created.body).toMatchObject({ authorId: String(actors[1].id), username: 'Trusted identity' });
  await request(app.getHttpServer()).delete(`/comments/${commentId}`).auth(actors[0].token, { type: 'bearer' }).expect(403);
  await request(app.getHttpServer()).delete(`/comments/${commentId}`).auth(actors[1].token, { type: 'bearer' }).expect(200);
});
function callQueue(method: 'get' | 'put', actor = 0) {
  return request(app.getHttpServer())[method]('/queue').auth(actors[actor].token, { type: 'bearer' });
}

it('persists revision 1 when the first GET has no playable catalogue tracks', async () => {
  await request(app.getHttpServer()).get('/queue').expect(401);
  await db.collection('tracks').updateOne({ _id: trackId }, { $unset: { audio: '' } });
  try {
    const empty = await callQueue('get', 2).expect(200).expect('Cache-Control', 'private, no-store');
    expect(empty.body).toEqual({ revision: 1, entries: [], updatedAt: expect.any(String), capacity: 100 });
    expect(await db.collection('queues').findOne({ userId: actors[2].id })).toMatchObject({ revision: 1, entries: [] });
    expect((await callQueue('get', 2).expect(200)).body).toEqual(empty.body);
  } finally {
    await db.collection('tracks').updateOne({ _id: trackId }, { $set: { audio: 'fixture.mp3' } });
  }
  expect((await callQueue('get', 2).expect(200)).body).toMatchObject({ revision: 1, entries: [] });
});

it('gives concurrent initial GETs the same automatic queue and preserves it when cleared', async () => {
  const playable = Array.from({ length: 51 }, (_, index) => ({
    _id: new ObjectId(), name: `Starter track ${index}`, lifecycle: 'active', audio: 'fixture.mp3',
  }));
  const deleted = { _id: new ObjectId(), name: 'Deleted starter track', lifecycle: 'deleted', audio: 'fixture.mp3' };
  await db.collection('tracks').insertMany([...playable, deleted]);
  try {
    const [first, second] = await Promise.all([callQueue('get', 1).expect(200), callQueue('get', 1).expect(200)]);
    expect(first.body).toMatchObject({ revision: 1, updatedAt: expect.any(String), capacity: 100 });
    expect(first.body.entries).toHaveLength(50);
    const playableIds = new Set([trackId, ...playable.map(({ _id }) => _id)].map(String));
    const entries = first.body.entries as { entryId: string; trackId: string; source: string; availability: string }[];
    expect(new Set(entries.map(({ entryId }) => entryId)).size).toBe(50);
    expect(new Set(entries.map(({ trackId }) => trackId)).size).toBe(50);
    for (const entry of entries) {
      expect(entry).toMatchObject({ source: 'automatic', availability: 'playable' });
      expect(playableIds.has(entry.trackId)).toBe(true);
    }
    expect(second.body).toEqual(first.body);
    expect((await callQueue('get', 1).expect(200)).body).toEqual(first.body);
    expect(await db.collection('queues').countDocuments({ userId: actors[1].id })).toBe(1);

    await callQueue('put', 1).send({ expectedRevision: 0, mutationId: randomUUID(), entries: [] }).expect(409);
    const cleared = await callQueue('put', 1).send({ expectedRevision: 1, mutationId: randomUUID(), entries: [] }).expect(200);
    expect(cleared.body).toMatchObject({ revision: 2, entries: [] });
    expect((await callQueue('get', 1).expect(200)).body).toEqual(cleared.body);
  } finally {
    await db.collection('tracks').deleteMany({ _id: { $in: [...playable, deleted].map(({ _id }) => _id) } });
  }
});

it('isolates queues, resolves duplicates and serializes initial PUTs without GET and capacity-edge writes', async () => {
  expect(await db.collection('queues').countDocuments({ userId: actors[0].id })).toBe(0);
  const entries = Array.from({ length: 99 }, () => ({ entryId: randomUUID(), trackId: String(trackId) }));
  const firstWrites = [0, 1].map(() => ({ expectedRevision: 0, mutationId: randomUUID(), entries }));
  const first = await Promise.all(firstWrites.map((body) => callQueue('put').send(body)));
  expect(first.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409]);
  const winner = first.findIndex((r) => r.status === 200);
  expect(first[winner].body).toMatchObject({ revision: 1, updatedAt: expect.any(String) });
  expect(first[winner].body.entries).toHaveLength(99);
  expect(first[winner].body.entries[0]).toMatchObject({ ...entries[0], source: 'manual', track: { _id: String(trackId) } });
  expect((await callQueue('put').send(firstWrites[winner]).expect(200)).body).toEqual(first[winner].body);
  expect((await callQueue('get').expect(200)).body).toEqual(first[winner].body);
  await callQueue('put').send({ ...firstWrites[winner], entries: [] }).expect(400);
  const writes = [0, 1].map(() => ({ expectedRevision: 1, mutationId: randomUUID(), entries: [...entries, { entryId: randomUUID(), trackId: String(trackId) }] }));
  const raced = await Promise.all(writes.map((body) => callQueue('put').send(body)));
  expect(raced.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409]);
  const canonical = (await callQueue('get').expect(200)).body;
  expect(canonical.entries).toHaveLength(100);
  expect(canonical.revision).toBe(2);
  await callQueue('put').send(firstWrites[winner]).expect(409);
  const extra = Array.from({ length: 2 }, () => ({ entryId: randomUUID(), trackId: String(trackId) }));
  const overflow = await callQueue('put').send({ expectedRevision: 2, mutationId: randomUUID(), entries: [...entries, ...extra] }).expect(400);
  expect(overflow.body.error.code).toBe('QUEUE_FULL');
  await callQueue('put').send({ expectedRevision: 2, mutationId: randomUUID(), entries: [{ entryId: randomUUID(), trackId: new ObjectId().toHexString() }] }).expect(400);
  expect((await callQueue('get', 1).expect(200)).body).toMatchObject({ revision: 2, entries: [] });
  const forged = await callQueue('put', 2).send({ expectedRevision: 1, mutationId: randomUUID(), entries: [], userId: String(actors[0].id) }).expect(200);
  expect(forged.body).toMatchObject({ revision: 2, entries: [] });
  expect((await callQueue('get').expect(200)).body).toEqual(canonical);
  await db.collection('tracks').updateOne({ _id: trackId }, { $set: { lifecycle: 'deleting' } });
  try {
    const unavailable = (await callQueue('get').expect(200)).body;
    expect(unavailable.revision).toBe(2);
    expect(unavailable.entries).toHaveLength(100);
    expect(unavailable.entries.every((entry: { track: unknown; availability: string }) => entry.track === null && entry.availability === 'unavailable')).toBe(true);
    await callQueue('put').send({ expectedRevision: 2, mutationId: randomUUID(), entries: canonical.entries.map((entry: { entryId: string; trackId: string }) => ({ entryId: entry.entryId, trackId: entry.trackId })) }).expect(200);
  } finally {
    await db.collection('tracks').updateOne({ _id: trackId }, { $set: { lifecycle: 'active' } });
  }
});
it('resolves a guest batch without reading deleted metadata or incrementing listens', async () => {
  const deleted = new ObjectId();
  await db.collection('tracks').insertOne({ _id: deleted, lifecycle: 'deleted', name: 'private removed metadata', audio: 'secret.mp3' });
  const before = await db.collection('tracks').findOne({ _id: trackId });
  try {
    const response = await request(app.getHttpServer()).post('/tracks/resolve').send({ ids: [String(deleted), String(trackId)] }).expect(200);
    expect(response.body.items[0]).toEqual({ trackId: String(deleted), track: null, availability: 'unavailable', reason: 'deleted' });
    expect(response.body.items[1].track._id).toBe(String(trackId));
    expect(JSON.stringify(response.body)).not.toContain('private removed metadata');
    expect((await db.collection('tracks').findOne({ _id: trackId }))?.listens).toBe(before?.listens);
    for (const ids of [[], ['bad'], [String(trackId), String(trackId)], Array.from({ length: 101 }, () => String(trackId))]) {
      await request(app.getHttpServer()).post('/tracks/resolve').send({ ids }).expect(400);
    }
  } finally { await db.collection('tracks').deleteOne({ _id: deleted }); }
});
it('denies foreign and legacy track deletion while allowing admin deletion', async () => {
  await request(app.getHttpServer()).delete(`/tracks/${String(trackId)}`).auth(actors[1].token, { type: 'bearer' }).expect(403);
  await request(app.getHttpServer()).delete(`/tracks/${String(legacyId)}`).auth(actors[0].token, { type: 'bearer' }).expect(403);
  await request(app.getHttpServer()).delete(`/tracks/${String(legacyId)}`).auth(actors[2].token, { type: 'bearer' }).expect(403);
  await request(app.getHttpServer()).delete(`/tracks/${String(legacyId)}`).set(await adminConfirmation()).auth(actors[2].token, { type: 'bearer' }).expect(202);
  await request(app.getHttpServer()).delete(`/tracks/${String(trackId)}`).set(await adminConfirmation()).auth(actors[2].token, { type: 'bearer' }).expect(202);
});

it.each([-1, 0, 1, 2])('allows track deletion only to its owner or an admin: actor %s', async (index) => {
  const id = new ObjectId();
  await db.collection('tracks').insertOne({ _id: id, name: 'delete permission matrix', lifecycle: 'active', ownerId: actors[0].id });
  try {
    const pending = request(app.getHttpServer()).delete(`/tracks/${String(id)}`)
      .set('x-user-id', String(actors[0].id))
      .set('x-user-role', 'admin')
      .send({ ownerId: String(actors[1].id), userId: String(actors[0].id), role: 'admin' });
    if (index === 2) pending.set(await adminConfirmation());
    if (index >= 0) pending.auth(actors[index].token, { type: 'bearer' });
    const allowed = index === 0 || index === 2;
    const response = await pending.expect(allowed ? 202 : index < 0 ? 401 : 403);
    const stored = await db.collection('tracks').findOne({ _id: id });
    expect(stored?.ownerId).toEqual(actors[0].id);
    expect(stored?.lifecycle).toBe(allowed ? 'deleting' : 'active');
    const operations = await db.collection('mediaoperations').find({ trackId: id }).toArray();
    const events = await db.collection('cacheevents').find({ trackId: id }).toArray();
    expect(operations).toHaveLength(allowed ? 1 : 0);
    expect(events).toHaveLength(allowed ? 1 : 0);
    if (allowed) {
      // Repeated deletion cannot bypass permissions or create another cleanup job.
      await request(app.getHttpServer()).delete(`/tracks/${String(id)}`).auth(actors[1].token, { type: 'bearer' }).expect(403);
      const repeated = index === 2
        ? await request(app.getHttpServer()).delete(`/tracks/${String(id)}`).set(await adminConfirmation()).auth(actors[index].token, { type: 'bearer' }).expect(202)
        : await request(app.getHttpServer()).delete(`/tracks/${String(id)}`).auth(actors[index].token, { type: 'bearer' }).expect(202);
      expect(repeated.body.operationId).toBe(response.body.operationId);
      expect(await db.collection('mediaoperations').countDocuments({ trackId: id })).toBe(1);
      await request(app.getHttpServer()).get(`/tracks/${String(id)}`).expect(404);
    } else {
      await request(app.getHttpServer()).get(`/tracks/${String(id)}`).expect(200);
    }
  } finally {
    await db.collection('mediaoperations').deleteMany({ trackId: id });
    await db.collection('cacheevents').deleteMany({ trackId: id });
    await db.collection('tracks').deleteOne({ _id: id });
  }
});

it('rejects a revoked owner session without changing the track', async () => {
  const id = new ObjectId();
  const token = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(token).digest('hex');
  await db.collection('tracks').insertOne({ _id: id, name: 'revoked owner', lifecycle: 'active', ownerId: actors[0].id });
  await db.collection('sessions').insertOne({ userId: actors[0].id, tokenHash, expiresAt: new Date(Date.now() + 600000), revokedAt: new Date() });
  try {
    await request(app.getHttpServer()).delete(`/tracks/${String(id)}`).auth(token, { type: 'bearer' }).expect(401);
    expect((await db.collection('tracks').findOne({ _id: id }))?.lifecycle).toBe('active');
    expect(await db.collection('mediaoperations').countDocuments({ trackId: id })).toBe(0);
    expect(await db.collection('cacheevents').countDocuments({ trackId: id })).toBe(0);
  } finally {
    await db.collection('tracks').deleteOne({ _id: id });
    await db.collection('sessions').deleteOne({ tokenHash });
  }
});
