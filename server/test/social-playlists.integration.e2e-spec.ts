import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { ObjectId, type Db } from 'mongodb';
import { Types, type Connection } from 'mongoose';
import { createHash, randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PasswordService } from '../src/auth/password.service.js';
import { ApiErrorFilter } from '../src/common/api-error.filter.js';
import { assertIsolatedTestDatabase } from '../src/common/test-database.js';
import type { FriendRelationship } from '../src/friends/friends.contract.js';
import type { NotificationsPage } from '../src/notifications/notifications.contract.js';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import type {
  PlaylistLink,
  PlaylistView,
} from '../src/playlists/playlists.contract.js';
import { socialRelationsMigration } from '../src/scripts/migrations/007-social-relations.js';

assertIsolatedTestDatabase(new URL(process.env.MONGODB_URI!).pathname.slice(1));

function createActor() {
  const id = new ObjectId();
  return {
    id,
    username: `social_${id.toHexString()}`,
    token: randomBytes(32).toString('base64url'),
  };
}

let app: INestApplication;
let db: Db;
let alice: ReturnType<typeof createActor>;
let bob: ReturnType<typeof createActor>;

const api = () => request(app.getHttpServer());
const auth = (
  actor: { token: string },
  method: 'get' | 'post' | 'put' | 'delete',
  path: string,
) => api()[method](path).auth(actor.token, { type: 'bearer' });
const inbox = async (
  actor: { token: string },
  count = 20,
): Promise<NotificationsPage> =>
  (
    await auth(actor, 'get', '/notifications')
      .query({ count })
      .expect(200)
      .expect('Cache-Control', 'private, no-store')
  ).body;

beforeAll(async () => {
  app = (
    await Test.createTestingModule({ imports: [AppModule] }).compile()
  ).createNestApplication();
  app.useGlobalFilters(new ApiErrorFilter());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.init();
  db = app.get<{ db: Db }>(getConnectionToken()).db;
  await socialRelationsMigration.finalize?.(db);
});

beforeEach(async () => {
  alice = createActor();
  bob = createActor();
  await db.collection('users').insertMany(
    [alice, bob].map(({ id, username }) => ({
      _id: id,
      username,
      displayName: username,
      role: 'user',
      disabled: false,
    })),
  );
  await db.collection('sessions').insertMany(
    [alice, bob].map(({ id, token }) => ({
      userId: id,
      tokenHash: createHash('sha256').update(token).digest('hex'),
      revokedAt: null,
      expiresAt: new Date(Date.now() + 600_000),
    })),
  );
});

afterEach(async () => {
  const ids = { $in: [alice.id, bob.id] };
  await Promise.all([
    db.collection('playlists').deleteMany({ ownerId: ids }),
    db.collection('notifications').deleteMany({ recipientId: ids }),
    db.collection('comments').deleteMany({ authorId: ids }),
    db.collection('tracks').deleteMany({ ownerId: ids }),
    db
      .collection('social_relations')
      .deleteMany({ userLowId: ids, userHighId: ids }),
    db.collection('friend_request_counters').deleteMany({ userId: ids }),
    db.collection('sessions').deleteMany({ userId: ids }),
    db.collection('users').deleteMany({ _id: ids }),
  ]);
});

afterAll(async () => {
  await app?.close();
});

async function createTrack(name: string) {
  const { insertedId } = await db.collection('tracks').insertOne({
    name,
    ownerId: alice.id,
    lifecycle: 'active',
    audio: 'fixture.mp3',
  });
  return insertedId;
}

async function addComment(trackId: ObjectId) {
  const response = await auth(
    bob,
    'post',
    `/tracks/${trackId.toHexString()}/comments`,
  )
    .send({ text: 'Fixture comment' })
    .expect(201);
  return new ObjectId(response.body._id);
}

it('commits one crossing friend request and hides the friendship and acceptance after blocking', async () => {
  const [fromAlice, fromBob] = await Promise.all([
    auth(alice, 'post', '/friends/requests').send({
      targetUserId: String(bob.id),
    }),
    auth(bob, 'post', '/friends/requests').send({
      targetUserId: String(alice.id),
    }),
  ]);
  expect([fromAlice.status, fromBob.status].sort((a, b) => a - b)).toEqual([
    201, 409,
  ]);
  const [sender, recipient, created] =
    fromAlice.status === 201
      ? ([alice, bob, fromAlice] as const)
      : ([bob, alice, fromBob] as const);
  const pending: FriendRelationship = created.body;
  expect(pending).toMatchObject({ status: 'outgoing', revision: 1 });
  expect(pending.requestId).toBeTruthy();
  expect(
    await db
      .collection('social_relations')
      .find({ userLowId: alice.id, userHighId: bob.id })
      .toArray(),
  ).toMatchObject([
    {
      status: 'pending',
      requestId: pending.requestId,
      requesterId: sender.id,
      recipientId: recipient.id,
    },
  ]);
  expect(
    await db
      .collection('friend_request_counters')
      .find({
        userId: { $in: [alice.id, bob.id] },
        day: { $ne: '*' },
      })
      .toArray(),
  ).toMatchObject([{ userId: sender.id, count: 1 }]);
  expect((await inbox(recipient)).items).toMatchObject([
    { kind: 'friend.requested' },
  ]);
  expect((await inbox(sender)).items).toEqual([]);

  const acceptPath = `/friends/requests/${pending.requestId}/accept`;
  await auth(sender, 'post', acceptPath).expect(403);
  const accepted: FriendRelationship = (
    await auth(recipient, 'post', acceptPath).expect(200)
  ).body;
  expect(accepted).toMatchObject({ status: 'friends', revision: 2 });
  await auth(recipient, 'post', acceptPath).expect(409);
  expect((await inbox(recipient)).items).toEqual([]);
  const acceptedInbox = await inbox(sender);
  expect(acceptedInbox.items).toMatchObject([{ kind: 'friend.accepted' }]);

  const blockPath = `/friends/blocks/${sender.id.toHexString()}`;
  await auth(recipient, 'put', blockPath)
    .query({ expectedRevision: pending.revision })
    .expect(409);
  await auth(recipient, 'put', blockPath)
    .query({ expectedRevision: accepted.revision })
    .expect(204);
  await auth(sender, 'get', '/friends').expect(200, {
    items: [],
    nextCursor: null,
  });
  await auth(recipient, 'get', '/friends').expect(200, {
    items: [],
    nextCursor: null,
  });
  const blocked = await auth(recipient, 'get', '/friends/blocks').expect(200);
  expect(blocked.body.items).toMatchObject([
    {
      id: String(sender.id),
      relationship: { status: 'blocked_by_me', revision: 3 },
    },
  ]);
  await auth(sender, 'post', '/friends/requests')
    .send({ targetUserId: String(recipient.id) })
    .expect(404);
  await auth(recipient, 'post', '/friends/requests')
    .send({ targetUserId: String(sender.id) })
    .expect(404);
  expect((await inbox(sender)).items).toEqual([]);
  await auth(sender, 'get', '/notifications/unread-count').expect(200, {
    count: 0,
  });
  await auth(
    sender,
    'put',
    `/notifications/${acceptedInbox.items[0].id}/read`,
  ).expect(404);
  await auth(recipient, 'delete', blockPath)
    .query({ expectedRevision: 3 })
    .expect(204);
  await auth(sender, 'get', '/friends').expect(200, {
    items: [],
    nextCursor: null,
  });
  expect((await inbox(sender)).items).toEqual(acceptedInbox.items);
});

it('preserves one notification and its first read timestamp when a source event is recorded again', async () => {
  const trackId = await createTrack('Commented track');
  const commentId = await addComment(trackId);
  const unread = await inbox(alice);
  expect(unread.items).toMatchObject([
    { kind: 'track.commented', commentId: String(commentId), readAt: null },
  ]);
  await auth(alice, 'get', '/notifications/unread-count').expect(200, {
    count: 1,
  });
  const readPath = `/notifications/${unread.items[0].id}/read`;
  await auth(bob, 'put', readPath).expect(404);
  await auth(alice, 'put', readPath).expect(204);
  const read = await inbox(alice);
  expect(read.items[0].readAt).toEqual(expect.any(String));

  const eventKey = `track.commented:${commentId.toHexString()}`;
  const service = app.get(NotificationsService);
  const connection = app.get<Connection>(getConnectionToken());
  await connection.transaction(async (session) => {
    await service.record(
      {
        eventKey,
        kind: 'track.commented',
        actorId: new Types.ObjectId(String(bob.id)),
        recipientId: new Types.ObjectId(String(alice.id)),
        trackId: new Types.ObjectId(String(trackId)),
        commentId: new Types.ObjectId(String(commentId)),
      },
      session,
      new Date(0),
    );
  });

  await auth(alice, 'put', readPath).expect(204);
  expect(await inbox(alice)).toEqual(read);
  await auth(alice, 'get', '/notifications/unread-count').expect(200, {
    count: 0,
  });
  expect(
    await db
      .collection('notifications')
      .countDocuments({ recipientId: alice.id }),
  ).toBe(1);
});

it('filters removed comments and tracks before notification pagination and read mutations', async () => {
  const keptTrack = await createTrack('Still available');
  const removedTrack = await createTrack('Later removed');
  const keptComment = await addComment(keptTrack);
  const removedComment = await addComment(removedTrack);
  const newest = await inbox(alice, 1);
  expect(newest.items).toMatchObject([{ commentId: String(removedComment) }]);
  expect(newest.nextCursor).toBeTruthy();
  await auth(bob, 'get', '/notifications')
    .query({ cursor: newest.nextCursor })
    .expect(400);
  await auth(bob, 'delete', `/comments/${removedComment.toHexString()}`).expect(
    200,
  );
  await auth(alice, 'put', `/notifications/${newest.items[0].id}/read`).expect(
    404,
  );

  const nextComment = await addComment(removedTrack);
  const beforeDeletion = await inbox(alice, 1);
  expect(beforeDeletion.items).toMatchObject([
    { commentId: String(nextComment) },
  ]);
  await db
    .collection('tracks')
    .updateOne({ _id: removedTrack }, { $set: { lifecycle: 'deleted' } });
  await auth(
    alice,
    'put',
    `/notifications/${beforeDeletion.items[0].id}/read`,
  ).expect(404);
  const remaining = await inbox(alice, 1);
  expect(remaining.items).toMatchObject([{ commentId: String(keptComment) }]);
  expect(remaining.nextCursor).toBeNull();
  await auth(alice, 'get', '/notifications/unread-count').expect(200, {
    count: 1,
  });
  expect(
    await db
      .collection('notifications')
      .countDocuments({ recipientId: alice.id }),
  ).toBe(3);
});

it('isolates private playlists across a session switch and commits one concurrent revision', async () => {
  await api().get('/playlists').expect(401);
  const original: PlaylistView = (
    await auth(alice, 'post', '/playlists')
      .send({ name: 'Private playlist', trackIds: [] })
      .expect(201)
  ).body;
  expect(original).toMatchObject({
    ownerId: String(alice.id),
    visibility: 'private',
    revision: 0,
  });
  const path = `/playlists/${original.id}`;
  const edits = await Promise.all(
    ['First edit', 'Second edit'].map((name) =>
      auth(alice, 'put', path).send({
        name,
        trackIds: [],
        expectedRevision: original.revision,
      }),
    ),
  );
  expect(edits.map(({ status }) => status).sort((a, b) => a - b)).toEqual([
    200, 409,
  ]);
  const winner: PlaylistView = edits.find(({ status }) => status === 200)!.body;
  expect(winner.revision).toBe(original.revision + 1);
  await auth(alice, 'get', path)
    .expect(200, winner)
    .expect('Cache-Control', 'private, no-store');

  await addComment(await createTrack('Private inbox track'));
  expect((await inbox(alice)).items).toHaveLength(1);
  await auth(alice, 'post', '/auth/logout').expect(204);
  await auth(alice, 'get', path).expect(401);
  await auth(alice, 'get', '/notifications').expect(401);

  const password = randomBytes(24).toString('base64url');
  const passwordHash = await app.get(PasswordService).hash(password);
  await db
    .collection('users')
    .updateOne({ _id: bob.id }, { $set: { passwordHash } });
  const switched = await api()
    .post('/auth/login')
    .send({ username: bob.username, password })
    .expect(200);
  expect(switched.body.user.id).toBe(String(bob.id));
  const otherSession = { token: switched.body.token as string };
  await auth(otherSession, 'get', '/playlists').expect(200, { items: [] });
  await auth(otherSession, 'get', path).expect(404);
  await auth(otherSession, 'put', path)
    .send({
      name: 'Foreign edit',
      trackIds: [],
      expectedRevision: winner.revision,
    })
    .expect(404);
  await auth(otherSession, 'put', `${path}/sharing`)
    .send({ visibility: 'link', expectedRevision: winner.revision })
    .expect(404);
  expect(await inbox(otherSession)).toEqual({ items: [], nextCursor: null });
  expect(
    await db
      .collection('playlists')
      .findOne({ _id: new ObjectId(original.id) }),
  ).toMatchObject({
    ownerId: alice.id,
    name: winner.name,
    revision: winner.revision,
  });
});

it('revokes and reissues read-only playlist links with new tokens and hides removed track details', async () => {
  const trackIds = [
    String(await createTrack('Retained track')),
    String(await createTrack('Removed track')),
  ];
  const playlist: PlaylistView = (
    await auth(alice, 'post', '/playlists')
      .send({ name: 'Shared playlist', trackIds })
      .expect(201)
  ).body;
  const sharingPath = `/playlists/${playlist.id}/sharing`;
  const sharedPath = (token: string | null) => `/playlists/shared/${token}`;

  const first: PlaylistLink = (
    await auth(alice, 'put', sharingPath)
      .send({ visibility: 'link', expectedRevision: playlist.revision })
      .expect(200)
  ).body;
  expect(first).toMatchObject({
    token: expect.stringMatching(/^[\w-]{43}$/),
    revision: 1,
  });
  const shared: PlaylistView = (
    await api()
      .get(sharedPath(first.token))
      .expect(200)
      .expect('Cache-Control', 'private, no-store')
  ).body;
  expect(shared.entries.map(({ track }) => track?._id)).toEqual(trackIds);
  await auth(bob, 'get', `/playlists/${playlist.id}`).expect(404);
  await auth(alice, 'put', sharingPath)
    .send({ visibility: 'private', expectedRevision: playlist.revision })
    .expect(409);
  await api().get(sharedPath(first.token)).expect(200);

  await db
    .collection('tracks')
    .updateOne(
      { _id: new ObjectId(trackIds[1]) },
      { $set: { lifecycle: 'deleted' } },
    );
  const filtered: PlaylistView = (
    await api().get(sharedPath(first.token)).expect(200)
  ).body;
  expect(filtered.entries).toMatchObject([
    { trackId: trackIds[0], track: { _id: trackIds[0] } },
    { trackId: trackIds[1], track: null },
  ]);

  const rotated: PlaylistLink = (
    await auth(alice, 'put', sharingPath)
      .send({ visibility: 'link', expectedRevision: first.revision })
      .expect(200)
  ).body;
  expect(rotated).toMatchObject({
    token: expect.stringMatching(/^[\w-]{43}$/),
    revision: 2,
  });
  expect(rotated.token).not.toBe(first.token);
  await api().get(sharedPath(first.token)).expect(404);
  await api().get(sharedPath(rotated.token)).expect(200);

  const revoked: PlaylistLink = (
    await auth(alice, 'put', sharingPath)
      .send({ visibility: 'private', expectedRevision: rotated.revision })
      .expect(200)
  ).body;
  expect(revoked).toEqual({ token: null, revision: 3 });
  await api().get(sharedPath(rotated.token)).expect(404);

  const reissued: PlaylistLink = (
    await auth(alice, 'put', sharingPath)
      .send({ visibility: 'link', expectedRevision: revoked.revision })
      .expect(200)
  ).body;
  expect(reissued).toMatchObject({
    token: expect.stringMatching(/^[\w-]{43}$/),
    revision: 4,
  });
  expect([first.token, rotated.token]).not.toContain(reissued.token);
  await api().get(sharedPath(reissued.token)).expect(200);
  await api().get(sharedPath(rotated.token)).expect(404);
  await api().get(sharedPath(first.token)).expect(404);
});
