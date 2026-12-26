import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { ObjectId, type Db, type Document } from 'mongodb';
import { fieldEncryption } from '../../common/field-encryption-config.js';

export const ISOLATED_PRIVACY_DATABASE = /^gurach_test_[a-zA-Z0-9_-]+$/;
export const PRIVACY_USERNAME = /^[a-z0-9_]{3,32}$/;

type Row = { _id?: ObjectId | string; [key: string]: unknown };

export interface AccountExport {
  formatVersion: 1;
  exportedAt: string;
  account: {
    id: string;
    username: string;
    displayName: string;
    preferredLocale: string | null;
    role: string;
    disabled: boolean;
    createdAt: string | null;
    updatedAt: string | null;
    recoveryEmail: string | null;
    recoveryVerifiedAt: string | null;
  };
  playlists: {
    id: string;
    name: string;
    trackIds: string[];
    visibility: string;
    hasShareToken: boolean;
    revision: number;
    createdAt: string | null;
    updatedAt: string | null;
  }[];
  favorites: { id: string; trackId: string }[];
  listens: { id: string; trackId: string; playbackId: string; listenedAt: string | null; resultingListens: number }[];
  queue: {
    revision: number;
    updatedAt: string | null;
    entries: { entryId: string; trackId: string; source: string; display: { name: string; artist: string | null } }[];
  } | null;
  musicFindings: { trackId: string; note: string; stamps: string[]; trackStatus: 'active' | 'inactive' | 'missing' }[];
  artworkWearResets: { trackId: string; resetAt: string | null }[];
  uploads: {
    id: string;
    name: string;
    artist: string | null;
    album: string | null;
    text: string | null;
    genres: string[];
    lifecycle: string;
    listens: number;
    publishedAt: string | null;
    duration: number | null;
    audioKey: string | null;
    pictureKey: string | null;
  }[];
  originalMedia: {
    operationId: string;
    kind: string;
    trackId: string;
    state: string;
    result: string | null;
    hasStagingDirectory: boolean;
    originalFileNames: { audioName: string | null; pictureName: string | null };
  }[];
  comments: { id: string; trackId: string; text: string; rating: number | null; createdAt: string | null; updatedAt: string | null }[];
  reports: { id: string; trackId: string; reason: string; state: string; createdAt: string | null; resolvedAt: string | null }[];
  relationships: {
    otherUserId: string;
    status: string;
    blockedByMe: boolean;
    requestedByMe: boolean;
    requestedAt: string | null;
    acceptedAt: string | null;
  }[];
  notifications: {
    id: string;
    role: 'recipient' | 'actor' | 'both';
    kind: string;
    otherUserId: string;
    trackId: string | null;
    commentId: string | null;
    createdAt: string | null;
    readAt: string | null;
  }[];
  recoveryChallenges: { purpose: string; email: string; expiresAt: string | null }[];
}

export interface AccountDeletionRequest {
  username?: string;
  userId?: string;
}

export interface DeletionPlan {
  targetUserId: string;
  counts: Record<string, number>;
  ownedTrackIds: string[];
}

export interface DeletionExecution {
  targetUserId: string;
  counts: Record<string, number>;
  scheduledTrackDeletions: number;
  insertedCacheEvents: number;
}

export interface DeletionLedgerEntry {
  deletionId: string;
  userId: string;
  deletedAt: string;
  sourceDatabase: string;
}

export interface DeletionLedger {
  version: 2;
  deletions: DeletionLedgerEntry[];
}

export function assertIsolatedPrivacyDatabase(databaseName: string): void {
  if (!ISOLATED_PRIVACY_DATABASE.test(databaseName)) {
    throw new Error('Privacy operations are restricted to an isolated gurach_test_* database');
  }
}

export function normalizePrivacyUsername(raw: string): string {
  const value = raw.trim().toLowerCase();
  if (!PRIVACY_USERNAME.test(value)) throw new Error('Invalid privacy request username');
  return value;
}

function iso(value: unknown): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
  }
  return null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function textValue(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (value instanceof ObjectId) return value.toHexString();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return fallback;
}

function rowId(value: unknown): string {
  return value instanceof ObjectId ? value.toHexString() : textValue(value);
}

function decryptProtectedExportField(value: unknown, purpose: string, context: string): string | null {
  if (typeof value !== 'string') return null;
  if (value === '') return '';
  const encryption = fieldEncryption();
  if (!encryption) return value;
  try {
    return encryption.decrypt(value, purpose, context);
  } catch {
    throw new Error('Unable to decrypt protected export field');
  }
}

function objectIdOrThrow(userId: string): ObjectId {
  if (!ObjectId.isValid(userId)) throw new Error('Invalid account identifier');
  return new ObjectId(userId);
}

function keyPrefixPattern(userId: ObjectId): RegExp {
  return new RegExp(`^${userId.toHexString()}:`);
}

function keySuffixPattern(trackId: ObjectId): RegExp {
  return new RegExp(`:${trackId.toHexString()}$`);
}

async function findAccountRow(db: Db, username: string): Promise<Row | null> {
  const normalized = normalizePrivacyUsername(username);
  return db.collection<Row>('users').findOne({ username: normalized }, {
    projection: {
      passwordHash: 0,
      quotaEntries: 0,
      quotaReady: 0,
      recoveryNextAt: 0,
      sessionWriteRevision: 0,
      mfaEnabled: 0,
      mfaSecret: 0,
      mfaEnabledAt: 0,
      mfaLastStep: 0,
      mfaRecoveryHashes: 0,
      mfaPendingSecret: 0,
      mfaPendingExpiresAt: 0,
    },
  });
}

export async function collectAccountExport(db: Db, rawUsername: string): Promise<AccountExport | null> {
  const username = normalizePrivacyUsername(rawUsername);
  const user = await findAccountRow(db, username);
  if (!user) return null;
  const userId = objectIdOrThrow(rowId(user._id));
  const ownedTracks = await db.collection<Row>('tracks').find({ ownerId: userId }).sort({ _id: 1 }).toArray();
  const ownedTrackIds = ownedTracks.map((track) => track._id as ObjectId);

  const [
    playlists,
    favorites,
    listens,
    queues,
    findings,
    wearResets,
    operations,
    comments,
    reports,
    relations,
    notifications,
    challenges,
  ] = await Promise.all([
    db.collection<Row>('playlists').find({ ownerId: userId }).sort({ _id: 1 }).toArray(),
    db.collection<Row>('accountfavorites').find({ userId }).sort({ _id: 1 }).toArray(),
    db.collection<Row>('accountlistens').find({ userId }).sort({ _id: 1 }).toArray(),
    db.collection<Row>('queues').find({ userId }).toArray(),
    db.collection<Row>('musicfindingentries').find({ _id: { $regex: keyPrefixPattern(userId) } }).sort({ _id: 1 }).toArray(),
    db.collection<Row>('artworkwearresets').find({ _id: { $regex: keyPrefixPattern(userId) } }).sort({ _id: 1 }).toArray(),
    db.collection<Row>('mediaoperations').find({
      $or: [{ ownerId: userId }, ...(ownedTrackIds.length ? [{ trackId: { $in: ownedTrackIds } }] : [])],
    }).sort({ createdAt: 1 }).toArray(),
    db.collection<Row>('comments').find({ authorId: userId }).sort({ _id: 1 }).toArray(),
    db.collection<Row>('trackreports').find({ reporterId: userId }).sort({ _id: 1 }).toArray(),
    db.collection<Row>('social_relations').find({ $or: [{ userLowId: userId }, { userHighId: userId }] }).sort({ _id: 1 }).toArray(),
    db.collection<Row>('notifications').find({ $or: [{ recipientId: userId }, { actorId: userId }] }).sort({ _id: 1 }).toArray(),
    db.collection<Row>('recoverytokens').find({ userId }).project({ tokenHash: 0 }).sort({ _id: 1 }).toArray(),
  ]);

  const userIdHex = userId.toHexString();
  const recoveryEmail = decryptProtectedExportField(user.recoveryEmail, 'users.recoveryEmail', `user:${userIdHex}`);
  const prefixLength = userIdHex.length + 1;
  const findingTrackIds = findings.map((row) => textValue(row._id).slice(prefixLength))
    .filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
  const findingTracks = findingTrackIds.length
    ? await db.collection<Row>('tracks').find({ _id: { $in: findingTrackIds } }).project({ _id: 1, lifecycle: 1 }).toArray()
    : [];
  const trackLifecycle = new Map(findingTracks.map((track) => [rowId(track._id), stringOrNull(track.lifecycle) ?? 'active']));

  const queue = queues[0];
  const queueExport = queue ? {
    revision: typeof queue.revision === 'number' ? queue.revision : 0,
    updatedAt: iso(queue.updatedAt),
    entries: Array.isArray(queue.entries) ? queue.entries.map((entry: Row) => {
      const display = entry.display as Row | undefined;
      return {
        entryId: textValue(entry.entryId),
        trackId: rowId(entry.trackId),
        source: textValue(entry.source, 'manual'),
        display: {
          name: textValue(display?.name),
          artist: stringOrNull(display?.artist),
        },
      };
    }) : [],
  } : null;

  return {
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    account: {
      id: userId.toHexString(),
      username: textValue(user.username),
      displayName: textValue(user.displayName),
      preferredLocale: stringOrNull(user.preferredLocale),
      role: textValue(user.role, 'user'),
      disabled: user.disabled === true,
      createdAt: iso(user.createdAt),
      updatedAt: iso(user.updatedAt),
      recoveryEmail,
      recoveryVerifiedAt: iso(user.recoveryVerifiedAt),
    },
    playlists: playlists.map((playlist) => ({
      id: rowId(playlist._id),
      name: textValue(playlist.name),
      trackIds: stringArray(playlist.trackIds),
      visibility: textValue(playlist.visibility, 'private'),
      hasShareToken: typeof playlist.tokenHash === 'string' && playlist.tokenHash.length > 0,
      revision: typeof playlist.revision === 'number' ? playlist.revision : 0,
      createdAt: iso(playlist.createdAt),
      updatedAt: iso(playlist.updatedAt),
    })),
    favorites: favorites.map((favorite) => ({ id: rowId(favorite._id), trackId: rowId(favorite.trackId) })),
    listens: listens.map((listen) => ({
      id: rowId(listen._id),
      trackId: rowId(listen.trackId),
      playbackId: textValue(listen.playbackId),
      listenedAt: iso(listen.listenedAt),
      resultingListens: typeof listen.resultingListens === 'number' ? listen.resultingListens : 0,
    })),
    queue: queueExport,
    musicFindings: findings.map((entry) => {
      const trackId = textValue(entry._id).slice(prefixLength);
      const lifecycle = trackLifecycle.get(trackId);
      return {
        trackId,
        note: decryptProtectedExportField(entry.note, 'musicfindings.note', `musicfinding:${textValue(entry._id)}`) ?? '',
        stamps: stringArray(entry.stamps),
        trackStatus: lifecycle === 'active' ? 'active' : lifecycle ? 'inactive' : 'missing',
      };
    }),
    artworkWearResets: wearResets.map((entry) => ({
      trackId: textValue(entry._id).slice(prefixLength),
      resetAt: iso(entry.resetAt),
    })),
    uploads: ownedTracks.map((track) => ({
      id: rowId(track._id),
      name: textValue(track.name),
      artist: stringOrNull(track.artist),
      album: stringOrNull(track.album),
      text: stringOrNull(track.text),
      genres: stringArray(track.genres),
      lifecycle: textValue(track.lifecycle, 'active'),
      listens: typeof track.listens === 'number' ? track.listens : 0,
      publishedAt: iso(track.publishedAt),
      duration: numberOrNull(track.duration),
      audioKey: stringOrNull(track.audio),
      pictureKey: stringOrNull(track.picture),
    })),
    originalMedia: operations.map((operation) => ({
      operationId: textValue(operation.operationId),
      kind: textValue(operation.kind),
      trackId: rowId(operation.trackId),
      state: textValue(operation.state),
      result: stringOrNull(operation.result),
      hasStagingDirectory: typeof operation.stageDirectory === 'string' && operation.stageDirectory.length > 0,
      originalFileNames: (() => {
        const upload = operation.upload as Row | undefined;
        return {
          audioName: stringOrNull(upload?.audioName),
          pictureName: stringOrNull(upload?.pictureName),
        };
      })(),
    })),
    comments: comments.map((comment) => ({
      id: rowId(comment._id),
      trackId: rowId(comment.track_id),
      text: textValue(comment.text),
      rating: numberOrNull(comment.rating),
      createdAt: iso(comment.createdAt),
      updatedAt: iso(comment.updatedAt),
    })),
    reports: reports.map((report) => ({
      id: rowId(report._id),
      trackId: rowId(report.trackId),
      reason: textValue(report.reason),
      state: textValue(report.state, 'open'),
      createdAt: iso(report.createdAt),
      resolvedAt: iso(report.resolvedAt),
    })),
    relationships: relations.map((relation) => {
      const low = rowId(relation.userLowId);
      const high = rowId(relation.userHighId);
      const isLow = low === userId.toHexString();
      const isHigh = high === userId.toHexString();
      return {
        otherUserId: isLow ? high : low,
        status: textValue(relation.status, 'none'),
        blockedByMe: isLow ? relation.blockedByLow === true : isHigh ? relation.blockedByHigh === true : false,
        requestedByMe: relation.requesterId ? rowId(relation.requesterId) === userId.toHexString() : false,
        requestedAt: iso(relation.requestedAt),
        acceptedAt: iso(relation.acceptedAt),
      };
    }),
    notifications: notifications.map((notification) => {
      const recipient = rowId(notification.recipientId) === userId.toHexString();
      const actor = rowId(notification.actorId) === userId.toHexString();
      return {
        id: rowId(notification._id),
        role: recipient && actor ? 'both' : recipient ? 'recipient' : 'actor',
        kind: textValue(notification.kind),
        otherUserId: recipient ? rowId(notification.actorId) : rowId(notification.recipientId),
        trackId: notification.trackId ? rowId(notification.trackId) : null,
        commentId: notification.commentId ? rowId(notification.commentId) : null,
        createdAt: iso(notification.createdAt),
        readAt: iso(notification.readAt),
      };
    }),
    recoveryChallenges: challenges.map((challenge) => {
      const purpose = textValue(challenge.purpose);
      return {
        purpose,
        email: decryptProtectedExportField(challenge.email, 'recoverytokens.email', `user:${userIdHex}:${purpose}`) ?? '',
        expiresAt: iso(challenge.expiresAt),
      };
    }),
  };
}

async function findAccountRowForDeletion(db: Db, request: AccountDeletionRequest): Promise<Row | null> {
  if (request.username !== undefined) {
    const username = normalizePrivacyUsername(request.username);
    return db.collection<Row>('users').findOne({ username });
  }
  if (request.userId !== undefined) {
    return db.collection<Row>('users').findOne({ _id: objectIdOrThrow(request.userId) });
  }
  throw new Error('A username or account identifier is required');
}

async function scopedCounts(db: Db, userId: ObjectId): Promise<{ counts: Record<string, number>; ownedTrackIds: ObjectId[] }> {
  const uid = userId.toHexString();
  const owned = await db.collection<Row>('tracks').find({ ownerId: userId }).project({ _id: 1 }).toArray();
  const ownedTrackIds = owned.map((row) => row._id as ObjectId);
  const ownedTracksClause = ownedTrackIds.length ? [{ trackId: { $in: ownedTrackIds } }] : [];
  const counts: Record<string, number> = {};
  counts.users = await db.collection<Row>('users').countDocuments({ _id: userId });
  counts.sessions = await db.collection<Row>('sessions').countDocuments({ userId });
  counts.recoverytokens = await db.collection<Row>('recoverytokens').countDocuments({ userId });
  counts.mfa_challenges = await db.collection<Row>('mfa_challenges').countDocuments({ userId });
  counts.auth_confirmations = await db.collection<Row>('auth_confirmations').countDocuments({ userId });
  counts.playlists = await db.collection<Row>('playlists').countDocuments({ ownerId: userId });
  counts.accountfavorites = await db.collection<Row>('accountfavorites').countDocuments({ userId });
  counts.accountlistens = await db.collection<Row>('accountlistens').countDocuments({ userId });
  counts.queues = await db.collection<Row>('queues').countDocuments({ userId });
  counts.artworkwearresets = await db.collection<Row>('artworkwearresets').countDocuments({ _id: { $regex: `^${uid}:` } });
  counts.musicfindingentries = await db.collection<Row>('musicfindingentries').countDocuments({ _id: { $regex: `^${uid}:` } });
  counts.comments = await db.collection<Row>('comments').countDocuments({
    $or: [{ authorId: userId }, ...(ownedTrackIds.length ? [{ track_id: { $in: ownedTrackIds } }] : [])],
  });
  counts.trackreports = await db.collection<Row>('trackreports').countDocuments({
    $or: [{ reporterId: userId }, ...ownedTracksClause],
  });
  counts.notifications = await db.collection<Row>('notifications').countDocuments({
    $or: [{ recipientId: userId }, { actorId: userId }, ...ownedTracksClause],
  });
  counts.social_relations = await db.collection<Row>('social_relations').countDocuments({
    $or: [{ userLowId: userId }, { userHighId: userId }],
  });
  counts.friend_request_counters = await db.collection<Row>('friend_request_counters').countDocuments({ userId });
  counts.other_queues = ownedTrackIds.length
    ? await db.collection<Row>('queues').countDocuments({ userId: { $ne: userId }, 'entries.trackId': { $in: ownedTrackIds } })
    : 0;
  counts.tracks = ownedTrackIds.length;
  counts.mediaoperations = await db.collection<Row>('mediaoperations').countDocuments({
    $or: [{ ownerId: userId }, ...ownedTracksClause],
  });
  return { counts, ownedTrackIds };
}

export async function planAccountDeletion(db: Db, request: AccountDeletionRequest): Promise<DeletionPlan> {
  const user = await findAccountRowForDeletion(db, request);
  if (!user) throw new Error('Account not found');
  const userId = objectIdOrThrow(rowId(user._id));
  const { counts, ownedTrackIds } = await scopedCounts(db, userId);
  return {
    targetUserId: userId.toHexString(),
    counts,
    ownedTrackIds: ownedTrackIds.map((id) => id.toHexString()),
  };
}

function emptyDeletionCounts(): Record<string, number> {
  return {
    users: 0,
    sessions: 0,
    recoverytokens: 0,
    mfa_challenges: 0,
    auth_confirmations: 0,
    playlists: 0,
    accountfavorites: 0,
    accountlistens: 0,
    queues: 0,
    artworkwearresets: 0,
    musicfindingentries: 0,
    comments: 0,
    trackreports: 0,
    notifications: 0,
    social_relations: 0,
    friend_request_counters: 0,
    other_queues: 0,
    tracks: 0,
    mediaoperations: 0,
  };
}

async function deleteScopedAccountData(db: Db, userId: ObjectId): Promise<DeletionExecution> {
  const session = db.client.startSession();
  try {
    let result: DeletionExecution | undefined;
    await session.withTransaction(async () => {
      const counts = emptyDeletionCounts();
      let scheduledTrackDeletions = 0;
      let insertedCacheEvents = 0;
      const uid = userId.toHexString();
      const now = new Date();
      const owned = await db.collection<Row>('tracks').find({ ownerId: userId }, { session }).toArray();
      const ownedTrackIds = owned.map((row) => row._id as ObjectId);
      const ownedTracksClause = ownedTrackIds.length ? [{ trackId: { $in: ownedTrackIds } }] : [];

      for (const track of owned) {
        const trackId = track._id as ObjectId;
        counts.musicfindingentries += (await db.collection<Row>('musicfindingentries').deleteMany(
          { _id: { $regex: keySuffixPattern(trackId) } }, { session },
        )).deletedCount ?? 0;
        counts.artworkwearresets += (await db.collection<Row>('artworkwearresets').deleteMany(
          { _id: { $regex: keySuffixPattern(trackId) } }, { session },
        )).deletedCount ?? 0;
        counts.comments += (await db.collection<Row>('comments').deleteMany({ track_id: trackId }, { session })).deletedCount ?? 0;
        counts.trackreports += (await db.collection<Row>('trackreports').deleteMany({ trackId }, { session })).deletedCount ?? 0;
        counts.notifications += (await db.collection<Row>('notifications').deleteMany({ trackId }, { session })).deletedCount ?? 0;

        const existingDelete = await db.collection<Row>('mediaoperations').findOne(
          { kind: 'delete', trackId },
          { projection: { operationId: 1 }, session },
        );
        if (!existingDelete) {
          await db.collection<Row>('mediaoperations').insertOne({
            operationId: randomUUID(),
            kind: 'delete',
            trackId,
            ...(typeof track.audio === 'string' ? { audioKey: track.audio } : {}),
            ...(typeof track.picture === 'string' ? { pictureKey: track.picture } : {}),
            ownerId: null,
            state: 'cleanup',
            attempts: 0,
            nextAttemptAt: now,
            createdAt: now,
            updatedAt: now,
          }, { session });
          scheduledTrackDeletions += 1;
        } else {
          await db.collection<Row>('mediaoperations').updateOne(
            { operationId: existingDelete.operationId, kind: 'delete', trackId },
            { $set: { ownerId: null }, $unset: { leaseOwner: '', leaseToken: '', leaseUntil: '' } },
            { session },
          );
        }

        const eventId = `track.deleted:${trackId.toHexString()}`;
        const event = await db.collection<Row>('cacheevents').updateOne(
          { eventId },
          {
            $setOnInsert: {
              eventId,
              type: 'track.deleted',
              trackId,
              state: 'pending',
              attempts: 0,
              nextAttemptAt: now,
              createdAt: now,
            },
          },
          { upsert: true, session },
        );
        if (event.upsertedCount === 1) insertedCacheEvents += 1;
      }

      const operations = await db.collection<Row>('mediaoperations').find({
        $or: [{ ownerId: userId }, ...ownedTracksClause],
      }, { session }).toArray();
      counts.mediaoperations = operations.length;
      for (const operation of operations) {
        if (operation.kind === 'upload') {
          await db.collection<Row>('mediaoperations').updateOne(
            { _id: operation._id },
            {
              $set: {
                ownerId: null,
                state: 'cleanup',
                result: operation.result === 'published' ? 'published' : 'failed',
                lastErrorCode: 'account_deleted',
                nextAttemptAt: now,
                upload: {
                  name: '',
                  artist: '',
                  text: '',
                  audioName: '',
                  pictureName: '',
                  audioSize: 0,
                  pictureSize: 0,
                },
              },
              $unset: { leaseOwner: '', leaseToken: '', leaseUntil: '', metadata: '' },
            },
            { session },
          );
        } else {
          await db.collection<Row>('mediaoperations').updateOne(
            { _id: operation._id },
            { $set: { ownerId: null, nextAttemptAt: now }, $unset: { leaseOwner: '', leaseToken: '', leaseUntil: '' } },
            { session },
          );
        }
      }

      if (ownedTrackIds.length) {
        const queueUpdate: Document = {
          $pull: { entries: { trackId: { $in: ownedTrackIds } } },
          $inc: { revision: 1 },
          $set: { updatedAt: now, lastMutationId: null, lastMutationHash: null },
        };
        const scrubbed = await db.collection('queues').updateMany(
          { userId: { $ne: userId }, 'entries.trackId': { $in: ownedTrackIds } },
          queueUpdate,
          { session },
        );
        counts.other_queues = scrubbed.modifiedCount;
      }
      counts.tracks = (await db.collection<Row>('tracks').deleteMany({ ownerId: userId }, { session })).deletedCount ?? 0;
      counts.musicfindingentries += (await db.collection<Row>('musicfindingentries').deleteMany(
        { _id: { $regex: keyPrefixPattern(userId) } }, { session },
      )).deletedCount ?? 0;
      counts.artworkwearresets += (await db.collection<Row>('artworkwearresets').deleteMany(
        { _id: { $regex: keyPrefixPattern(userId) } }, { session },
      )).deletedCount ?? 0;
      counts.comments += (await db.collection<Row>('comments').deleteMany({ authorId: userId }, { session })).deletedCount ?? 0;
      counts.trackreports += (await db.collection<Row>('trackreports').deleteMany(
        { $or: [{ reporterId: userId }, ...ownedTracksClause] }, { session },
      )).deletedCount ?? 0;
      counts.notifications += (await db.collection<Row>('notifications').deleteMany(
        { $or: [{ recipientId: userId }, { actorId: userId }, ...ownedTracksClause] }, { session },
      )).deletedCount ?? 0;
      counts.sessions = (await db.collection<Row>('sessions').deleteMany({ userId }, { session })).deletedCount ?? 0;
      counts.recoverytokens = (await db.collection<Row>('recoverytokens').deleteMany({ userId }, { session })).deletedCount ?? 0;
      counts.mfa_challenges = (await db.collection<Row>('mfa_challenges').deleteMany({ userId }, { session })).deletedCount ?? 0;
      counts.auth_confirmations = (await db.collection<Row>('auth_confirmations').deleteMany({ userId }, { session })).deletedCount ?? 0;
      counts.playlists = (await db.collection<Row>('playlists').deleteMany({ ownerId: userId }, { session })).deletedCount ?? 0;
      counts.accountfavorites = (await db.collection<Row>('accountfavorites').deleteMany({ userId }, { session })).deletedCount ?? 0;
      counts.accountlistens = (await db.collection<Row>('accountlistens').deleteMany({ userId }, { session })).deletedCount ?? 0;
      counts.queues = (await db.collection<Row>('queues').deleteMany({ userId }, { session })).deletedCount ?? 0;
      counts.social_relations = (await db.collection<Row>('social_relations').deleteMany(
        { $or: [{ userLowId: userId }, { userHighId: userId }] }, { session },
      )).deletedCount ?? 0;
      counts.friend_request_counters = (await db.collection<Row>('friend_request_counters').deleteMany(
        { userId }, { session },
      )).deletedCount ?? 0;
      counts.users = (await db.collection<Row>('users').deleteMany({ _id: userId }, { session })).deletedCount ?? 0;
      result = { targetUserId: uid, counts, scheduledTrackDeletions, insertedCacheEvents };
    }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
    if (!result) throw new Error('Deletion transaction produced no result');
    return result;
  } finally {
    await session.endSession();
  }
}

export async function applyAccountDeletion(db: Db, request: AccountDeletionRequest): Promise<DeletionExecution> {
  const user = await findAccountRowForDeletion(db, request);
  if (!user) throw new Error('Account not found');
  return deleteScopedAccountData(db, objectIdOrThrow(rowId(user._id)));
}

function sameOwner(stats: { uid: number }): boolean {
  const getuid = process.getuid;
  return typeof getuid !== 'function' || stats.uid === getuid();
}

export async function ensureOwnerOnlyDirectory(directory: string): Promise<void> {
  const resolved = path.resolve(directory);
  try {
    await mkdir(resolved, { recursive: true, mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const stats = await lstat(resolved);
  if (!stats.isDirectory() || stats.isSymbolicLink() || (stats.mode & 0o077) !== 0 || !sameOwner(stats)) {
    throw new Error('Private directory must be owner-only and cannot be a symlink');
  }
}

export async function assertPrivateFileParent(filePath: string): Promise<string> {
  const resolved = path.resolve(filePath);
  const directory = path.dirname(resolved);
  const dirStats = await lstat(directory);
  if (!dirStats.isDirectory() || dirStats.isSymbolicLink() || (dirStats.mode & 0o077) !== 0 || !sameOwner(dirStats)) {
    throw new Error('Private file parent must be an owner-only real directory');
  }
  const fileStats = await lstat(resolved).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (fileStats && (!fileStats.isFile() || fileStats.isSymbolicLink() || (fileStats.mode & 0o077) !== 0 || !sameOwner(fileStats))) {
    throw new Error('Private file must be a regular non-symlink owner-only file');
  }
  return resolved;
}

async function syncDirectory(directory: string): Promise<void> {
  const handle = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function writePrivateJsonFile(filePath: string, value: unknown): Promise<void> {
  const resolved = await assertPrivateFileParent(filePath);
  const payload = `${JSON.stringify(value, null, 2)}\n`;
  const handle = await open(resolved, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await handle.writeFile(payload, 'utf8');
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(resolved).catch(() => undefined);
    throw error;
  }
  await handle.close();
  await syncDirectory(path.dirname(resolved));
}

export async function rewritePrivateJsonFile(filePath: string, value: unknown): Promise<void> {
  const resolved = await assertPrivateFileParent(filePath);
  const payload = `${JSON.stringify(value, null, 2)}\n`;
  const temporary = path.join(path.dirname(resolved), `.tmp-${randomUUID()}`);
  const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await handle.writeFile(payload, 'utf8');
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
  await handle.close();
  try {
    await rename(temporary, resolved);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
  await syncDirectory(path.dirname(resolved));
}

function parseLedgerEntry(raw: unknown, index: number): DeletionLedgerEntry {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Deletion ledger entry ${index} is invalid`);
  }
  const record = raw as Record<string, unknown>;
  const allowed = new Set(['deletionId', 'userId', 'deletedAt', 'sourceDatabase', 'usernameHash']);
  if (Object.keys(record).some((key) => !allowed.has(key))) {
    throw new Error(`Deletion ledger entry ${index} has unknown fields`);
  }
  if (typeof record.deletionId !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(record.deletionId)) {
    throw new Error(`Deletion ledger entry ${index} has an invalid deletionId`);
  }
  if (typeof record.userId !== 'string' || !/^[a-f0-9]{24}$/.test(record.userId)) {
    throw new Error(`Deletion ledger entry ${index} must reference an immutable user id`);
  }
  if (typeof record.deletedAt !== 'string' || Number.isNaN(Date.parse(record.deletedAt))) {
    throw new Error(`Deletion ledger entry ${index} has an invalid timestamp`);
  }
  if (typeof record.sourceDatabase !== 'string' || !/^[A-Za-z0-9_-]{1,63}$/.test(record.sourceDatabase)) {
    throw new Error(`Deletion ledger entry ${index} has an invalid source database`);
  }
  if (record.usernameHash !== undefined && (typeof record.usernameHash !== 'string' || !/^[a-f0-9]{64}$/.test(record.usernameHash))) {
    throw new Error(`Deletion ledger entry ${index} has an invalid legacy username hash`);
  }
  return {
    deletionId: record.deletionId,
    userId: record.userId,
    deletedAt: record.deletedAt,
    sourceDatabase: record.sourceDatabase,
  };
}

export async function readDeletionLedger(ledgerPath: string): Promise<DeletionLedger> {
  const resolved = await assertPrivateFileParent(ledgerPath);
  const stats = await lstat(resolved).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!stats) return { version: 2, deletions: [] };
  if ((stats.mode & 0o077) !== 0) throw new Error('Deletion ledger must be owner-only');
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(resolved, 'utf8'));
  } catch {
    throw new Error('Deletion ledger is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Deletion ledger has an invalid format');
  }
  const record = parsed as Record<string, unknown>;
  if (Object.keys(record).some((key) => key !== 'version' && key !== 'deletions')) {
    throw new Error('Deletion ledger has unknown fields');
  }
  if (record.version !== 1 && record.version !== 2) {
    throw new Error('Deletion ledger has an unsupported version');
  }
  if (!Array.isArray(record.deletions)) {
    throw new Error('Deletion ledger deletions must be an array');
  }
  const seenIds = new Set<string>();
  const seenUsers = new Set<string>();
  const deletions = record.deletions.map((raw, index) => {
    const entry = parseLedgerEntry(raw, index);
    if (seenIds.has(entry.deletionId) || seenUsers.has(entry.userId)) {
      throw new Error('Deletion ledger contains duplicate entries');
    }
    seenIds.add(entry.deletionId);
    seenUsers.add(entry.userId);
    return entry;
  });
  return { version: 2, deletions };
}

export async function appendDeletionLedger(ledgerPath: string, entry: DeletionLedgerEntry): Promise<DeletionLedger> {
  const resolved = await assertPrivateFileParent(ledgerPath);
  const validated = parseLedgerEntry({ ...entry, deletionId: entry.deletionId }, 0);
  const lockPath = `${resolved}.lock`;
  const lock = await open(lockPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') throw new Error('Deletion ledger is locked; review and remove the stale lock manually');
      throw error;
    });
  try {
    const ledger = await readDeletionLedger(resolved);
    const existing = ledger.deletions.find((item) => item.userId === validated.userId);
    if (existing) return ledger;
    if (ledger.deletions.some((item) => item.deletionId === validated.deletionId)) {
      throw new Error('Deletion ledger already contains this deletionId');
    }
    const updated: DeletionLedger = { version: 2, deletions: [...ledger.deletions, validated] };
    await rewritePrivateJsonFile(resolved, updated);
    return updated;
  } finally {
    await lock.close().catch(() => undefined);
    await unlink(lockPath).catch(() => undefined);
  }
}

export async function planLedgerReapplication(db: Db, ledger: DeletionLedger): Promise<DeletionPlan[]> {
  const plans: DeletionPlan[] = [];
  const seen = new Set<string>();
  for (const entry of ledger.deletions) {
    const userId = objectIdOrThrow(entry.userId);
    const userIdHex = userId.toHexString();
    if (seen.has(userIdHex)) continue;
    seen.add(userIdHex);
    const { counts, ownedTrackIds } = await scopedCounts(db, userId);
    plans.push({ targetUserId: userIdHex, counts, ownedTrackIds: ownedTrackIds.map((id) => id.toHexString()) });
  }
  return plans;
}

export async function reapplyLedgerDeletions(db: Db, ledger: DeletionLedger): Promise<DeletionExecution[]> {
  const plans = await planLedgerReapplication(db, ledger);
  const results: DeletionExecution[] = [];
  for (const plan of plans) {
    results.push(await deleteScopedAccountData(db, objectIdOrThrow(plan.targetUserId)));
  }
  return results;
}

export function createDeletionLedgerEntry(input: {
  userId: string;
  databaseName: string;
}): DeletionLedgerEntry {
  const userId = input.userId;
  if (!/^[a-f0-9]{24}$/.test(userId) || new ObjectId(userId).toHexString() !== userId) {
    throw new Error('Deletion ledger requires a canonical immutable account id');
  }
  if (!/^[A-Za-z0-9_-]{1,63}$/.test(input.databaseName)) {
    throw new Error('Deletion ledger source database is invalid');
  }
  return {
    deletionId: randomUUID(),
    userId,
    deletedAt: new Date().toISOString(),
    sourceDatabase: input.databaseName,
  };
}
