import { afterAll, beforeAll, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { ObjectId, type Db, type Filter } from 'mongodb';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { ApiErrorFilter } from '../src/common/api-error.filter.js';
import { env } from '../src/common/env.js';
import { fieldEncryption } from '../src/common/field-encryption-config.js';
import { assertIsolatedTestDatabase } from '../src/common/test-database.js';
import {
  appendDeletionLedger,
  applyAccountDeletion,
  collectAccountExport,
  createDeletionLedgerEntry,
  normalizePrivacyUsername,
  planAccountDeletion,
  planLedgerReapplication,
  readDeletionLedger,
  reapplyLedgerDeletions,
  writePrivateJsonFile,
} from '../src/scripts/lib/privacy-operations.js';

assertIsolatedTestDatabase(new URL(process.env.MONGODB_URI!).pathname.slice(1));

type Row = { _id?: ObjectId | string; [key: string]: unknown };
let app: INestApplication;
let db: Db;
let tempRoot: string;
let encryptionKeyHex: string;
let encryptionKeyBase64: string;
let keyringFile: string;
const originalFieldEncryption = { ...env.fieldEncryption };

const suffix = randomBytes(4).toString('hex');
const ownerUsername = `privacy_owner_${suffix}`;
const otherUsername = `privacy_other_${suffix}`;
const adminUsername = `privacy_admin_${suffix}`;
const ownerId = new ObjectId();
const otherId = new ObjectId();
const adminId = new ObjectId();
const ownerToken = randomBytes(32).toString('base64url');
const otherToken = randomBytes(32).toString('base64url');
const adminToken = randomBytes(32).toString('base64url');
const ownerTrackIds = [new ObjectId(), new ObjectId()];
const otherTrackId = new ObjectId();
const uploadOperationId = randomUUID();
const uploadAudioKey = `${randomUUID()}.mp3`;
const uploadPictureKey = `${randomUUID()}.png`;
const ownerCommentOnOther = new ObjectId();
const otherCommentOnOwner = new ObjectId();
const ownerReportId = new ObjectId();
const ownerFindingId = `${ownerId.toHexString()}:${ownerTrackIds[0].toHexString()}`;
const legacyFindingId = `${ownerId.toHexString()}:${ownerTrackIds[1].toHexString()}`;
const ownerRecoveryEmail = 'owner@example.test';
const legacyTokenEmail = 'legacy-token@example.test';
const ownerNote = 'Synthetic private note';
const legacyNote = 'Legacy unencrypted private note';
const ownerMfaSecret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const ownerRecoveryCode = 'ABCD-EF01-2345-6789';
const ownerRecoveryHash = createHash('sha256').update(ownerRecoveryCode.replaceAll('-', '')).digest('hex');
const ownerAuditMarker = 'ADMIN_AUDIT_PRIVATE_MARKER';
const ownerChallengeId = new ObjectId();
const ownerConfirmationId = new ObjectId();
const ownerAuditId = new ObjectId();
const legacyRecoveryId = new ObjectId();
const cleanupUserIds = [ownerId, otherId, adminId];
const cleanupTrackIds = [ownerTrackIds[0], ownerTrackIds[1], otherTrackId];
const cleanupExtraIds: string[] = [legacyFindingId, ownerFindingId];

const ownerWearId = `${ownerId.toHexString()}:${ownerTrackIds[0].toHexString()}`;
const ownerPlaylistId = new ObjectId();
const ownerFavoriteId = new ObjectId();
const ownerListenId = new ObjectId();
const ownerRelationId = new ObjectId();
const ownerCounterId = new ObjectId();
const ownerNotificationId = new ObjectId();
const otherNotificationId = new ObjectId();
const ownerRecoveryId = new ObjectId();
const ownerSessionId = new ObjectId();
const otherSessionId = new ObjectId();
const adminSessionId = new ObjectId();
const secrets = [
  'PASSWORD_HASH_SECRET_OWNER',
  'RECOVERY_TOKEN_HASH_SECRET_OWNER',
  'PLAYLIST_TOKEN_HASH_SECRET_OWNER',
  'QUEUE_MUTATION_HASH_SECRET_OWNER',
  ownerToken,
  otherToken,
  adminToken,
  ownerMfaSecret,
  ownerRecoveryCode,
  ownerRecoveryHash,
  ownerAuditMarker,
];

function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

async function seedSyntheticData() {
  const now = new Date();
  await db.collection<Row>('users').insertMany([
    {
      _id: ownerId, username: ownerUsername, displayName: 'Synthetic Owner', preferredLocale: 'ru', role: 'user', disabled: false,
      recoveryEmail: fieldEncryption()!.encrypt(ownerRecoveryEmail, 'users.recoveryEmail', `user:${ownerId.toHexString()}`), recoveryVerifiedAt: now, recoveryNextAt: now, quotaReady: true,
      quotaEntries: [{ operationId: uploadOperationId, bytes: 42, state: 'committed', trackId: ownerTrackIds[0] }],
      mfaEnabled: true, mfaSecret: fieldEncryption()!.encrypt(ownerMfaSecret, 'users.mfaSecret', `user:${ownerId.toHexString()}`),
      mfaEnabledAt: now, mfaLastStep: 12, mfaRecoveryHashes: [ownerRecoveryHash],
      sessionWriteRevision: 4, passwordHash: { secret: secrets[0] },
    },
    {
      _id: otherId, username: otherUsername, displayName: 'Synthetic Other', preferredLocale: 'en', role: 'user', disabled: false,
      passwordHash: { secret: 'PASSWORD_HASH_SECRET_OTHER' },
    },
    {
      _id: adminId, username: adminUsername, displayName: 'Synthetic Moderator', preferredLocale: 'en', role: 'admin', disabled: false,
      mfaEnabled: true, mfaEnabledAt: now,
      passwordHash: { secret: 'PASSWORD_HASH_SECRET_ADMIN' },
    },
  ]);
  await db.collection<Row>('sessions').insertMany([
    { _id: ownerSessionId, userId: ownerId, tokenHash: tokenHash(ownerToken), expiresAt: new Date(Date.now() + 600000), revokedAt: null },
    { _id: otherSessionId, userId: otherId, tokenHash: tokenHash(otherToken), expiresAt: new Date(Date.now() + 600000), revokedAt: null },
    { _id: adminSessionId, userId: adminId, tokenHash: tokenHash(adminToken), expiresAt: new Date(Date.now() + 600000), revokedAt: null },
  ]);
  await db.collection<Row>('recoverytokens').insertMany([
    {
      _id: ownerRecoveryId, userId: ownerId, purpose: 'reset',
      email: fieldEncryption()!.encrypt(ownerRecoveryEmail, 'recoverytokens.email', `user:${ownerId.toHexString()}:reset`),
      tokenHash: secrets[1], expiresAt: new Date(Date.now() + 600000),
    },
    {
      _id: legacyRecoveryId, userId: ownerId, purpose: 'verify', email: legacyTokenEmail,
      tokenHash: 'f'.repeat(64), expiresAt: new Date(Date.now() + 600000),
    },
  ]);
  await db.collection<Row>('mfa_challenges').insertOne({
    _id: ownerChallengeId, tokenHash: 'c'.repeat(64), userId: ownerId, role: 'user', expectedRevision: 4,
    expiresAt: new Date(Date.now() + 300000), attempts: 0, createdAt: now,
  });
  await db.collection<Row>('auth_confirmations').insertOne({
    _id: ownerConfirmationId, tokenHash: 'd'.repeat(64), userId: ownerId,
    sessionTokenHash: tokenHash(ownerToken), role: 'user', expiresAt: new Date(Date.now() + 300000),
  });
  await db.collection<Row>('adminaudit').insertOne({
    _id: ownerAuditId, at: now, action: 'fixture.audit', actorId: ownerId.toHexString(),
    targetType: 'user', targetId: ownerId.toHexString(), metadata: { marker: ownerAuditMarker },
  });
  await db.collection<Row>('tracks').insertMany([
    {
      _id: ownerTrackIds[0], name: 'Owner Track One', artist: 'Synthetic Artist', album: 'Synthetic Album',
      text: 'Synthetic lyrics of owner', genres: ['ambient'], lifecycle: 'active', audio: uploadAudioKey, picture: uploadPictureKey,
      listens: 7, ownerId, duration: 123, publishedAt: now,
    },
    {
      _id: ownerTrackIds[1], name: 'Owner Track Two', artist: 'Synthetic Artist', lifecycle: 'active',
      audio: `${randomUUID()}.mp3`, listens: 2, ownerId, publishedAt: now,
    },
    {
      _id: otherTrackId, name: 'Other Public Track', artist: 'Other Artist', lifecycle: 'active',
      audio: `${randomUUID()}.mp3`, listens: 3, ownerId: otherId, publishedAt: now,
    },
  ]);
  await db.collection<Row>('playlists').insertOne({
    _id: ownerPlaylistId, ownerId, name: 'Owner Private Playlist', trackIds: [ownerTrackIds[0].toHexString()],
    visibility: 'link', tokenHash: secrets[2], revision: 2, createdAt: now, updatedAt: now,
  });
  await db.collection<Row>('accountfavorites').insertOne({ _id: ownerFavoriteId, userId: ownerId, trackId: ownerTrackIds[0] });
  await db.collection<Row>('accountlistens').insertOne({
    _id: ownerListenId, userId: ownerId, trackId: ownerTrackIds[0], playbackId: randomUUID(),
    listenedAt: now, resultingListens: 7,
  });
  await db.collection<Row>('queues').insertMany([
    {
      userId: ownerId, revision: 3, entries: [{
        source: 'manual', entryId: randomUUID(), trackId: ownerTrackIds[0],
        display: { name: 'Owner Track One', artist: 'Synthetic Artist' },
      }], lastMutationId: randomUUID(), lastMutationHash: secrets[3], createdAt: now, updatedAt: now,
    },
    {
      userId: otherId, revision: 1, entries: [{
        source: 'manual', entryId: randomUUID(), trackId: ownerTrackIds[0],
        display: { name: 'Owner Track One', artist: 'Synthetic Artist' },
      }], lastMutationId: null, lastMutationHash: null, createdAt: now, updatedAt: now,
    },
  ]);
  await db.collection<Row>('musicfindingentries').insertMany([
    {
      _id: ownerFindingId,
      note: fieldEncryption()!.encrypt(ownerNote, 'musicfindings.note', `musicfinding:${ownerFindingId}`),
      stamps: ['rediscovered', 'safekeeping'],
    },
    { _id: legacyFindingId, note: legacyNote, stamps: ['safekeeping'] },
  ]);
  await db.collection<Row>('artworkwearresets').insertOne({ _id: ownerWearId, resetAt: now });
  await db.collection<Row>('comments').insertMany([
    { _id: ownerCommentOnOther, authorId: ownerId, track_id: otherTrackId, username: ownerUsername, text: 'Owner comment on other track', rating: 8, createdAt: now, updatedAt: now },
    { _id: otherCommentOnOwner, authorId: otherId, track_id: ownerTrackIds[0], username: otherUsername, text: 'Other comment on owner track', createdAt: now, updatedAt: now },
  ]);
  await db.collection<Row>('trackreports').insertOne({
    _id: ownerReportId, trackId: otherTrackId, reporterId: ownerId,
    reason: 'Synthetic owner complaint', state: 'open', createdAt: now,
  });
  await db.collection<Row>('social_relations').insertOne({
    _id: ownerRelationId, userLowId: ownerId.toHexString() < otherId.toHexString() ? ownerId : otherId, userHighId: ownerId.toHexString() < otherId.toHexString() ? otherId : ownerId,
    status: 'accepted', requesterId: ownerId, recipientId: otherId, requestedAt: now, acceptedAt: now,
    blockedByLow: false, blockedByHigh: false, revision: 2, createdAt: now, updatedAt: now,
  });
  await db.collection<Row>('friend_request_counters').insertOne({ _id: ownerCounterId, userId: ownerId, day: '2026-12-26', count: 1 });
  await db.collection<Row>('notifications').insertMany([
    {
      _id: ownerNotificationId, eventKey: `privacy:owner:${suffix}`, kind: 'friend.accepted',
      recipientId: ownerId, actorId: otherId, createdAt: now, readAt: null,
    },
    {
      _id: otherNotificationId, eventKey: `privacy:other:${suffix}`, kind: 'track.commented',
      recipientId: otherId, actorId: ownerId, trackId: ownerTrackIds[0], commentId: otherCommentOnOwner, createdAt: now, readAt: null,
    },
  ]);
  await db.collection<Row>('mediaoperations').insertOne({
    _id: new ObjectId(), operationId: uploadOperationId, kind: 'upload', trackId: ownerTrackIds[0],
    audioKey: uploadAudioKey, pictureKey: uploadPictureKey, stageDirectory: uploadOperationId, ownerId,
    state: 'done', result: 'published', attempts: 1, nextAttemptAt: now, derivedCleaned: true,
    metadata: { audioDurationSeconds: 123, audioSizeBytes: 42 },
    upload: {
      name: 'Owner Track One', artist: 'Synthetic Artist', text: 'Synthetic lyrics of owner',
      audioName: 'original-private-audio.wav', pictureName: 'original-private-cover.png',
      audioSize: 42, pictureSize: 12, catalogMetadata: { source: 'synthetic' },
    },
    createdAt: now, updatedAt: now,
  });
  await db.collection<Row>('trackreports').createIndex(
    { trackId: 1, reporterId: 1 }, { unique: true, name: 'track_report_actor_unique' },
  );
}

async function restoreOwnerArchive(snapshot: Record<string, Row[]>) {
  const uid = ownerId.toHexString();
  const owned = { $in: ownerTrackIds };
  const filters: Record<string, Filter<Row>> = {
    users: { _id: ownerId },
    sessions: { userId: ownerId },
    recoverytokens: { userId: ownerId },
    mfa_challenges: { userId: ownerId },
    auth_confirmations: { userId: ownerId },
    playlists: { ownerId },
    accountfavorites: { userId: ownerId },
    accountlistens: { userId: ownerId },
    queues: { userId: ownerId },
    artworkwearresets: { _id: { $regex: `^${uid}:` } },
    musicfindingentries: { _id: { $regex: `^${uid}:` } },
    comments: { $or: [{ authorId: ownerId }, { track_id: owned }] },
    trackreports: { $or: [{ reporterId: ownerId }, { trackId: owned }] },
    notifications: { $or: [{ recipientId: ownerId }, { actorId: ownerId }, { trackId: owned }] },
    social_relations: { $or: [{ userLowId: ownerId }, { userHighId: ownerId }] },
    friend_request_counters: { userId: ownerId },
    tracks: { ownerId },
    mediaoperations: { $or: [{ ownerId }, { trackId: owned }] },
  };
  for (const [collection, filter] of Object.entries(filters)) {
    await db.collection<Row>(collection).deleteMany(filter);
    if (snapshot[collection]?.length) await db.collection<Row>(collection).insertMany(snapshot[collection]);
  }
  await db.collection<Row>('cacheevents').deleteMany({ trackId: owned });
}

async function snapshotOwnerArchive(): Promise<Record<string, Row[]>> {
  const uid = ownerId.toHexString();
  const owned = { $in: ownerTrackIds };
  const filters: Record<string, Filter<Row>> = {
    users: { _id: ownerId },
    sessions: { userId: ownerId },
    recoverytokens: { userId: ownerId },
    mfa_challenges: { userId: ownerId },
    auth_confirmations: { userId: ownerId },
    playlists: { ownerId },
    accountfavorites: { userId: ownerId },
    accountlistens: { userId: ownerId },
    queues: { userId: ownerId },
    artworkwearresets: { _id: { $regex: `^${uid}:` } },
    musicfindingentries: { _id: { $regex: `^${uid}:` } },
    comments: { $or: [{ authorId: ownerId }, { track_id: owned }] },
    trackreports: { $or: [{ reporterId: ownerId }, { trackId: owned }] },
    notifications: { $or: [{ recipientId: ownerId }, { actorId: ownerId }, { trackId: owned }] },
    social_relations: { $or: [{ userLowId: ownerId }, { userHighId: ownerId }] },
    friend_request_counters: { userId: ownerId },
    tracks: { ownerId },
    mediaoperations: { $or: [{ ownerId }, { trackId: owned }] },
  };
  const snapshot: Record<string, Row[]> = {};
  for (const [collection, filter] of Object.entries(filters)) {
    snapshot[collection] = await db.collection<Row>(collection).find(filter).toArray();
  }
  return snapshot;
}

beforeAll(async () => {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), 'gurach-privacy-test-'));
  await chmod(tempRoot, 0o700);
  encryptionKeyHex = randomBytes(32).toString('hex');
  encryptionKeyBase64 = Buffer.from(encryptionKeyHex, 'hex').toString('base64url');
  keyringFile = path.join(tempRoot, 'field-keyring.json');
  await writeFile(keyringFile, JSON.stringify({ active: 'k1', keys: { k1: encryptionKeyHex } }), { mode: 0o600 });
  await chmod(keyringFile, 0o600);
  Object.assign(env, { fieldEncryption: { keyringFile, keyringBase64: undefined } });
  expect(fieldEncryption()?.activeKeyId).toBe('k1');
  app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
  app.useGlobalFilters(new ApiErrorFilter());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.init();
  db = app.get(getConnectionToken()).db;
  await seedSyntheticData();
});

afterAll(async () => {
  const users = [...cleanupUserIds];
  const tracks = [...cleanupTrackIds];
  const collections = [
    'compat_placeholder', 'users', 'sessions', 'recoverytokens', 'mfa_challenges', 'auth_confirmations', 'adminaudit',
    'playlists', 'accountfavorites', 'accountlistens',
    'queues', 'artworkwearresets', 'musicfindingentries', 'comments', 'trackreports', 'notifications',
    'social_relations', 'friend_request_counters', 'tracks', 'mediaoperations', 'cacheevents',
  ];
  for (const collection of collections) {
    if (collection === 'compat_placeholder') continue;
    await db.collection(collection).deleteMany({
      $or: [
        { _id: { $in: [...users, ...tracks] } },
        { userId: { $in: users } },
        { ownerId: { $in: users } },
        { reporterId: { $in: users } },
        { actorId: { $in: users } },
        { recipientId: { $in: users } },
        { authorId: { $in: users } },
        { trackId: { $in: tracks } },
        { track_id: { $in: tracks } },
        { userLowId: { $in: users } },
        { userHighId: { $in: users } },
        { username: { $in: [ownerUsername, otherUsername, adminUsername] } },
        { operationId: uploadOperationId },
      ],
    });
  }
  await db.collection<Row>('artworkwearresets').deleteMany({ _id: { $regex: `^(${[ownerId, otherId].map(String).join('|')}):` } });
  await db.collection<Row>('musicfindingentries').deleteMany({ _id: { $regex: `^(${[ownerId, otherId].map(String).join('|')}):` } });
  await db.collection<Row>('musicfindingentries').deleteMany({ _id: { $in: cleanupExtraIds } });
  await db.collection<Row>('notifications').deleteMany({ eventKey: { $regex: `^privacy:` } });
  await db.collection<Row>('adminaudit').deleteMany({ $or: [{ actorId: { $in: users.map(String) } }, { targetId: { $in: users.map(String) } }] });
  Object.assign(env, { fieldEncryption: originalFieldEncryption });
  fieldEncryption();
  await app.close();
  await rm(tempRoot, { recursive: true, force: true });
});

it('exports all account classes privately, decrypts PROD-07 fields and leaks no key material', async () => {
  const rawOwner = await db.collection<Row>('users').findOne({ _id: ownerId });
  expect(String(rawOwner?.recoveryEmail)).toMatch(/^enc:v1:k1:/);
  expect(JSON.stringify(rawOwner)).not.toContain(ownerRecoveryEmail);
  const rawToken = await db.collection<Row>('recoverytokens').findOne({ _id: ownerRecoveryId });
  expect(String(rawToken?.email)).toMatch(/^enc:v1:k1:/);
  expect(JSON.stringify(rawToken)).not.toContain(ownerRecoveryEmail);
  const rawFindings = await db.collection<Row>('musicfindingentries').find({
    _id: { $in: [ownerFindingId, legacyFindingId] },
  }).toArray();
  expect(String(rawFindings.find((row) => row._id === ownerFindingId)?.note)).toMatch(/^enc:v1:k1:/);
  expect(JSON.stringify(rawFindings)).not.toContain(ownerNote);
  expect(String(rawOwner?.mfaSecret)).toMatch(/^enc:v1:k1:/);
  expect(JSON.stringify(rawOwner)).not.toContain(ownerMfaSecret);

  const exported = await collectAccountExport(db, ownerUsername);
  expect(exported).not.toBeNull();
  expect(exported!.account).toMatchObject({
    username: ownerUsername, displayName: 'Synthetic Owner', preferredLocale: 'ru',
    recoveryEmail: ownerRecoveryEmail,
  });
  expect(exported!.playlists).toEqual([expect.objectContaining({
    name: 'Owner Private Playlist', visibility: 'link', hasShareToken: true, revision: 2,
  })]);
  expect(exported!.favorites).toEqual([expect.objectContaining({ trackId: ownerTrackIds[0].toHexString() })]);
  expect(exported!.listens).toHaveLength(1);
  expect(exported!.queue?.entries).toEqual([expect.objectContaining({
    trackId: ownerTrackIds[0].toHexString(), display: { name: 'Owner Track One', artist: 'Synthetic Artist' },
  })]);
  expect(exported!.musicFindings).toHaveLength(2);
  expect(exported!.musicFindings).toEqual(expect.arrayContaining([
    {
      trackId: ownerTrackIds[0].toHexString(), note: ownerNote,
      stamps: ['rediscovered', 'safekeeping'], trackStatus: 'active',
    },
    {
      trackId: ownerTrackIds[1].toHexString(), note: legacyNote,
      stamps: ['safekeeping'], trackStatus: 'active',
    },
  ]));
  expect(exported!.artworkWearResets).toHaveLength(1);
  expect(exported!.uploads).toHaveLength(2);
  expect(exported!.originalMedia).toEqual([expect.objectContaining({
    operationId: uploadOperationId, kind: 'upload', hasStagingDirectory: true,
    originalFileNames: { audioName: 'original-private-audio.wav', pictureName: 'original-private-cover.png' },
  })]);
  expect(exported!.comments).toEqual([expect.objectContaining({
    id: ownerCommentOnOther.toHexString(), text: 'Owner comment on other track',
  })]);
  expect(exported!.reports).toEqual([expect.objectContaining({ reason: 'Synthetic owner complaint', state: 'open' })]);
  expect(exported!.relationships).toEqual([expect.objectContaining({
    otherUserId: otherId.toHexString(), status: 'accepted', blockedByMe: false, requestedByMe: true,
  })]);
  expect(exported!.notifications).toHaveLength(2);
  expect(exported!.recoveryChallenges).toHaveLength(2);
  expect(exported!.recoveryChallenges).toEqual(expect.arrayContaining([
    expect.objectContaining({ purpose: 'reset', email: ownerRecoveryEmail }),
    expect.objectContaining({ purpose: 'verify', email: legacyTokenEmail }),
  ]));
  const serialized = JSON.stringify(exported);
  for (const secret of secrets) expect(serialized).not.toContain(secret);
  for (const keyMaterial of [encryptionKeyHex, encryptionKeyBase64, keyringFile, 'enc:v1:', 'FIELD_ENCRYPTION_KEYRING']) {
    expect(serialized).not.toContain(keyMaterial);
  }
  expect(serialized).not.toContain('quotaEntries');
  expect(serialized).not.toContain('passwordHash');
  for (const forbidden of [ownerMfaSecret, ownerRecoveryCode, ownerRecoveryHash, ownerAuditMarker, 'mfaSecret', 'mfaRecoveryHashes', 'mfa_challenges', 'auth_confirmations', 'adminaudit']) {
    expect(serialized).not.toContain(forbidden);
  }

  const report = path.join(tempRoot, 'export.json');
  await writePrivateJsonFile(report, exported);
  expect((await lstat(report)).mode & 0o777).toBe(0o600);
  await expect(writePrivateJsonFile(report, exported)).rejects.toThrow();
  expect(await collectAccountExport(db, 'privacy_missing_account')).toBeNull();

  const wrongKeyring = path.join(tempRoot, 'wrong-keyring.json');
  await writeFile(wrongKeyring, JSON.stringify({ active: 'k1', keys: { k1: randomBytes(32).toString('hex') } }), { mode: 0o600 });
  await chmod(wrongKeyring, 0o600);
  Object.assign(env, { fieldEncryption: { keyringFile: wrongKeyring, keyringBase64: undefined } });
  await expect(collectAccountExport(db, ownerUsername)).rejects.toThrow(/Unable to decrypt protected export field/);
  Object.assign(env, { fieldEncryption: { keyringFile, keyringBase64: undefined } });
  fieldEncryption();
  expect((await collectAccountExport(db, ownerUsername))?.account.recoveryEmail).toBe(ownerRecoveryEmail);
});

it('deletes the account with tombstones, restores the synthetic archive, and reapplies deletion idempotently', async () => {
  const plan = await planAccountDeletion(db, { username: ownerUsername });
  expect(plan.counts).toMatchObject({
    users: 1, sessions: 1, recoverytokens: 2, mfa_challenges: 1, auth_confirmations: 1, playlists: 1, accountfavorites: 1,
    accountlistens: 1, queues: 1, artworkwearresets: 1, musicfindingentries: 2,
    comments: 2, trackreports: 1, notifications: 2, social_relations: 1,
    friend_request_counters: 1, tracks: 2, mediaoperations: 1,
  });
  expect(await db.collection<Row>('users').countDocuments({ _id: ownerId })).toBe(1);
  expect(await db.collection<Row>('tracks').countDocuments({ _id: ownerTrackIds[0] })).toBe(1);

  const snapshot = await snapshotOwnerArchive();
  expect(snapshot.tracks).toHaveLength(2);
  expect(snapshot.musicfindingentries).toHaveLength(2);

  const ledgerPath = path.join(tempRoot, 'deletion-ledger.json');
  const entry = createDeletionLedgerEntry({
    userId: ownerId.toHexString(), databaseName: db.databaseName,
  });
  const ledger = await appendDeletionLedger(ledgerPath, entry);
  expect(ledger.deletions).toHaveLength(1);
  expect((await lstat(ledgerPath)).mode & 0o777).toBe(0o600);
  const ledgerRaw = await readFile(ledgerPath, 'utf8');
  expect(ledgerRaw).not.toContain(ownerUsername);
  expect(ledgerRaw).not.toContain('usernameHash');
  expect(ledgerRaw).toContain(entry.userId);
  expect(JSON.parse(ledgerRaw)).toMatchObject({ version: 2 });

  const execution = await applyAccountDeletion(db, { userId: ownerId.toHexString() });
  expect(execution.scheduledTrackDeletions).toBe(2);
  expect(execution.insertedCacheEvents).toBe(2);
  expect(execution.counts).toMatchObject({
    users: 1, sessions: 1, recoverytokens: 2, mfa_challenges: 1, auth_confirmations: 1, playlists: 1, accountfavorites: 1,
    accountlistens: 1, queues: 1, tracks: 2, social_relations: 1, friend_request_counters: 1,
  });
  expect(await collectAccountExport(db, ownerUsername)).toBeNull();
  for (const [collection, filter] of [
    ['users', { _id: ownerId }],
    ['sessions', { userId: ownerId }],
    ['recoverytokens', { userId: ownerId }],
    ['mfa_challenges', { userId: ownerId }],
    ['auth_confirmations', { userId: ownerId }],
    ['playlists', { ownerId }],
    ['accountfavorites', { userId: ownerId }],
    ['accountlistens', { userId: ownerId }],
    ['queues', { userId: ownerId }],
    ['artworkwearresets', { _id: { $regex: `^${ownerId.toHexString()}:` } }],
    ['musicfindingentries', { _id: { $regex: `^${ownerId.toHexString()}:` } }],
    ['comments', { authorId: ownerId }],
    ['comments', { track_id: { $in: ownerTrackIds } }],
    ['trackreports', { reporterId: ownerId }],
    ['notifications', { $or: [{ recipientId: ownerId }, { actorId: ownerId }] }],
    ['social_relations', { $or: [{ userLowId: ownerId }, { userHighId: ownerId }] }],
    ['friend_request_counters', { userId: ownerId }],
    ['tracks', { _id: { $in: ownerTrackIds } }],
  ] as [string, Filter<Row>][]) {
    expect(await db.collection<Row>(collection).countDocuments(filter)).toBe(0);
  }

  const redactedUpload = await db.collection<Row>('mediaoperations').findOne({
    kind: 'upload', trackId: ownerTrackIds[0], operationId: uploadOperationId,
  });
  expect(redactedUpload).toMatchObject({
    ownerId: null, state: 'cleanup', lastErrorCode: 'account_deleted',
    upload: { name: '', artist: '', text: '', audioName: '', pictureName: '', audioSize: 0, pictureSize: 0 },
  });
  expect(redactedUpload?.metadata).toBeUndefined();
  const deleteOperations = await db.collection<Row>('mediaoperations').find({
    kind: 'delete', trackId: { $in: ownerTrackIds }, ownerId: null, state: 'cleanup',
  }).toArray();
  expect(deleteOperations.map((operation) => String(operation.trackId)).sort()).toEqual(ownerTrackIds.map(String).sort());
  expect(await db.collection<Row>('cacheevents').countDocuments({
    eventId: { $in: ownerTrackIds.map((id) => `track.deleted:${id.toHexString()}`) }, type: 'track.deleted', state: 'pending',
  })).toBe(2);

  expect(await db.collection<Row>('adminaudit').findOne({ _id: ownerAuditId })).toMatchObject({ metadata: { marker: ownerAuditMarker } });
  expect(await db.collection<Row>('tracks').findOne({ _id: otherTrackId })).toMatchObject({ lifecycle: 'active', ownerId: otherId });
  expect(await db.collection<Row>('sessions').countDocuments({ _id: { $in: [otherSessionId, adminSessionId] } })).toBe(2);
  expect(await db.collection<Row>('comments').countDocuments({ _id: otherCommentOnOwner })).toBe(0);

  await expect(applyAccountDeletion(db, { userId: ownerId.toHexString() })).rejects.toThrow('Account not found');
  expect((await readDeletionLedger(ledgerPath)).deletions).toHaveLength(1);

  await restoreOwnerArchive(snapshot);
  expect(await db.collection<Row>('users').countDocuments({ _id: ownerId })).toBe(1);
  expect(await db.collection<Row>('tracks').countDocuments({ _id: ownerTrackIds[0] })).toBe(1);
  expect(await db.collection<Row>('musicfindingentries').countDocuments({ _id: ownerFindingId })).toBe(1);

  const reappliedLedger = await readDeletionLedger(ledgerPath);
  const reapplyPlan = await planLedgerReapplication(db, reappliedLedger);
  expect(reapplyPlan).toHaveLength(1);
  expect(reapplyPlan[0].counts).toMatchObject({ users: 1, tracks: 2, playlists: 1, musicfindingentries: 2 });
  const reapplied = await reapplyLedgerDeletions(db, reappliedLedger);
  expect(reapplied).toHaveLength(1);
  expect(reapplied[0].scheduledTrackDeletions).toBe(2);
  expect(await db.collection<Row>('users').countDocuments({ _id: ownerId })).toBe(0);
  expect(await db.collection<Row>('tracks').countDocuments({ _id: { $in: ownerTrackIds } })).toBe(0);
  expect(await db.collection<Row>('playlists').countDocuments({ ownerId })).toBe(0);
  expect(await db.collection<Row>('musicfindingentries').countDocuments({ _id: { $in: [ownerFindingId, legacyFindingId] } })).toBe(0);
  expect(await db.collection<Row>('mediaoperations').findOne({ operationId: uploadOperationId })).toMatchObject({
    ownerId: null, state: 'cleanup', upload: { name: '', audioName: '', pictureName: '' },
  });
  expect((await readDeletionLedger(ledgerPath)).deletions).toHaveLength(1);

  // A new account may legitimately reuse the old username; immutable-id-only
  // tombstones must never delete it or honour a legacy username hash.
  const reusedId = new ObjectId();
  cleanupUserIds.push(reusedId);
  const reusedTrackId = new ObjectId();
  cleanupTrackIds.push(reusedTrackId);
  const reusedNoteId = `${reusedId.toHexString()}:${reusedTrackId.toHexString()}`;
  cleanupExtraIds.push(reusedNoteId);
  const reusedPlaylistId = new ObjectId();
  await db.collection<Row>('users').insertOne({
    _id: reusedId, username: ownerUsername, displayName: 'Reused Name', role: 'user', disabled: false,
    passwordHash: { secret: 'REUSED_PASSWORD_SECRET' },
    recoveryEmail: fieldEncryption()!.encrypt('reused@example.test', 'users.recoveryEmail', `user:${reusedId.toHexString()}`),
    recoveryVerifiedAt: new Date(),
  });
  await db.collection<Row>('sessions').insertOne({
    userId: reusedId, tokenHash: 'e'.repeat(64), expiresAt: new Date(Date.now() + 600000), revokedAt: null,
  });
  await db.collection<Row>('tracks').insertOne({
    _id: reusedTrackId, name: 'Reused Track', artist: 'Reused Artist', lifecycle: 'active', audio: 'reused.mp3',
    ownerId: reusedId, listens: 1,
  });
  await db.collection<Row>('musicfindingentries').insertOne({
    _id: reusedNoteId, note: 'Reused account note', stamps: ['handleWithCare'],
  });
  await db.collection<Row>('playlists').insertOne({
    _id: reusedPlaylistId, ownerId: reusedId, name: 'Reused Playlist', trackIds: [], visibility: 'private',
    tokenHash: null, revision: 0, createdAt: new Date(), updatedAt: new Date(),
  });

  const repeat = await reapplyLedgerDeletions(db, reappliedLedger);
  expect(repeat).toHaveLength(1);
  expect(repeat[0].counts).toMatchObject({ users: 0, sessions: 0, tracks: 0, mediaoperations: 0 });
  expect(repeat[0].scheduledTrackDeletions).toBe(0);
  expect(repeat[0].insertedCacheEvents).toBe(0);
  expect(await db.collection<Row>('users').findOne({ _id: reusedId })).toMatchObject({ username: ownerUsername });
  expect(await db.collection<Row>('sessions').countDocuments({ userId: reusedId })).toBe(1);
  expect(await db.collection<Row>('tracks').countDocuments({ _id: reusedTrackId, ownerId: reusedId })).toBe(1);
  expect(await db.collection<Row>('musicfindingentries').countDocuments({ _id: reusedNoteId })).toBe(1);
  expect(await db.collection<Row>('playlists').countDocuments({ _id: reusedPlaylistId, ownerId: reusedId })).toBe(1);

  const legacyLedgerPath = path.join(tempRoot, 'legacy-v1-ledger.json');
  const legacyLedger = {
    version: 1,
    deletions: [{
      deletionId: 'f'.repeat(36),
      userId: ownerId.toHexString(),
      usernameHash: createHash('sha256').update(ownerUsername).digest('hex'),
      deletedAt: new Date().toISOString(),
      sourceDatabase: db.databaseName,
    }],
  };
  await writeFile(legacyLedgerPath, `${JSON.stringify(legacyLedger)}\n`, { mode: 0o600 });
  await chmod(legacyLedgerPath, 0o600);
  const normalizedLegacy = await readDeletionLedger(legacyLedgerPath);
  expect(normalizedLegacy.deletions[0]).not.toHaveProperty('usernameHash');
  expect((await planLedgerReapplication(db, normalizedLegacy)).map((plan) => plan.targetUserId))
    .toEqual([ownerId.toHexString()]);
  await reapplyLedgerDeletions(db, normalizedLegacy);
  expect(await db.collection<Row>('users').findOne({ _id: reusedId })).toMatchObject({ username: ownerUsername });
  expect(await db.collection<Row>('tracks').countDocuments({ _id: reusedTrackId, ownerId: reusedId })).toBe(1);
});

it('handles a complaint, hides moderation fields, removes personal note with unpublish and keeps the decision journal', async () => {
  const auth = (method: 'get' | 'post' | 'put' | 'delete', url: string, token?: string) => {
    const pending = request(app.getHttpServer())[method](url);
    return token ? pending.auth(token, { type: 'bearer' }) : pending;
  };
  const adminConfirmation = async () => {
    const token = randomBytes(32).toString('base64url');
    await db.collection<Row>('auth_confirmations').insertOne({
      tokenHash: tokenHash(token), userId: adminId, sessionTokenHash: tokenHash(adminToken),
      role: 'admin', expiresAt: new Date(Date.now() + 60000),
    });
    return token;
  };

  const notePath = `/account/music-findings/${otherId.toHexString()}/${otherTrackId.toHexString()}`;
  await auth('put', notePath, otherToken).send({ note: 'Note before moderation', stamps: ['rediscovered'] }).expect(200);
  await auth('put', `/account/artwork-wear/${otherTrackId.toHexString()}`, otherToken).expect(200, { count: 0 });
  expect(await db.collection<Row>('musicfindingentries').countDocuments({
    _id: `${otherId.toHexString()}:${otherTrackId.toHexString()}`,
  })).toBe(1);

  await auth('post', `/tracks/${otherTrackId.toHexString()}/reports`).send({ reason: 'Anonymous report' }).expect(401);
  await auth('post', `/tracks/${otherTrackId.toHexString()}/reports`, otherToken).send({ reason: '   ' }).expect(400);
  await auth('post', `/tracks/${new ObjectId().toHexString()}/reports`, otherToken).send({ reason: 'Missing track' }).expect(404);
  const complaint = { reason: 'Synthetic copyright complaint' };
  await auth('post', `/tracks/${otherTrackId.toHexString()}/reports`, otherToken).send(complaint).expect(204);
  await auth('post', `/tracks/${otherTrackId.toHexString()}/reports`, otherToken).send({ reason: 'Duplicate attempt' }).expect(204);
  const storedReports = await db.collection<Row>('trackreports').find({ trackId: otherTrackId, reporterId: otherId }).toArray();
  expect(storedReports).toHaveLength(1);
  expect(storedReports[0]).toMatchObject({ reason: complaint.reason, state: 'open' });

  await auth('get', '/tracks/reports', otherToken).expect(403);
  const adminReports = await auth('get', '/tracks/reports', adminToken).expect(200);
  expect(adminReports.body).toEqual(expect.arrayContaining([
    expect.objectContaining({ trackId: otherTrackId.toHexString(), reporterId: otherId.toHexString(), state: 'open' }),
  ]));
  await auth('post', `/tracks/${otherTrackId.toHexString()}/unpublish`, otherToken)
    .send({ reason: 'Non-admin decision' }).expect(403);

  const moderationReason = 'Synthetic moderation decision with appeal record';
  await auth('post', `/tracks/${otherTrackId.toHexString()}/unpublish`, adminToken)
    .send({ reason: moderationReason }).expect(403);
  const firstDecision = await auth('post', `/tracks/${otherTrackId.toHexString()}/unpublish`, adminToken)
    .set('x-gurach-confirm', await adminConfirmation()).send({ reason: moderationReason }).expect(202);
  const repeatedDecision = await auth('post', `/tracks/${otherTrackId.toHexString()}/unpublish`, adminToken)
    .set('x-gurach-confirm', await adminConfirmation()).send({ reason: moderationReason }).expect(202);
  expect(repeatedDecision.body.operationId).toBe(firstDecision.body.operationId);
  expect(firstDecision.headers['cache-control']).toBeUndefined();

  const moderatedTrack = await db.collection<Row>('tracks').findOne({ _id: otherTrackId });
  expect(moderatedTrack).toMatchObject({
    lifecycle: 'deleting', moderationActorId: adminId, moderationReason,
  });
  expect(moderatedTrack?.moderationRemovedAt).toBeInstanceOf(Date);
  const resolved = await db.collection<Row>('trackreports').findOne({ _id: storedReports[0]._id });
  expect(resolved).toMatchObject({ state: 'removed', moderatorId: adminId });
  expect(resolved?.resolvedAt).toBeInstanceOf(Date);
  expect(await db.collection<Row>('trackreports').countDocuments({ state: 'open', trackId: otherTrackId })).toBe(0);
  expect(await db.collection<Row>('adminaudit').find({ action: 'track.unpublish', actorId: adminId.toHexString(), targetId: otherTrackId.toHexString() }).sort({ at: -1 }).limit(1).toArray())
    .toEqual([expect.objectContaining({ reason: moderationReason, actorUsername: adminUsername })]);

  await auth('get', `/tracks/${otherTrackId.toHexString()}`).expect(404);
  const catalogue = await auth('get', '/tracks?count=100').expect(200);
  expect(JSON.stringify(catalogue.body)).not.toContain(otherTrackId.toHexString());
  expect(JSON.stringify(catalogue.body)).not.toContain(moderationReason);
  const remainingReports = await auth('get', '/tracks/reports', adminToken).expect(200);
  expect(JSON.stringify(remainingReports.body)).not.toContain(otherTrackId.toHexString());

  expect(await db.collection<Row>('musicfindingentries').countDocuments({
    _id: `${otherId.toHexString()}:${otherTrackId.toHexString()}`,
  })).toBe(0);
  expect(await db.collection<Row>('artworkwearresets').countDocuments({
    _id: `${otherId.toHexString()}:${otherTrackId.toHexString()}`,
  })).toBe(0);
  await auth('get', notePath, otherToken).expect(404);
  await auth('get', `/account/artwork-wear/${otherTrackId.toHexString()}`, otherToken).expect(404);
  expect((await auth('get', '/account/statistics', otherToken).expect(200)).body).toMatchObject({ uploadedTracks: 0 });
  const otherExport = await collectAccountExport(db, normalizePrivacyUsername(otherUsername));
  expect(otherExport?.musicFindings).toEqual([]);
});
