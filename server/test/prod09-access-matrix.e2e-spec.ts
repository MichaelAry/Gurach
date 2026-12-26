import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { createRequire } from 'node:module';
import { ObjectId, type Db } from 'mongodb';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { ApiErrorFilter } from '../src/common/api-error.filter.js';
import { applySecurityHeaders, configureHttpSecurity } from '../src/common/http-security.js';
import { MediaAccessMiddleware } from '../src/file/media-access.middleware.js';
import { assertIsolatedTestDatabase } from '../src/common/test-database.js';
import { TRACK_IDENTITY_INDEX, TRACK_IDENTITY_KEYS, TRACK_IDENTITY_PARTIAL } from '../src/track/schemas/track.schema.js';
import { socialRelationsMigration } from '../src/scripts/migrations/007-social-relations.js';
import { normalizeTrackIdentity } from '../src/track/track-identity.js';
import { env } from '../src/common/env.js';
import sharp from 'sharp';
import { issueAdminConfirmation } from './auth-fixture.js';

assertIsolatedTestDatabase(new URL(process.env.MONGODB_URI!).pathname.slice(1));

type Role = 'guest' | 'owner' | 'other' | 'friend' | 'blocked' | 'admin' | 'revoked';
interface FixtureActor { id: ObjectId; token: string; role: 'user' | 'admin'; username: string; displayName: string }

let app: INestApplication;
let db: Db;
const actors = {
  owner: fixture('owner', 'user'),
  other: fixture('other', 'user'),
  friend: fixture('friend', 'user'),
  blocked: fixture('blocked', 'user'),
  admin: fixture('admin', 'admin'),
  revoked: fixture('revoked', 'user'),
};
const allActorIds = Object.values(actors).map(({ id }) => id);
const tracks: ObjectId[] = [];
const playlists: string[] = [];
const mediaOperationIds: string[] = [];
const mediaFiles: string[] = [];

function fixture(label: string, role: 'user' | 'admin'): FixtureActor {
  const id = new ObjectId();
  return { id, token: randomBytes(32).toString('base64url'), role, username: `matrix_${label}_${id.toHexString().slice(-6)}`, displayName: `Matrix ${label}` };
}

function tokenFor(who: Role): string | undefined {
  if (who === 'guest') return undefined;
  return actors[who].token;
}

function call(method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, who: Role = 'guest') {
  const pending = request(app.getHttpServer())[method](path);
  const token = tokenFor(who);
  return token ? pending.auth(token, { type: 'bearer' }) : pending;
}

async function insertTrack(ownerId: ObjectId, name: string, extra: Record<string, unknown> = {}) {
  const _id = new ObjectId();
  await db.collection('tracks').insertOne({
    _id, name, artist: 'Matrix artist', ownerId, lifecycle: 'active', audio: `${_id.toHexString()}.mp3`, picture: `${_id.toHexString()}.png`,
    nameKey: normalizeTrackIdentity(name), artistKey: normalizeTrackIdentity('Matrix artist'), listens: 0, ...extra,
  });
  tracks.push(_id);
  return _id;
}

function pair(a: ObjectId, b: ObjectId) {
  return a.toHexString() < b.toHexString()
    ? { userLowId: a, userHighId: b }
    : { userLowId: b, userHighId: a };
}

beforeAll(async () => {
  app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
  configureHttpSecurity(app, { corsOrigins: ['https://app.example'], production: true });
  app.useGlobalFilters(new ApiErrorFilter());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, transformOptions: { enableImplicitConversion: false } }));
  await app.init();
  db = app.get(getConnectionToken()).db;
  await db.collection('queues').createIndex({ userId: 1 }, { unique: true, name: 'queue_user_unique' });
  await db.collection('tracks').createIndex(TRACK_IDENTITY_KEYS, {
    name: TRACK_IDENTITY_INDEX, unique: true, partialFilterExpression: TRACK_IDENTITY_PARTIAL,
  });
  await db.collection('trackreports').createIndex({ trackId: 1, reporterId: 1 }, { name: 'track_report_actor_unique', unique: true });
  await socialRelationsMigration.finalize!(db);

  for (const actor of Object.values(actors)) {
    await db.collection('users').insertOne({
      _id: actor.id, username: actor.username, displayName: actor.displayName, role: actor.role,
      mfaEnabled: actor.role === 'admin', disabled: false,
    });
    await db.collection('sessions').insertOne({
      userId: actor.id,
      tokenHash: createHash('sha256').update(actor.token).digest('hex'),
      revokedAt: actor === actors.revoked ? new Date() : null,
      expiresAt: new Date(Date.now() + 600_000),
    });
  }

  const accepted = pair(actors.owner.id, actors.friend.id);
  await db.collection('social_relations').insertOne({
    ...accepted, status: 'accepted', revision: 1, blockedByLow: false, blockedByHigh: false,
    requesterId: actors.friend.id, recipientId: actors.owner.id,
    requestedAt: new Date(Date.now() - 120_000), acceptedAt: new Date(Date.now() - 60_000),
    createdAt: new Date(), updatedAt: new Date(),
  });
  const blocked = pair(actors.owner.id, actors.blocked.id);
  await db.collection('social_relations').insertOne({
    ...blocked, status: 'none', revision: 1,
    blockedByLow: blocked.userLowId.equals(actors.owner.id), blockedByHigh: blocked.userHighId.equals(actors.owner.id),
    createdAt: new Date(), updatedAt: new Date(),
  });
}, 30_000);

afterAll(async () => {
  if (db) {
    const trackIds = tracks;
    await Promise.all([
      db.collection('playlists').deleteMany({ ownerId: { $in: allActorIds } }),
      db.collection('notifications').deleteMany({ $or: [{ recipientId: { $in: allActorIds } }, { actorId: { $in: allActorIds } }] }),
      db.collection('comments').deleteMany({ track_id: { $in: trackIds } }),
      db.collection('tracks').deleteMany({ _id: { $in: trackIds } }),
      db.collection('users').deleteMany({ _id: { $in: allActorIds } }),
      db.collection('sessions').deleteMany({ userId: { $in: allActorIds } }),
      db.collection('queues').deleteMany({ userId: { $in: allActorIds } }),
      db.collection('social_relations').deleteMany({ $or: [{ userLowId: { $in: allActorIds } }, { userHighId: { $in: allActorIds } }] }),
      db.collection('friend_request_counters').deleteMany({ userId: { $in: allActorIds } }),
    ]);
    await Promise.all([
      db.collection('accountfavorites').deleteMany({ userId: { $in: allActorIds } }),
      db.collection('accountlistens').deleteMany({ userId: { $in: allActorIds } }),
      db.collection<{ _id: string }>('artworkwearresets').deleteMany({ _id: { $regex: `^(${allActorIds.map(String).join('|')}):` } }),
      db.collection<{ _id: string }>('musicfindingentries').deleteMany({ _id: { $regex: `^(${allActorIds.map(String).join('|')}):` } }),
      db.collection('mediaoperations').deleteMany({ operationId: { $in: mediaOperationIds } }),
      db.collection('trackreports').deleteMany({ trackId: { $in: trackIds } }),
      db.collection('cacheevents').deleteMany({ trackId: { $in: trackIds } }),
    ]);
    await Promise.all(mediaFiles.map((file) => rm(file, { force: true })));
  }
  await app?.close();
}, 30_000);

describe('PROD-09 access matrix on isolated fixtures', () => {
  it('keeps public and private boundaries and sends defensive headers/CORS', async () => {
    const publicTrack = await insertTrack(actors.owner.id, 'Public matrix track');
    const publicResponse = await call('get', `/tracks/${publicTrack.toHexString()}`)
      .set('Origin', 'https://app.example')
      .expect(200)
      .expect('X-Content-Type-Options', 'nosniff')
      .expect('Referrer-Policy', 'no-referrer')
      .expect('X-Frame-Options', 'DENY')
      .expect('Content-Security-Policy', "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
      .expect('Access-Control-Allow-Origin', 'https://app.example');
    expect(publicResponse.headers['access-control-allow-origin']).not.toBe('*');
    expect(publicResponse.body).toMatchObject({ _id: String(publicTrack), name: 'Public matrix track', ownerId: String(actors.owner.id) });
    expect(JSON.stringify(publicResponse.body)).not.toMatch(/passwordHash|quota|staging|leaseToken|tokenHash/i);
    expect((await call('get', `/tracks/${publicTrack.toHexString()}`).set('Origin', 'https://foreign.example').expect(200)).headers['access-control-allow-origin']).toBeUndefined();
    await call('get', '/tracks').expect(200);
    await call('get', `/tracks/${publicTrack.toHexString()}/comments`).expect(200);
    await call('post', `/tracks/${publicTrack.toHexString()}/listen`, 'guest').expect(201);
    await call('post', '/tracks/resolve').send({ ids: [String(publicTrack)] }).expect(200);

    for (const who of ['guest', 'revoked'] as const) {
      for (const path of ['/account/statistics', '/account/uploads', '/account/history', '/account/favorites', '/account/favorite-ids', '/queue', '/notifications', '/notifications/unread-count', '/friends', '/friends/summary', '/friends/requests?direction=incoming', '/friends/blocks', '/playlists', '/users/search?query=matrix', '/home/discovery', '/home/activity']) {
        const response = await call('get', path, who);
        expect(response.status, `${who} GET ${path}`).toBe(401);
      }
      await call('post', '/tracks', who).expect(401);
      await call('post', '/tracks/uploads', who).expect(401);
      await call('post', '/account/listens', who).send({ trackId: String(publicTrack), playbackId: randomUUID() }).expect(401);
      await call('post', '/tracks/resolve', who).send({ ids: [String(publicTrack)] }).expect(200);
    }
    for (const path of ['/friends', '/queue', '/notifications', '/playlists']) {
      await call('get', path, 'other').expect('Cache-Control', /private, no-store/).expect(200);
      await call('get', path, 'friend').expect(200);
      await call('get', path, 'blocked').expect(200);
      await call('get', path, 'admin').expect(200);
    }
  });

  it('isolates track metadata edits and deletion by owner/admin while friends and blocked users stay out', async () => {
    const editTrack = await insertTrack(actors.owner.id, 'Editable track');
    const editPath = `/tracks/${editTrack.toHexString()}`;

    await call('patch', editPath, 'guest').send({ album: 'Guest' }).expect(401);
    for (const who of ['other', 'friend', 'blocked', 'revoked'] as const) {
      const response = await call('patch', editPath, who).send({ album: `${who} forged`, ownerId: String(actors[who === 'revoked' ? 'other' : who].id), role: 'admin' });
      expect(response.status, `PATCH ${who}`).toBe(who === 'revoked' ? 401 : 403);
    }
    const unchanged = await db.collection('tracks').findOne({ _id: editTrack });
    expect(unchanged).toMatchObject({ ownerId: actors.owner.id });
    expect(unchanged?.album).toBeUndefined();

    const ownerEdit = await call('patch', editPath, 'owner').send({ album: 'Owner edit', ownerId: String(actors.other.id), role: 'admin' }).expect(200);
    expect(ownerEdit.body).toMatchObject({ _id: String(editTrack), album: 'Owner edit', ownerId: String(actors.owner.id) });
    const adminEdit = await call('patch', editPath, 'admin').send({ artist: 'Admin edit' }).expect(200);
    expect(adminEdit.body).toMatchObject({ artist: 'Admin edit', ownerId: String(actors.owner.id) });
    expect(await db.collection('tracks').findOne({ _id: editTrack })).toMatchObject({ ownerId: actors.owner.id });

    const ownerDelete = await insertTrack(actors.owner.id, 'Owner deletes');
    await call('delete', `/tracks/${ownerDelete.toHexString()}`, 'guest').expect(401);
    await call('delete', `/tracks/${ownerDelete.toHexString()}`, 'other').expect(403);
    await call('delete', `/tracks/${ownerDelete.toHexString()}`, 'friend').expect(403);
    await call('delete', `/tracks/${ownerDelete.toHexString()}`, 'blocked').expect(403);
    await call('delete', `/tracks/${ownerDelete.toHexString()}`, 'revoked').expect(401);
    expect((await db.collection('tracks').findOne({ _id: ownerDelete }))?.lifecycle).toBe('active');
    await call('delete', `/tracks/${ownerDelete.toHexString()}`, 'owner').expect(202);
    expect((await db.collection('tracks').findOne({ _id: ownerDelete }))?.lifecycle).toBe('deleting');

    const adminDelete = await insertTrack(actors.owner.id, 'Admin deletes');
    await call('delete', `/tracks/${adminDelete.toHexString()}`, 'admin')
      .set(await issueAdminConfirmation(app, String(actors.admin.id), actors.admin.token)).expect(202);
    expect((await db.collection('tracks').findOne({ _id: adminDelete }))?.lifecycle).toBe('deleting');

    const reportTrack = await insertTrack(actors.owner.id, 'Moderation target');
    await call('get', '/tracks/reports', 'guest').expect(401);
    for (const who of ['other', 'friend', 'blocked'] as const) await call('get', '/tracks/reports', who).expect(403);
    await call('get', '/tracks/reports', 'admin').expect(200);
    await call('post', `/tracks/${reportTrack.toHexString()}/unpublish`, 'owner').send({ reason: 'not allowed' }).expect(403);
    await call('post', `/tracks/${reportTrack.toHexString()}/unpublish`, 'guest').send({ reason: 'not allowed' }).expect(401);
    await call('post', `/tracks/${reportTrack.toHexString()}/unpublish`, 'revoked').send({ reason: 'denied' }).expect(401);
    await call('post', `/tracks/${reportTrack.toHexString()}/unpublish`, 'admin')
      .set(await issueAdminConfirmation(app, String(actors.admin.id), actors.admin.token))
      .send({ reason: ' moderator decision ' }).expect(202);
    expect(await db.collection('tracks').findOne({ _id: reportTrack })).toMatchObject({ moderationReason: 'moderator decision', lifecycle: 'deleting' });
  });

  it('derives comment identity and restricts deletion to author or admin', async () => {
    const trackId = await insertTrack(actors.owner.id, 'Comment matrix track');
    const path = `/tracks/${trackId.toHexString()}/comments`;
    await call('post', path, 'guest').send({ text: 'Guest' }).expect(401);
    const created = await call('post', path, 'other')
      .send({ text: 'Other comment', username: 'forged name', authorId: String(actors.owner.id), role: 'admin' })
      .expect(201);
    expect(created.body).toMatchObject({ username: actors.other.displayName, authorId: String(actors.other.id), text: 'Other comment' });
    const commentId = String(created.body._id);
    for (const who of ['guest', 'owner', 'friend', 'blocked'] as const) {
      const response = await call('delete', `/comments/${commentId}`, who);
      expect(response.status, `delete comment ${who}`).toBe(who === 'guest' ? 401 : 403);
    }
    await call('delete', `/comments/${commentId}`, 'revoked').expect(401);
    await call('delete', `/comments/${commentId}`, 'admin')
      .set(await issueAdminConfirmation(app, String(actors.admin.id), actors.admin.token)).expect(200);

    const second = await call('post', path, 'owner').send({ text: 'Owner comment' }).expect(201);
    await call('delete', `/comments/${second.body._id}`, 'other').expect(403);
    await call('delete', `/comments/${second.body._id}`, 'owner').expect(200);
  });

  it('keeps queues, account records and upload jobs scoped to the current account', async () => {
    const trackId = await insertTrack(actors.owner.id, 'Personal scope track');
    const entryId = randomUUID();
    const putQueue = await call('put', '/queue', 'owner')
      .send({ expectedRevision: 0, mutationId: randomUUID(), entries: [{ entryId, trackId: String(trackId) }], userId: String(actors.other.id) })
      .expect(200);
    expect(putQueue.body.entries.map((entry: { entryId: string }) => entry.entryId)).toEqual([entryId]);
    for (const who of ['other', 'friend', 'blocked', 'admin'] as const) {
      const queue = await call('get', '/queue', who).expect(200);
      expect(queue.body.entries.map((entry: { entryId: string }) => entry.entryId)).not.toContain(entryId);
      await call('put', '/queue', who)
        .send({ expectedRevision: queue.body.revision, mutationId: randomUUID(), entries: [] })
        .expect(200);
    }
    await call('get', '/queue', 'revoked').expect(401);
    await call('put', '/queue', 'revoked').send({ expectedRevision: 0, mutationId: randomUUID(), entries: [] }).expect(401);

    await call('put', `/account/favorites/${trackId.toHexString()}`, 'owner').send({ userId: String(actors.other.id) }).expect(204);
    expect((await call('get', '/account/favorite-ids', 'owner').expect(200)).body).toEqual([String(trackId)]);
    for (const who of ['other', 'friend', 'blocked', 'admin'] as const) {
      expect((await call('get', '/account/favorite-ids', who).expect(200)).body).toEqual([]);
      expect((await call('get', '/account/statistics', who).expect(200)).body.uploadedTracks).toBe(0);
    }
    await call('get', `/account/uploads?userId=${String(actors.owner.id)}`, 'other').expect(400);
    const ownerStats = (await call('get', '/account/statistics', 'owner').expect(200)).body;
    const otherStats = (await call('get', '/account/statistics', 'other').expect(200)).body;
    expect(ownerStats.uploadedTracks).toBeGreaterThan(otherStats.uploadedTracks);

    const finding = `/account/music-findings/${String(actors.owner.id)}/${String(trackId)}`;
    await call('get', finding, 'owner').expect(200);
    for (const who of ['other', 'friend', 'blocked', 'admin'] as const) {
      await call('get', finding, who).expect(403);
      await call('put', finding, who).send({ note: 'forged', stamps: [] }).expect(403);
    }
    await call('put', finding, 'owner').send({ note: 'Private note', stamps: ['rediscovered'] }).expect(200);
    for (const who of ['other', 'friend', 'blocked', 'admin'] as const) {
      const own = await call('get', `/account/music-findings/${String(actors[who].id)}/${String(trackId)}`, who).expect(200);
      expect(own.body.note).toBe('');
    }
    await call('get', `/account/artwork-wear/${trackId.toHexString()}`, 'revoked').expect(401);
    await call('get', `/account/artwork-wear/${trackId.toHexString()}`, 'owner').expect(200);
    await call('get', `/account/artwork-wear/${trackId.toHexString()}`, 'other').expect(200, { count: 0 });

    const operationId = randomUUID();
    mediaOperationIds.push(operationId);
    await db.collection('mediaoperations').insertOne({
      operationId, kind: 'upload', trackId, ownerId: actors.owner.id, state: 'queued', attempts: 0,
      nextAttemptAt: new Date(), upload: { name: 'Private upload', audioName: 'a.mp3', pictureName: 'p.png', audioSize: 1, pictureSize: 1 },
    });
    await call('get', `/tracks/uploads/${operationId}`, 'guest').expect(401);
    expect((await call('get', `/tracks/uploads/${operationId}`, 'owner').expect(200)).body).toMatchObject({ operationId, status: 'queued' });
    for (const who of ['other', 'friend', 'blocked', 'admin'] as const) {
      await call('get', `/tracks/uploads/${operationId}`, who).expect(404);
    }
    await call('get', `/tracks/uploads/${operationId}`, 'revoked').expect(401);
  });

  it('hides private notifications, friend data and profile relationships for blocked users', async () => {
    const notificationId = new ObjectId();
    const createdAt = new Date();
    await db.collection('notifications').insertOne({
      _id: notificationId, eventKey: `friend.accepted:${randomUUID()}`, kind: 'friend.accepted',
      recipientId: actors.owner.id, actorId: actors.friend.id, createdAt, readAt: null,
    });
    const inbox = await call('get', '/notifications', 'owner').expect(200);
    expect(inbox.body.items.map((item: { id: string }) => item.id)).toContain(String(notificationId));
    for (const who of ['other', 'blocked', 'admin'] as const) {
      const otherInbox = await call('get', '/notifications', who).expect(200);
      expect(otherInbox.body.items.map((item: { id: string }) => item.id)).not.toContain(String(notificationId));
      await call('put', `/notifications/${notificationId.toHexString()}/read`, who).expect(404);
    }
    await call('put', `/notifications/${notificationId.toHexString()}/read`, 'owner').expect(204);

    const friendProfile = await call('get', `/users/by-name/${actors.owner.username}`, 'friend').expect(200);
    expect(friendProfile.body.relationship.status).toBe('friends');
    await call('get', `/users/by-name/${actors.owner.username}`, 'blocked').expect(404);
    const ownerProfile = await call('get', `/users/by-name/${actors.blocked.username}`, 'owner').expect(200);
    expect(ownerProfile.body.relationship.status).toBe('blocked_by_me');
    const ownerSearch = await call('get', `/users/search?query=${actors.blocked.username}`, 'owner').expect(200);
    expect(ownerSearch.body.items).toEqual([]);
    await call('post', '/friends/requests', 'blocked').send({ targetUserId: String(actors.owner.id) }).expect(404);
    await call('post', '/friends/requests', 'owner').send({ targetUserId: String(actors.blocked.id) }).expect(404);
    await call('post', `/friends/requests/${randomUUID()}/accept`, 'friend').expect(409);
    await call('get', `/friends`, 'revoked').expect(401);
  });

  it('rotates and revokes read-only shared playlist links without exposing tokens or writes', async () => {
    const trackA = await insertTrack(actors.owner.id, 'Shared track A');
    const trackB = await insertTrack(actors.owner.id, 'Shared track B');
    const created = await call('post', '/playlists', 'owner')
      .send({ name: 'Private matrix playlist', trackIds: [String(trackA), String(trackB)] })
      .expect(201);
    const id = String(created.body.id);
    playlists.push(id);
    const path = `/playlists/${id}`;

    await call('get', path, 'guest').expect(401);
    await call('put', path, 'guest').send({ name: 'Guest', trackIds: [], expectedRevision: 0 }).expect(401);
    await call('put', `${path}/sharing`, 'guest').send({ visibility: 'link', expectedRevision: 0 }).expect(401);
    for (const who of ['other', 'friend', 'blocked', 'admin'] as const) {
      await call('get', path, who).expect(404);
      await call('put', path, who).send({ name: 'Forged', trackIds: [], expectedRevision: 0 }).expect(404);
      await call('put', `${path}/sharing`, who).send({ visibility: 'link', expectedRevision: 0 }).expect(404);
    }
    expect((await call('get', '/playlists', 'other').expect(200)).body.items).toEqual([]);

    const first = (await call('put', `${path}/sharing`, 'owner')
      .send({ visibility: 'link', expectedRevision: 0 }).expect(200)).body;
    const token = first.token as string;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = await db.collection('playlists').findOne({ _id: new ObjectId(id) });
    expect(stored?.visibility).toBe('link');
    expect(stored?.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(JSON.stringify(first)).not.toContain('tokenHash');

    const shared = await call('get', `/playlists/shared/${token}`, 'guest').expect(200);
    expect(shared.headers['cache-control']).toBe('private, no-store');
    expect(shared.body).toMatchObject({ id, name: 'Private matrix playlist', visibility: 'link' });
    expect(shared.body.entries.map((entry: { trackId: string }) => entry.trackId)).toEqual([String(trackA), String(trackB)]);
    expect(JSON.stringify(shared.body)).not.toContain(token);
    expect(JSON.stringify(shared.body)).not.toMatch(/tokenHash|ownerId.*password/i);

    await db.collection('tracks').updateOne({ _id: trackB }, { $set: { lifecycle: 'deleted' } });
    const filtered = await call('get', `/playlists/shared/${token}`, 'guest').expect(200);
    expect(filtered.body.entries[1]).toEqual({ trackId: String(trackB), track: null });
    expect(JSON.stringify(filtered.body)).not.toContain('Shared track B');

    const rotated = (await call('put', `${path}/sharing`, 'owner')
      .send({ visibility: 'link', expectedRevision: first.revision }).expect(200)).body;
    expect(rotated.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(rotated.token).not.toBe(token);
    await call('get', `/playlists/shared/${token}`, 'guest').expect(404);
    await call('get', `/playlists/shared/${rotated.token}`, 'guest').expect(200);

    await call('put', `${path}/sharing`, 'owner')
      .send({ visibility: 'private', expectedRevision: rotated.revision }).expect(200);
    await call('get', `/playlists/shared/${rotated.token}`, 'guest').expect(404);
    expect(await db.collection('playlists').findOne({ _id: new ObjectId(id) })).toMatchObject({ visibility: 'private', tokenHash: null });
    await call('get', path, 'owner').expect(200);
    await call('get', `/playlists/shared/${'b'.repeat(43)}`, 'guest').expect(404);
  });
  it('serves only active unmoderated public media and never exposes private originals', async () => {
    const suffix = randomUUID();
    const audioName = `matrix-${suffix}.mp3`;
    const pictureName = `matrix-${suffix}.png`;
    const audioFile = path.join(env.staticDir, 'audio', audioName);
    const pictureFile = path.join(env.staticDir, 'picture', pictureName);
    await mkdir(path.dirname(audioFile), { recursive: true });
    await mkdir(path.dirname(pictureFile), { recursive: true });
    await writeFile(audioFile, Buffer.from('matrix-audio-bytes'));
    await writeFile(pictureFile, await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toBuffer());
    mediaFiles.push(audioFile, pictureFile);
    const trackId = await insertTrack(actors.owner.id, 'Media matrix', { audio: audioName, picture: pictureName });

    // The isolated Nest testing app does not attach ServeStaticModule's loader, so
    // mount the same middleware + static order used by main/AppModule explicitly.
    const express = createRequire(import.meta.url)('express') as typeof import('express');
    const connection = app.get<Connection>(getConnectionToken());
    const middleware = new MediaAccessMiddleware(connection);
    const mediaApp = express();
    mediaApp.use(applySecurityHeaders());
    mediaApp.use(middleware.use.bind(middleware));
    mediaApp.use('/static', express.static(env.staticDir, { cacheControl: false, etag: false, lastModified: false, index: false }));

    const audio = await request(mediaApp).get(`/static/audio/${audioName}`)
      .expect(200)
      .expect('X-Content-Type-Options', 'nosniff')
      .expect('Referrer-Policy', 'no-referrer')
      .expect('X-Frame-Options', 'DENY')
      .expect('Content-Security-Policy', "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    expect(audio.headers['cache-control']).toBe('private, no-store');
    expect(audio.body).toEqual(Buffer.from('matrix-audio-bytes'));
    const ranged = await request(mediaApp).get(`/static/audio/${audioName}`).set('Range', 'bytes=0-5').expect(206);
    expect(ranged.headers['content-range']).toBe('bytes 0-5/18');
    expect(ranged.body).toEqual(Buffer.from('matrix'));
    await request(mediaApp).head(`/static/audio/${audioName}`).expect(200);
    await request(mediaApp).get(`/static/picture/${pictureName}`).expect(200).expect('Content-Type', /image\/png/);
    await request(mediaApp).get(`/static/picture/${pictureName}?size=48`).expect(200).expect('Content-Type', 'image/webp');

    await db.collection('tracks').updateOne({ _id: trackId }, { $set: { lifecycle: 'deleted' } });
    await request(mediaApp).get(`/static/audio/${audioName}`).expect(404);
    await request(mediaApp).get(`/static/picture/${pictureName}`).expect(404);
    await request(mediaApp).get(`/static/picture/${pictureName}?size=48`).expect(404);

    const moderatedName = `matrix-moderated-${suffix}.mp3`;
    const moderatedFile = path.join(env.staticDir, 'audio', moderatedName);
    await writeFile(moderatedFile, Buffer.from('moderated'));
    mediaFiles.push(moderatedFile);
    await insertTrack(actors.owner.id, 'Moderated matrix media', { audio: moderatedName, moderationRemovedAt: new Date() });
    await request(mediaApp).get(`/static/audio/${moderatedName}`).expect(404);
    await request(mediaApp).get('/static/audio/missing.mp3').expect(404);
    await request(mediaApp).get('/static/audio/..%2F..%2F.env').expect(404);
    expect(env.mediaStagingDir.startsWith(`${env.staticDir}${path.sep}`)).toBe(false);
  });

});
