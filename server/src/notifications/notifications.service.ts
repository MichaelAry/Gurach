import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Types, type ClientSession, type Connection, type Model } from 'mongoose';
import { createHash } from 'node:crypto';
import { Notification, type NotificationKind } from './notification.schema.js';
import { decodeScopedCursor, encodeScopedCursor } from '../common/cursor.js';
import type { ListNotificationsDto, NotificationsPage, UnreadNotifications } from './notifications.contract.js';

interface NotificationRecord {
  _id: Types.ObjectId;
  kind: NotificationKind;
  recipientId: Types.ObjectId;
  actorId: Types.ObjectId;
  requestId?: string;
  trackId?: Types.ObjectId;
  commentId?: Types.ObjectId;
  createdAt: Date;
  readAt: Date | null;
}
interface RelationRecord {
  userLowId: Types.ObjectId;
  userHighId: Types.ObjectId;
  status: 'none' | 'pending' | 'accepted';
  requestId?: string;
  requesterId?: Types.ObjectId;
  recipientId?: Types.ObjectId;
  blockedByLow: boolean;
  blockedByHigh: boolean;
}
interface ActorRecord { username: string; displayName: string; _id: Types.ObjectId }
interface TrackNameRecord { name: string; _id: Types.ObjectId }
interface CommentIdentity { track_id: Types.ObjectId; authorId?: Types.ObjectId; _id: Types.ObjectId }
interface VisibleRecord { record: NotificationRecord; actor: ActorRecord; trackName: string | null }

const UNREAD_BATCH_SIZE = 500;
const LIST_BATCH_MIN = 25;
const LIST_BATCH_MAX = 100;
const LIST_SCAN_LIMIT = 2000;
const UNREAD_SCAN_LIMIT = 100_000;
const sameId = (value: Types.ObjectId | undefined, expected: Types.ObjectId | undefined): boolean =>
  Boolean(value && expected && String(value) === String(expected));

@Injectable()
export class NotificationsService {
  constructor(
    @InjectModel(Notification.name) private readonly notifications: Model<Notification>,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  /** Call only inside the source action's transaction. No private history is copied. */
  async record(event: Omit<Notification, 'readAt' | 'createdAt'>, session: ClientSession, createdAt = new Date()) {
    if (event.actorId.equals(event.recipientId)) return;
    await this.notifications.updateOne({ eventKey: event.eventKey }, {
      $setOnInsert: { ...event, createdAt, readAt: null },
    }, { upsert: true, session }).exec();
  }

  private records() {
    return this.connection.collection<NotificationRecord>('notifications');
  }

  private async evaluateBatch(
    recipientId: string,
    recipient: Types.ObjectId,
    records: NotificationRecord[],
  ): Promise<VisibleRecord[]> {
    if (!records.length) return [];
    const actorIds = new Map<string, Types.ObjectId>();
    const trackIds = new Map<string, Types.ObjectId>();
    const commentIds = new Map<string, Types.ObjectId>();
    const relationPairs: { userLowId: Types.ObjectId; userHighId: Types.ObjectId }[] = [];
    const seenPairs = new Set<string>();
    for (const record of records) {
      actorIds.set(String(record.actorId), record.actorId);
      if (record.trackId) trackIds.set(String(record.trackId), record.trackId);
      if (record.commentId) commentIds.set(String(record.commentId), record.commentId);
      if (String(record.actorId) === recipientId) continue;
      const [userLowId, userHighId] = String(record.actorId) < recipientId
        ? [record.actorId, recipient] : [recipient, record.actorId];
      const pairKey = `${userLowId.toHexString()}:${userHighId.toHexString()}`;
      if (!seenPairs.has(pairKey)) {
        seenPairs.add(pairKey);
        relationPairs.push({ userLowId, userHighId });
      }
    }
    const [users, tracks, comments, relations] = await Promise.all([
      actorIds.size
        ? this.connection.collection<ActorRecord>('users').find(
          { _id: { $in: [...actorIds.values()] }, disabled: false },
          { projection: { username: 1, displayName: 1 } },
        ).toArray()
        : Promise.resolve([]),
      trackIds.size
        ? this.connection.collection<TrackNameRecord>('tracks').find(
          { _id: { $in: [...trackIds.values()] }, lifecycle: 'active', audio: { $type: 'string', $ne: '' }, ownerId: recipient },
          { projection: { name: 1 } },
        ).toArray()
        : Promise.resolve([]),
      commentIds.size
        ? this.connection.collection<CommentIdentity>('comments').find(
          { _id: { $in: [...commentIds.values()] }, migrationQuarantineId: { $exists: false } },
          { projection: { track_id: 1, authorId: 1 } },
        ).toArray()
        : Promise.resolve([]),
      relationPairs.length
        ? this.connection.collection<RelationRecord>('social_relations').find(
          { $or: relationPairs },
          { projection: { userLowId: 1, userHighId: 1, status: 1, requestId: 1, requesterId: 1, recipientId: 1, blockedByLow: 1, blockedByHigh: 1 } },
        ).toArray()
        : Promise.resolve([]),
    ]);
    const userById = new Map(users.map((row) => [String(row._id), row]));
    const trackById = new Map(tracks.map((row) => [String(row._id), row]));
    const commentById = new Map(comments.map((row) => [String(row._id), row]));
    const relationByActor = new Map<string, RelationRecord>();
    for (const relation of relations) {
      const other = relation.userLowId.equals(recipient) ? relation.userHighId : relation.userLowId;
      relationByActor.set(String(other), relation);
    }
    const visible: VisibleRecord[] = [];
    for (const record of records) {
      const actorId = String(record.actorId);
      if (actorId === recipientId) continue;
      const actor = userById.get(actorId);
      if (!actor) continue;
      const relation = relationByActor.get(actorId);
      if (relation?.blockedByLow || relation?.blockedByHigh) continue;
      let allowed = false;
      if (record.kind === 'friend.accepted') allowed = true;
      else if (record.kind === 'friend.requested') {
        allowed = Boolean(relation?.status === 'pending' && relation.requestId === record.requestId
          && sameId(relation.recipientId, record.recipientId) && sameId(relation.requesterId, record.actorId));
      } else if (record.kind === 'track.commented') {
        const track = trackById.get(String(record.trackId));
        const comment = commentById.get(String(record.commentId));
        allowed = Boolean(track && comment && sameId(comment.track_id, record.trackId)
          && sameId(comment.authorId, record.actorId));
      }
      if (!allowed) continue;
      visible.push({
        record, actor,
        trackName: record.trackId ? trackById.get(String(record.trackId))?.name ?? null : null,
      });
    }
    return visible;
  }

  async list(recipientId: string, query: ListNotificationsDto): Promise<NotificationsPage> {
    const scope = createHash('sha256').update(`notifications:${recipientId}`).digest('hex');
    let after: Types.ObjectId | undefined;
    try {
      if (query.cursor !== undefined) {
        const position = decodeScopedCursor(query.cursor);
        if (position.scope !== scope) throw new Error();
        after = new Types.ObjectId(position.after);
      }
    } catch { throw new BadRequestException('Invalid cursor for this inbox'); }
    const recipient = new Types.ObjectId(recipientId);
    const batchSize = Math.min(LIST_BATCH_MAX, Math.max(LIST_BATCH_MIN, query.count + 1));
    const selected: VisibleRecord[] = [];
    let scanned = 0;
    let scannedBefore = after;
    let stoppedByLimit = false;
    while (selected.length <= query.count) {
      const remaining = LIST_SCAN_LIMIT - scanned;
      if (remaining <= 0) { stoppedByLimit = true; break; }
      const limit = Math.min(batchSize, remaining);
      const batch = await this.records().find({
        recipientId: recipient, ...(scannedBefore ? { _id: { $lt: scannedBefore } } : {}),
      }).sort({ _id: -1 }).limit(limit).toArray();
      if (!batch.length) break;
      scanned += batch.length;
      scannedBefore = batch.at(-1)!._id;
      selected.push(...await this.evaluateBatch(recipientId, recipient, batch));
      if (selected.length > query.count) break;
      if (batch.length < limit) break;
      if (scanned >= LIST_SCAN_LIMIT) { stoppedByLimit = true; break; }
    }
    const page = selected.slice(0, query.count), last = page.at(-1);
    const nextCursor = selected.length > query.count && last
      ? encodeScopedCursor({ after: String(last.record._id), scope })
      : stoppedByLimit && scannedBefore
        ? encodeScopedCursor({ after: String(scannedBefore), scope })
        : null;
    return {
      items: page.map(({ record, actor, trackName }) => ({
        id: String(record._id), kind: record.kind,
        actor: { username: actor.username, displayName: actor.displayName },
        createdAt: record.createdAt.toISOString(), readAt: record.readAt?.toISOString() ?? null,
        trackId: record.trackId ? String(record.trackId) : null,
        commentId: record.commentId ? String(record.commentId) : null,
        trackName,
      })),
      nextCursor,
    };
  }

  async unread(recipientId: string, scanLimit = UNREAD_SCAN_LIMIT): Promise<UnreadNotifications> {
    if (!Number.isSafeInteger(scanLimit) || scanLimit < 1) throw new BadRequestException('Invalid notification scan limit');
    const recipient = new Types.ObjectId(recipientId);
    let count = 0;
    let scanned = 0;
    let scannedBefore: Types.ObjectId | undefined;
    for (;;) {
      const remaining = scanLimit - scanned;
      if (remaining <= 0) throw new ServiceUnavailableException('Notification count scan limit exceeded');
      const limit = Math.min(UNREAD_BATCH_SIZE, remaining);
      const batch = await this.records().find({
        recipientId: recipient, readAt: null, ...(scannedBefore ? { _id: { $lt: scannedBefore } } : {}),
      }).sort({ _id: -1 }).limit(limit).toArray();
      if (!batch.length) break;
      scanned += batch.length;
      scannedBefore = batch.at(-1)!._id;
      count += (await this.evaluateBatch(recipientId, recipient, batch)).length;
      if (batch.length < limit) break;
      if (scanned >= scanLimit) {
        const more = await this.records().find({
          recipientId: recipient, readAt: null, ...(scannedBefore ? { _id: { $lt: scannedBefore } } : {}),
        }).project({ _id: 1 }).limit(1).toArray();
        if (more.length) throw new ServiceUnavailableException('Notification count scan limit exceeded');
        break;
      }
    }
    return { count };
  }

  async markRead(recipientId: string, id: string): Promise<void> {
    if (!/^[a-f\d]{24}$/i.test(id)) throw new BadRequestException('Invalid notification ID');
    const _id = new Types.ObjectId(id);
    const recipient = new Types.ObjectId(recipientId);
    const row = await this.records().findOne({ _id, recipientId: recipient });
    if (!row || !(await this.evaluateBatch(recipientId, recipient, [row])).length) {
      throw new NotFoundException('Notification unavailable');
    }
    await this.notifications.updateOne({ _id, recipientId: recipient, readAt: null }, { $set: { readAt: new Date() } }).exec();
  }
}
