import type { HomeReleasesPage, HomePopularResponse, HomeActivityPage, HomeDiscoveryResponse } from './home.contract.js';
import {
  BadRequestException,
  Injectable,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import { Track } from '../track/schemas/track.schema.js';
import { Comment } from '../comment/schemas/comment.schema.js';
import { AccountListen } from '../account/listen.schema.js';
import { SocialRelation } from '../friends/schemas/social-relation.schema.js';
import { User } from '../auth/schemas/user.schema.js';
import { TrackReadService } from '../track/track-read.service.js';
import { toTrackListItem } from '../track/mappers/track.mapper.js';
import { decodeScopedCursor, encodeScopedCursor } from '../common/cursor.js';
import { createHash } from 'node:crypto';
import { AccountFavorite } from '../account/favorite.schema.js';
import { normalizeTrackIdentity } from '../track/track-identity.js';
import type { TrackListRecord } from '../track/mappers/track.mapper.js';

const available = { lifecycle: 'active', audio: { $type: 'string', $ne: '' } } as const;
const fingerprint = (list: string) => createHash('sha256').update(list).digest('hex');
interface ActivityPosition { v: 3; scope: string; at: string; id: string; kind: 'upload' | 'comment' }
type ActivityKind = 'upload' | 'comment';
interface ActivityCommentRow {
  _id: Types.ObjectId; authorId: Types.ObjectId; track_id: Types.ObjectId;
  rating?: number | null; createdAt?: Date;
}
interface ActivityTrackRow extends TrackListRecord {
  _id: Types.ObjectId; ownerId?: Types.ObjectId; publishedAt?: Date | null;
}
interface ActivityEvent {
  sourceId: Types.ObjectId; id: string; authorId: string; kind: ActivityKind;
  action: 'upload' | 'comment' | 'rating'; at: Date; track: TrackListRecord | null; visible: boolean;
}
interface ActivityStream {
  source: 'comments' | 'tracks';
  legacy: boolean;
  kind: ActivityKind;
  rows: ActivityEvent[];
  index: number;
  exhausted: boolean;
  firstLoad: boolean;
  pageAfter: { at: Date; id: string } | null;
  paused: boolean;
  deferred: boolean;
}
const ACTIVITY_PAGE_SIZE = 20;
const ACTIVITY_QUERY_BATCH = 50;
const ACTIVITY_MAX_CANDIDATE_ROWS = 2000;
const ACTIVITY_EPOCH = new Date(0);
@Injectable()
export class HomeService {
  constructor(
    @InjectModel(Track.name) private readonly tracks: Model<Track>,
    @InjectModel(Comment.name) private readonly comments: Model<Comment>,
    @InjectModel(AccountListen.name)
    private readonly listens: Model<AccountListen>,
    @InjectModel(SocialRelation.name)
    private readonly relations: Model<SocialRelation>,
    @InjectModel(User.name) private readonly users: Model<User>,
    private readonly reader: TrackReadService,
    @InjectModel(AccountFavorite.name) private readonly favorites: Model<AccountFavorite>,
  ) {}
  async releases(cursor?: string): Promise<HomeReleasesPage> {
    const scope = fingerprint('home:releases');
    let after: Types.ObjectId | null = null;
    try {
      if (cursor !== undefined) {
        const position = decodeScopedCursor(cursor);
        if (position.scope !== scope) throw new Error('Wrong list');
        after = new Types.ObjectId(position.after);
      }
    } catch {
      throw new BadRequestException('Invalid cursor');
    }
    const rows = await this.tracks
      .find({
        lifecycle: 'active',
        audio: { $type: 'string', $ne: '' },
        ...(after ? { _id: { $lt: after } } : {}),
      })
      .select('_id name artist audio picture duration listens')
      .sort({ _id: -1 })
      .limit(21)
      .lean()
      .exec();
    return {
      items: rows.slice(0, 20).map(toTrackListItem),
      nextCursor:
        rows.length > 20
          ? encodeScopedCursor({ after: String(rows[19]!._id), scope })
          : null,
    };
  }
  async popular(): Promise<HomePopularResponse> {
    const rows = await this.listens
      .aggregate<{ _id: Types.ObjectId; count: number; track: TrackListRecord }>([
        {
          $match: { listenedAt: { $gte: new Date(Date.now() - 7 * 86400000) } },
        },
        { $group: { _id: '$trackId', count: { $sum: 1 } } },
        {
          $lookup: {
            from: 'tracks',
            localField: '_id',
            foreignField: '_id',
            as: 'track',
          },
        },
        {
          $match: {
            'track.lifecycle': 'active',
            'track.audio': { $type: 'string', $ne: '' },
          },
        },
        { $project: { count: 1, track: { $arrayElemAt: ['$track', 0] } } },
        { $sort: { count: -1, _id: -1 } },
        { $limit: 6 },
      ])
      .exec();
    return { items: rows.map((row) => toTrackListItem(row.track)) };
  }
  async discovery(userId: string): Promise<HomeDiscoveryResponse> {
    const me = new Types.ObjectId(userId);
    const [history, favorites] = await Promise.all([
      this.listens.find({ userId: me }).sort({ listenedAt: -1, _id: -1 }).limit(30).select('trackId').lean().exec(),
      this.favorites.find({ userId: me }).sort({ _id: -1 }).limit(30).select('trackId').lean().exec(),
    ]);
    const signalIds = [...new Set([...history, ...favorites].map((row) => String(row.trackId)))];
    const signals = await this.reader.resolve(signalIds);
    const artists = [...new Set([...signals.values()].flatMap((track) => track.audio && track.artist ? [track.artist] : []))];
    // Search the available catalogue, independently of the releases page.
    const matches = artists.length ? await this.tracks.find({
      ...available,
      _id: { $nin: signalIds.map((id) => new Types.ObjectId(id)) },
      $or: [{ artistKey: { $in: artists.map(normalizeTrackIdentity) } }, { artist: { $in: artists } }],
    }).select('_id name artist audio picture duration listens').sort({ _id: -1 }).limit(6).lean().exec() : [];
    if (matches.length) return { items: matches.map(toTrackListItem), basis: 'artists' };
    // This is a catalogue fallback, never presented as a personal prediction.
    return { items: [], basis: artists.length ? 'no-matches' : 'no-signal' };
  }

  private async readActivityStream(
    stream: ActivityStream,
    recipientId: Types.ObjectId,
    authorIds: Types.ObjectId[],
    after: ActivityPosition | null,
    budget: { rows: number; reserved: number },
  ): Promise<void> {
    const select = stream.source === 'comments'
      ? '_id authorId track_id rating createdAt'
      : '_id ownerId name artist audio picture duration listens publishedAt';
    const sort: Record<string, 1 | -1> = stream.legacy || stream.source === 'comments'
      ? (stream.source === 'comments' && !stream.legacy ? { createdAt: -1, _id: -1 } : { _id: -1 })
      : { publishedAt: -1, _id: -1 };
    let raw: (ActivityCommentRow | ActivityTrackRow)[];
    const filter: Record<string, unknown> = { authorId: { $in: authorIds }, migrationQuarantineId: { $exists: false } };
    if (stream.source === 'tracks') {
      delete filter.authorId;
      delete filter.migrationQuarantineId;
      Object.assign(filter, available, { ownerId: { $in: authorIds } });
    }
    if (stream.legacy) {
      const timeField = stream.source === 'comments' ? 'createdAt' : 'publishedAt';
      Object.assign(filter, { [timeField]: { $not: { $gte: ACTIVITY_EPOCH } } });
      if (stream.pageAfter) {
        const bound = stream.firstLoad
          ? this.maxObjectIdForSecond(Math.floor(stream.pageAfter.at.getTime() / 1000))
          : new Types.ObjectId(stream.pageAfter.id);
        filter._id = stream.firstLoad ? { $lte: bound } : { $lt: bound };
      }
    } else {
      const timeField = stream.source === 'comments' ? 'createdAt' : 'publishedAt';
      const range: Record<string, unknown> = { $gte: ACTIVITY_EPOCH };
      if (stream.pageAfter) {
        const cursorId = new Types.ObjectId(stream.pageAfter.id);
        filter.$or = [
          { [timeField]: { $gte: ACTIVITY_EPOCH, $lt: stream.pageAfter.at } },
          { [timeField]: stream.pageAfter.at, _id: stream.firstLoad ? { $lte: cursorId } : { $lt: cursorId } },
        ];
      } else {
        filter[timeField] = range;
      }
    }
    const remaining = ACTIVITY_MAX_CANDIDATE_ROWS - budget.rows - budget.reserved;
    if (remaining <= 0) {
      if (ACTIVITY_MAX_CANDIDATE_ROWS - budget.rows <= 0) stream.paused = true;
      else stream.deferred = true;
      return;
    }
    const limit = Math.min(ACTIVITY_QUERY_BATCH, remaining);
    budget.reserved += limit;
    try {
      if (stream.source === 'comments') {
        raw = await this.comments.find(filter).select(select).sort(sort).limit(limit).lean().exec() as unknown as ActivityCommentRow[];
      } else {
        raw = await this.tracks.find(filter).select(select).sort(sort).limit(limit).lean().exec() as unknown as ActivityTrackRow[];
      }
    } catch (error) {
      budget.reserved -= limit;
      throw error;
    }
    budget.reserved -= limit;
    budget.rows += raw.length;
    stream.firstLoad = false;
    const lastRaw = raw.at(-1);
    if (!raw.length) stream.exhausted = true;
    else if (raw.length < limit) stream.exhausted = true;
    if (lastRaw) {
      const at = stream.source === 'comments'
        ? ((lastRaw as ActivityCommentRow).createdAt ?? lastRaw._id.getTimestamp())
        : ((lastRaw as ActivityTrackRow).publishedAt ?? lastRaw._id.getTimestamp());
      stream.pageAfter = { at, id: String(lastRaw._id) };
    }
    const afterAt = after ? new Date(after.at).getTime() : null;
    const afterTuple = (at: Date, id: string, kind: ActivityKind) => {
      if (afterAt === null) return true;
      const eventAt = at.getTime();
      if (eventAt !== afterAt) return eventAt < afterAt;
      if (id !== after!.id) return id < after!.id;
      return kind < after!.kind;
    };
    if (stream.source === 'comments') {
      const comments = (raw as ActivityCommentRow[])
        .map((row) => ({ row, at: row.createdAt ?? row._id.getTimestamp() }))
        .filter(({ row, at }) => afterTuple(at, String(row._id), 'comment'));
      const commentAuthorIds = [...new Map(comments.map(({ row }) => [String(row.authorId), row.authorId])).values()];
      const enabled = commentAuthorIds.length
        ? await this.users.find({ _id: { $in: commentAuthorIds }, disabled: false }).select('_id').lean().exec()
        : [];
      const enabledIds = new Set(enabled.map((row) => String(row._id)));
      const allowed = comments.filter(({ row }) => enabledIds.has(String(row.authorId)));
      const trackIds = [...new Map(allowed.map(({ row }) => [String(row.track_id), row.track_id])).values()];
      const tracks = trackIds.length
        ? await this.tracks.find({ _id: { $in: trackIds }, ...available })
          .select('_id name artist audio picture duration listens').lean().exec()
        : [];
      const trackById = new Map(tracks.map((row) => [String(row._id), row]));
      stream.rows = comments.map(({ row, at }) => {
        const enabledAuthor = enabledIds.has(String(row.authorId));
        const track = enabledAuthor ? trackById.get(String(row.track_id)) ?? null : null;
        return {
          sourceId: row._id, id: String(row._id), authorId: String(row.authorId), kind: 'comment',
          action: row.rating ? 'rating' : 'comment', at, track, visible: Boolean(track),
        } satisfies ActivityEvent;
      });
    } else {
      const tracks = (raw as ActivityTrackRow[])
        .map((row) => ({ row, at: row.publishedAt ?? row._id.getTimestamp() }))
        .filter(({ row, at }) => afterTuple(at, String(row._id), 'upload'));
      const ownerIds = [...new Map(tracks.map(({ row }) => [String(row.ownerId), row.ownerId!])).values()];
      const enabled = ownerIds.length
        ? await this.users.find({ _id: { $in: ownerIds }, disabled: false }).select('_id').lean().exec()
        : [];
      const enabledIds = new Set(enabled.map((row) => String(row._id)));
      stream.rows = tracks.map(({ row, at }) => {
        const visible = enabledIds.has(String(row.ownerId));
        return {
          sourceId: row._id, id: String(row._id), authorId: String(row.ownerId), kind: 'upload',
          action: 'upload', at, track: visible ? row : null, visible,
        } satisfies ActivityEvent;
      });
    }
    stream.index = 0;
  }

  private maxObjectIdForSecond(seconds: number): Types.ObjectId {
    return new Types.ObjectId(`${seconds.toString(16).padStart(8, '0')}${'f'.repeat(16)}`);
  }

  private async peekActivityStream(
    stream: ActivityStream,
    recipientId: Types.ObjectId,
    authorIds: Types.ObjectId[],
    after: ActivityPosition | null,
    budget: { rows: number; reserved: number },
  ): Promise<ActivityEvent | null> {
    stream.deferred = false;
    while (stream.index >= stream.rows.length) {
      if (stream.exhausted || stream.paused) return null;
      await this.readActivityStream(stream, recipientId, authorIds, after, budget);
      if (stream.deferred) return null;
    }
    return stream.rows[stream.index] ?? null;
  }

  private compareActivityEvents(left: ActivityEvent, right: ActivityEvent): number {
    const at = right.at.getTime() - left.at.getTime();
    if (at !== 0) return at;
    if (left.id !== right.id) return left.id > right.id ? -1 : 1;
    if (left.kind === right.kind) return 0;
    return left.kind > right.kind ? -1 : 1;
  }

  async activity(userId: string, cursor?: string): Promise<HomeActivityPage> {
    const scope = fingerprint(`home:activity:${userId}`);
    let after: ActivityPosition | null = null;
    try {
      if (cursor !== undefined) {
        const bytes = Buffer.from(cursor, 'base64url');
        if (cursor.length > 512 || bytes.toString('base64url') !== cursor) throw new Error();
        const value = JSON.parse(bytes.toString('utf8')) as ActivityPosition;
        if (!value || Object.keys(value).length !== 5 || value.v !== 3 || value.scope !== scope
          || typeof value.id !== 'string' || !/^[a-f0-9]{24}$/.test(value.id)
          || typeof value.at !== 'string' || new Date(value.at).toISOString() !== value.at
          || !['upload', 'comment'].includes(value.kind)) throw new Error();
        after = value;
      }
    } catch {
      throw new BadRequestException('Invalid cursor for this account or list');
    }
    const me = new Types.ObjectId(userId);
    const relations = await this.relations.find({
      $or: [{ userLowId: me }, { userHighId: me }],
      status: 'accepted', blockedByLow: false, blockedByHigh: false,
    }).select('userLowId userHighId').lean().exec();
    const ids = relations.map((row) => row.userLowId.equals(me) ? row.userHighId : row.userLowId);
    const authorIds = (await this.users.find({ _id: { $in: ids }, disabled: false }).select('_id').lean().exec())
      .map((row) => row._id);
    if (!authorIds.length) return { items: [], nextCursor: null };
    const initial = (source: ActivityStream['source'], legacy: boolean, kind: ActivityKind): ActivityStream => ({
      source, legacy, kind, rows: [], index: 0, exhausted: false, paused: false, deferred: false, firstLoad: true,
      pageAfter: after ? { at: new Date(after.at), id: after.id } : null,
    });
    const streams: ActivityStream[] = [
      initial('comments', false, 'comment'),
      initial('comments', true, 'comment'),
      initial('tracks', false, 'upload'),
      initial('tracks', true, 'upload'),
    ];
    const budget = { rows: 0, reserved: 0 };
    const selected: ActivityEvent[] = [];
    let lastConsumed: ActivityEvent | null = null;
    let hasMore = false;
    while (selected.length <= ACTIVITY_PAGE_SIZE) {
      const heads = await Promise.all(streams.map((stream) =>
        this.peekActivityStream(stream, me, authorIds, after, budget)));
      let best = -1;
      for (let index = 0; index < streams.length; index += 1) {
        const candidate = heads[index];
        if (!candidate) continue;
        if (best < 0 || this.compareActivityEvents(candidate, heads[best]!) < 0) best = index;
      }
      if (best < 0) {
        if (streams.some((stream) => stream.deferred)) continue;
        break;
      }
      const chosen = heads[best]!;
      if (chosen.visible && selected.length >= ACTIVITY_PAGE_SIZE) { hasMore = true; break; }
      streams[best]!.index += 1;
      lastConsumed = chosen;
      if (chosen.visible) selected.push(chosen);
    }
    const paused = streams.some((stream) => stream.paused);
    const continuation = hasMore || (paused && lastConsumed !== null);
    const page = selected.slice(0, ACTIVITY_PAGE_SIZE);
    const pageAuthorIds = [...new Map(page.map((row) => [row.authorId, new Types.ObjectId(row.authorId)])).values()];
    const users = await this.users.find({ _id: { $in: pageAuthorIds }, disabled: false })
      .select('username displayName').lean().exec();
    const authors = new Map(users.map((row) => [String(row._id), { username: row.username, displayName: row.displayName }]));
    return {
      items: page.flatMap((row) => {
        const user = authors.get(row.authorId);
        return user && row.track ? [{
          id: row.id, user, action: row.action, track: toTrackListItem(row.track), at: row.at.toISOString(),
        }] : [];
      }),
      nextCursor: continuation && lastConsumed ? Buffer.from(JSON.stringify({
        v: 3, scope, at: lastConsumed.at.toISOString(), id: lastConsumed.id, kind: lastConsumed.kind,
      } satisfies ActivityPosition)).toString('base64url') : null,
    };
  }
}
