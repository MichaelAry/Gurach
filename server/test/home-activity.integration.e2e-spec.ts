import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { ObjectId, type Db } from 'mongodb';
import { createHash, randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { ApiErrorFilter } from '../src/common/api-error.filter.js';
import { assertIsolatedTestDatabase } from '../src/common/test-database.js';
import type { HomeActivityPage } from '../src/home/home.contract.js';

assertIsolatedTestDatabase(new URL(process.env.MONGODB_URI!).pathname.slice(1));

let app: INestApplication;
let db: Db;
const viewer = new ObjectId();
const friend = new ObjectId();
const other = new ObjectId();
const friendToken = randomBytes(32).toString('base64url');
const viewerToken = randomBytes(32).toString('base64url');
const inserted = { users: [] as ObjectId[], tracks: [] as ObjectId[], comments: [] as ObjectId[], relations: [] as ObjectId[] };
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, 0) + minutes * 60_000);
const idAt = (time: Date) => ObjectId.createFromTime(Math.floor(time.getTime() / 1000));

beforeAll(async () => {
  app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
  app.useGlobalFilters(new ApiErrorFilter());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.init();
  db = app.get<{ db: Db }>(getConnectionToken()).db;
  await db.collection('users').insertMany([
    { _id: viewer, username: `viewer_${viewer.toHexString()}`, displayName: 'Viewer', role: 'user', disabled: false },
    { _id: friend, username: `friend_${friend.toHexString()}`, displayName: 'Friend', role: 'user', disabled: false },
    { _id: other, username: `other_${other.toHexString()}`, displayName: 'Other', role: 'user', disabled: false },
  ]);
  inserted.users.push(viewer, friend, other);
  await db.collection('sessions').insertMany([
    { userId: viewer, tokenHash: createHash('sha256').update(viewerToken).digest('hex'), revokedAt: null, expiresAt: new Date(Date.now() + 600_000) },
    { userId: friend, tokenHash: createHash('sha256').update(friendToken).digest('hex'), revokedAt: null, expiresAt: new Date(Date.now() + 600_000) },
  ]);
  const pair = (a: ObjectId, b: ObjectId) => a < b ? { userLowId: a, userHighId: b } : { userLowId: b, userHighId: a };
  const [low, high] = [pair(viewer, friend), pair(viewer, other)];
  const relations = [
    { ...low, status: 'accepted', blockedByLow: false, blockedByHigh: false, revision: 1 },
    { ...high, status: 'pending', requesterId: other, recipientId: viewer, requestedAt: at(0), blockedByLow: false, blockedByHigh: false, revision: 1 },
  ];
  const insertedRelations = await db.collection('social_relations').insertMany(relations);
  inserted.relations.push(...Object.values(insertedRelations.insertedIds));

  const activeTrack = new ObjectId();
  const extraTracks = Array.from({ length: 53 }, () => new ObjectId());
  const legacyTrack = idAt(at(35));
  const deletedTrack = new ObjectId();
  const silentTrack = new ObjectId();
  await db.collection('tracks').insertMany([
    { _id: activeTrack, name: 'Comment target', ownerId: other, lifecycle: 'active', audio: 'target.mp3', picture: 'target.jpg', listens: 1, duration: 10, publishedAt: at(0), nameKey: 'target', artistKey: 'a' },
    ...extraTracks.map((_id, index) => ({ _id, name: `Friend upload ${index}`, ownerId: friend, lifecycle: 'active', audio: `${_id.toHexString()}.mp3`, picture: `${_id.toHexString()}.jpg`, listens: index, duration: 60, publishedAt: at(index + 1), nameKey: `upload-${index}`, artistKey: 'a' })),
    { _id: legacyTrack, name: 'Legacy upload', ownerId: friend, lifecycle: 'active', audio: 'legacy.mp3', picture: 'legacy.jpg', listens: 0, duration: 60, nameKey: 'legacy', artistKey: 'a' },
    { _id: deletedTrack, name: 'Deleted upload', ownerId: friend, lifecycle: 'deleted', audio: 'deleted.mp3', picture: 'deleted.jpg', listens: 0, duration: 30, publishedAt: at(99), nameKey: 'deleted', artistKey: 'a' },
    { _id: silentTrack, name: 'Silent upload', ownerId: friend, lifecycle: 'active', audio: '', picture: 'silent.jpg', listens: 0, duration: 30, publishedAt: at(100), nameKey: 'silent', artistKey: 'a' },
  ]);
  inserted.tracks.push(activeTrack, ...extraTracks, legacyTrack, deletedTrack, silentTrack);

  const legacyComment = idAt(at(36));
  const comments = await db.collection('comments').insertMany([
    ...Array.from({ length: 9 }, (_, index) => ({
      username: 'Friend', text: `visible comment ${index}`, track_id: activeTrack, authorId: friend, createdAt: at(index + 20),
    })),
    { _id: legacyComment, username: 'Friend', text: 'legacy comment', track_id: activeTrack, authorId: friend },
    { username: 'Friend', text: 'deleted track comment', track_id: deletedTrack, authorId: friend, createdAt: at(90) },
    { username: 'Other', text: 'not a friend comment', track_id: activeTrack, authorId: other, createdAt: at(91) },
    { username: 'Friend', text: 'quarantined', track_id: activeTrack, authorId: friend, createdAt: at(92), migrationQuarantineId: 'synthetic' },
  ]);
  inserted.comments.push(legacyComment, ...Object.values(comments.insertedIds));
});

afterAll(async () => {
  if (db) {
    await db.collection('tracks').deleteMany({ _id: { $in: inserted.tracks } });
    await db.collection('comments').deleteMany({ _id: { $in: inserted.comments } });
    await db.collection('social_relations').deleteMany({ _id: { $in: inserted.relations } });
    await db.collection('sessions').deleteMany({ userId: { $in: [viewer, friend] } });
    await db.collection('users').deleteMany({ _id: { $in: inserted.users } });
  }
  await app?.close();
});

async function page(cursor?: string): Promise<HomeActivityPage> {
  const builder = request(app.getHttpServer()).get('/home/activity');
  if (cursor !== undefined) builder.query({ cursor });
  const response = await builder.auth(viewerToken, { type: 'bearer' }).expect(200);
  return response.body;
}

it('streams bounded timeline batches across dated and legacy rows without duplicates or hidden rows', async () => {
  const all = [];
  let cursor: string | undefined;
  for (let pages = 0; pages < 10; pages += 1) {
    const result = await page(cursor);
    expect(result.items.length).toBeLessThanOrEqual(20);
    all.push(...result.items);
    cursor = result.nextCursor ?? undefined;
    if (!cursor) break;
  }
  expect(cursor).toBeUndefined();
  expect(all).toHaveLength(64);
  expect(new Set(all.map((item) => item.id)).size).toBe(64);
  expect(all.map((item) => item.id)).toEqual(expect.arrayContaining([
    ...inserted.comments.slice(1, 10).map(String), ...inserted.tracks.slice(1, 54).map(String), String(inserted.tracks[54]), String(inserted.comments[0]),
  ]));
  expect(all.map((item) => item.id)).not.toContain(String(inserted.comments[11]));
  expect(all.map((item) => item.id)).not.toContain(String(inserted.comments[12]));
  expect(all.map((item) => item.id)).not.toContain(String(inserted.comments[13]));
  expect(all.map((item) => item.id)).not.toContain(String(inserted.tracks[55]));
  expect(all.map((item) => item.id)).not.toContain(String(inserted.tracks[56]));
  const sorted = [...all].sort((a, b) => (a.at === b.at ? (a.id === b.id ? 0 : a.id < b.id ? 1 : -1) : a.at < b.at ? 1 : -1));
  expect(all.map((item) => item.id)).toEqual(sorted.map((item) => item.id));
  expect(all.some((item) => item.action === 'upload')).toBe(true);
  expect(all.some((item) => item.action === 'comment')).toBe(true);
});

it('applies relationship and track visibility changes to later pages', async () => {
  const hiddenTrack = inserted.tracks[1];
  await db.collection('tracks').updateOne({ _id: hiddenTrack }, { $set: { lifecycle: 'deleted' } });
  try {
    const after = await page();
    expect(after.items.map((item) => item.id)).not.toContain(String(hiddenTrack));
    expect(after.nextCursor).toBeTruthy();
    const next = await page(after.nextCursor!);
    expect([...after.items, ...next.items].every((item) => item.track._id !== String(hiddenTrack))).toBe(true);
  } finally {
    await db.collection('tracks').updateOne({ _id: hiddenTrack }, { $set: { lifecycle: 'active' } });
  }
  await request(app.getHttpServer()).get('/home/activity').query({ cursor: 'invalid' }).auth(viewerToken, { type: 'bearer' }).expect(400);
});


it('keeps the next page after more than 2000 hidden activity candidates', async () => {
  const boundaryViewer = new ObjectId();
  const boundaryFriend = new ObjectId();
  const boundaryToken = randomBytes(32).toString('base64url');
  const activeTrack = new ObjectId();
  const deletedTrack = new ObjectId();
  const oldVisible = new ObjectId();
  const recentVisible: ObjectId[] = [];
  const base = new Date(Date.UTC(2026, 10, 1, 10, 0, 0));
  const comments: Record<string, unknown>[] = [{
    _id: oldVisible, username: 'Boundary', text: 'old visible', track_id: activeTrack,
    authorId: boundaryFriend, createdAt: base,
  }];
  for (let index = 0; index < 21; index += 1) {
    const id = new ObjectId();
    recentVisible.push(id);
    comments.push({
      _id: id, username: 'Boundary', text: `visible ${index}`, track_id: activeTrack,
      authorId: boundaryFriend, createdAt: new Date(base.getTime() + (index + 1) * 1000),
    });
  }
  for (let index = 0; index < 2005; index += 1) {
    comments.push({
      username: 'Boundary', text: `hidden ${index}`, track_id: deletedTrack,
      authorId: boundaryFriend, createdAt: new Date(base.getTime() + (3000 + index) * 1000),
    });
  }
  const low = boundaryViewer < boundaryFriend ? boundaryViewer : boundaryFriend;
  const high = boundaryViewer < boundaryFriend ? boundaryFriend : boundaryViewer;
  const session = {
    userId: boundaryViewer, tokenHash: createHash('sha256').update(boundaryToken).digest('hex'),
    revokedAt: null, expiresAt: new Date(Date.now() + 600_000),
  };
  const relation = {
    userLowId: low, userHighId: high, status: 'accepted',
    blockedByLow: false, blockedByHigh: false, revision: 1,
  };
  const fetchPage = async (cursor?: string): Promise<HomeActivityPage> => {
    const builder = request(app.getHttpServer()).get('/home/activity');
    if (cursor !== undefined) builder.query({ cursor });
    return (await builder.auth(boundaryToken, { type: 'bearer' }).expect(200)).body;
  };
  await db.collection('users').insertMany([
    { _id: boundaryViewer, username: `boundary_viewer_${boundaryViewer.toHexString()}`, displayName: 'Boundary viewer', role: 'user', disabled: false },
    { _id: boundaryFriend, username: `boundary_friend_${boundaryFriend.toHexString()}`, displayName: 'Boundary', role: 'user', disabled: false },
  ]);
  try {
    await db.collection('sessions').insertOne(session);
    await db.collection('social_relations').insertOne(relation);
    await db.collection('tracks').insertMany([
      {
        _id: activeTrack, name: 'Boundary active', ownerId: other, lifecycle: 'active',
        audio: 'boundary-active.mp3', picture: 'boundary-active.jpg', listens: 0, duration: 60,
        publishedAt: base, nameKey: 'boundary-active', artistKey: 'a',
      },
      {
        _id: deletedTrack, name: 'Boundary deleted', ownerId: boundaryFriend, lifecycle: 'deleted',
        audio: 'boundary-deleted.mp3', picture: 'boundary-deleted.jpg', listens: 0, duration: 60,
        publishedAt: base, nameKey: 'boundary-deleted', artistKey: 'a',
      },
    ]);
    await db.collection('comments').insertMany(comments);
    const first = await fetchPage();
    expect(first.items).toEqual([]);
    expect(first.nextCursor).toBeTruthy();
    const second = await fetchPage(first.nextCursor!);
    expect(second.items).toHaveLength(20);
    expect(second.nextCursor).toBeTruthy();
    const third = await fetchPage(second.nextCursor!);
    expect(third.items).toHaveLength(2);
    expect(third.nextCursor).toBeNull();
    const ids = [...second.items, ...third.items].map((item) => item.id);
    expect(ids).toHaveLength(22);
    expect(new Set(ids).size).toBe(22);
    expect(ids).toEqual(expect.arrayContaining([String(oldVisible), ...recentVisible.map(String)]));
  } finally {
    await db.collection('comments').deleteMany({ authorId: boundaryFriend });
    await db.collection('tracks').deleteMany({ _id: { $in: [activeTrack, deletedTrack] } });
    await db.collection('social_relations').deleteOne({ userLowId: low, userHighId: high });
    await db.collection('sessions').deleteOne({ userId: boundaryViewer });
    await db.collection('users').deleteMany({ _id: { $in: [boundaryViewer, boundaryFriend] } });
  }
});
