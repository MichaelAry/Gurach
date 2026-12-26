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
import { socialRelationsMigration } from '../src/scripts/migrations/007-social-relations.js';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import type { NotificationsPage } from '../src/notifications/notifications.contract.js';

assertIsolatedTestDatabase(new URL(process.env.MONGODB_URI!).pathname.slice(1));

let app: INestApplication;
let db: Db;
const viewer = new ObjectId();
const activeActor = new ObjectId();
const disabledActor = new ObjectId();
const blockedActor = new ObjectId();
const pendingActor = new ObjectId();
const token = randomBytes(32).toString('base64url');
const userIds = [viewer, activeActor, disabledActor, blockedActor, pendingActor];
const hiddenNotificationIds: string[] = [];
const visibleNotificationIds: string[] = [];

beforeAll(async () => {
  app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
  app.useGlobalFilters(new ApiErrorFilter());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.init();
  db = app.get<{ db: Db }>(getConnectionToken()).db;
  await socialRelationsMigration.finalize?.(db);
  await db.collection('users').insertMany([
    { _id: viewer, username: `viewer_${String(viewer)}`, displayName: 'Viewer', role: 'user', disabled: false },
    { _id: activeActor, username: `active_${String(activeActor)}`, displayName: 'Active', role: 'user', disabled: false },
    { _id: disabledActor, username: `disabled_${String(disabledActor)}`, displayName: 'Disabled', role: 'user', disabled: true },
    { _id: blockedActor, username: `blocked_${String(blockedActor)}`, displayName: 'Blocked', role: 'user', disabled: false },
    { _id: pendingActor, username: `pending_${String(pendingActor)}`, displayName: 'Pending', role: 'user', disabled: false },
  ]);
  await db.collection('sessions').insertOne({
    userId: viewer, tokenHash: createHash('sha256').update(token).digest('hex'),
    revokedAt: null, expiresAt: new Date(Date.now() + 600_000),
  });
  const pair = (a: ObjectId, b: ObjectId) => a < b ? { userLowId: a, userHighId: b } : { userLowId: b, userHighId: a };
  await db.collection('social_relations').insertMany([
    { ...pair(viewer, blockedActor), status: 'accepted', blockedByLow: String(viewer) < String(blockedActor), blockedByHigh: false, revision: 1 },
    { ...pair(viewer, pendingActor), status: 'pending', requestId: 'request-valid', requesterId: pendingActor, recipientId: viewer, requestedAt: new Date(), blockedByLow: false, blockedByHigh: false, revision: 1 },
  ]);
  const trackId = new ObjectId();
  const deletedTrackId = new ObjectId();
  await db.collection('tracks').insertMany([
    { _id: trackId, name: 'Active track', ownerId: viewer, lifecycle: 'active', audio: 'active.mp3' },
    { _id: deletedTrackId, name: 'Deleted track', ownerId: viewer, lifecycle: 'deleted', audio: 'deleted.mp3' },
  ]);
  const commentId = new ObjectId();
  const quarantinedCommentId = new ObjectId();
  const deletedCommentId = new ObjectId();
  await db.collection('comments').insertMany([
    { _id: commentId, username: 'Active', text: 'visible', track_id: trackId, authorId: activeActor, createdAt: new Date() },
    { _id: quarantinedCommentId, username: 'Active', text: 'hidden', track_id: trackId, authorId: activeActor, createdAt: new Date(), migrationQuarantineId: 'legacy' },
    { _id: deletedCommentId, username: 'Active', text: 'hidden deleted', track_id: deletedTrackId, authorId: activeActor, createdAt: new Date() },
  ]);
  const docs: Record<string, unknown>[] = [];
  const add = (kind: string, actorId: ObjectId, extra: Record<string, unknown> = {}, visible = false) => {
    const _id = new ObjectId();
    docs.push({ _id, eventKey: `bounds:${docs.length}`, kind, recipientId: viewer, actorId, createdAt: new Date(), readAt: null, ...extra });
    (visible ? visibleNotificationIds : hiddenNotificationIds).push(String(_id));
  };
  const base = docs.length;
  for (let index = 0; index < 520; index += 1) add('friend.accepted', activeActor, {}, true);
  for (let index = 0; index < 30; index += 1) add('friend.accepted', disabledActor);
  for (let index = 0; index < 30; index += 1) add('friend.accepted', blockedActor);
  for (let index = 0; index < 20; index += 1) add('track.commented', activeActor, { trackId, commentId }, true);
  for (let index = 0; index < 10; index += 1) add('track.commented', activeActor, { trackId: deletedTrackId, commentId: deletedCommentId });
  for (let index = 0; index < 10; index += 1) add('track.commented', activeActor, { trackId, commentId: quarantinedCommentId });
  for (let index = 0; index < 5; index += 1) add('friend.requested', pendingActor, { requestId: 'request-valid' }, true);
  for (let index = 0; index < 5; index += 1) add('friend.requested', pendingActor, { requestId: 'request-stale' });
  expect(docs.length - base).toBe(630);
  await db.collection('notifications').insertMany(docs);
});

afterAll(async () => {
  if (db) {
    await db.collection('notifications').deleteMany({ recipientId: viewer });
    await db.collection('comments').deleteMany({ authorId: activeActor });
    await db.collection('tracks').deleteMany({ ownerId: viewer });
    await db.collection('social_relations').deleteMany({ $or: [{ userLowId: viewer }, { userHighId: viewer }] });
    await db.collection('sessions').deleteMany({ userId: viewer });
    await db.collection('users').deleteMany({ _id: { $in: userIds } });
  }
  await app?.close();
});

it('counts unread notifications across batches while preserving the visibility policy', async () => {
  const response = await request(app.getHttpServer()).get('/notifications/unread-count')
    .auth(token, { type: 'bearer' }).expect(200);
  expect(response.body).toEqual({ count: 545 });
  const hidden = hiddenNotificationIds[0]!;
  const visible = visibleNotificationIds[0]!;
  await request(app.getHttpServer()).put(`/notifications/${hidden}/read`).auth(token, { type: 'bearer' }).expect(404);
  await request(app.getHttpServer()).put(`/notifications/${visible}/read`).auth(token, { type: 'bearer' }).expect(204);
  const after = await request(app.getHttpServer()).get('/notifications/unread-count').auth(token, { type: 'bearer' }).expect(200);
  expect(after.body).toEqual({ count: 544 });
});

it('pages only visible notifications without duplicates across many hidden candidates', async () => {
  const all: string[] = [];
  let cursor: string | undefined;
  for (let pages = 0; pages < 40; pages += 1) {
    const builder = request(app.getHttpServer()).get('/notifications').query({ count: 20 });
    if (cursor) builder.query({ cursor });
    const response = await builder.auth(token, { type: 'bearer' }).expect(200);
    const body = response.body as NotificationsPage;
    expect(body.items.length).toBeLessThanOrEqual(20);
    all.push(...body.items.map((item) => item.id));
    if (!body.nextCursor) { cursor = undefined; break; }
    cursor = body.nextCursor;
  }
  expect(cursor).toBeUndefined();
  expect(all).toHaveLength(545);
  expect(new Set(all).size).toBe(545);
  expect(all.every((id) => visibleNotificationIds.includes(id))).toBe(true);
  expect(all.every((id) => !hiddenNotificationIds.includes(id))).toBe(true);
});


it('keeps the next page after more than 2000 hidden notifications and rejects an exceeded unread count scan', async () => {
  const boundaryViewer = new ObjectId();
  const boundaryToken = randomBytes(32).toString('base64url');
  const session = {
    userId: boundaryViewer, tokenHash: createHash('sha256').update(boundaryToken).digest('hex'),
    revokedAt: null, expiresAt: new Date(Date.now() + 600_000),
  };
  const docs: Record<string, unknown>[] = [];
  const add = (kind: string, actorId: ObjectId, createdAt: Date, index: number) => {
    docs.push({
      _id: new ObjectId(), eventKey: `bounds-boundary:${index}`, kind,
      recipientId: boundaryViewer, actorId, createdAt, readAt: null,
    });
  };
  add('friend.accepted', activeActor, new Date(Date.UTC(2026, 10, 1, 10, 0, 0)), 0);
  for (let index = 0; index < 2005; index += 1) {
    add('friend.accepted', disabledActor, new Date(Date.UTC(2026, 10, 1, 10, 0, 1 + index)), index + 1);
  }
  for (let index = 0; index < 21; index += 1) {
    add('friend.accepted', activeActor, new Date(Date.UTC(2026, 10, 1, 11, 0, index)), 2006 + index);
  }
  const fetchPage = async (cursor?: string): Promise<NotificationsPage> => {
    const builder = request(app.getHttpServer()).get('/notifications').query({ count: 20 });
    if (cursor) builder.query({ cursor });
    return (await builder.auth(boundaryToken, { type: 'bearer' }).expect(200)).body;
  };
  await db.collection('users').insertOne({
    _id: boundaryViewer, username: `boundary_viewer_${boundaryViewer.toHexString()}`,
    displayName: 'Boundary viewer', role: 'user', disabled: false,
  });
  try {
    await db.collection('sessions').insertOne(session);
    await db.collection('notifications').insertMany(docs);
    const first = await fetchPage();
    expect(first.items).toHaveLength(20);
    expect(first.nextCursor).toBeTruthy();
    const second = await fetchPage(first.nextCursor!);
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeTruthy();
    const third = await fetchPage(second.nextCursor!);
    expect(third.items).toHaveLength(1);
    expect(third.nextCursor).toBeNull();
    const ids = [...first.items, ...second.items, ...third.items].map((item) => item.id);
    expect(ids).toHaveLength(22);
    expect(new Set(ids).size).toBe(22);
    const count = await request(app.getHttpServer()).get('/notifications/unread-count')
      .auth(boundaryToken, { type: 'bearer' }).expect(200);
    expect(count.body).toEqual({ count: 22 });
    const service = app.get(NotificationsService);
    await expect(service.unread(String(boundaryViewer), docs.length)).resolves.toEqual({ count: 22 });
    await expect(service.unread(String(boundaryViewer), docs.length - 1))
      .rejects.toThrow('Notification count scan limit exceeded');
  } finally {
    await db.collection('notifications').deleteMany({ recipientId: boundaryViewer });
    await db.collection('sessions').deleteOne({ userId: boundaryViewer });
    await db.collection('users').deleteOne({ _id: boundaryViewer });
  }
});
