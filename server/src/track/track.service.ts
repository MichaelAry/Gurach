import { BadRequestException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import mongoose, { Types, type Connection, type Model } from 'mongoose';
import type { Actor } from '../auth/session.service.js';
import { decodeCursor, decodeScopedCursor, encodeCursor, encodeScopedCursor } from '../common/cursor.js';
import { ListenResult, TrackListPage, TrackSearchPage, type DeletionAccepted, type TrackDetail, type UploadJobStatus } from '../contracts/track.contract.js';
import type { StagingService } from '../file/staging.service.js';
import type { MediaOperation } from '../maintenance/schemas/media-operation.schema.js';
import type { CreateTrackDto } from './dto/create-track.dto.js';
import type { ListTracksQuery } from './dto/list-tracks-query.dto.js';
import { searchCursorScope, type SearchTracksQuery } from './dto/search-tracks-query.dto.js';
import type { UpdateTrackDto } from './dto/update-track.dto.js';
import { toTrackDetail, toTrackListItem, type TrackListRecord } from './mappers/track.mapper.js';
import { Track, type TrackDocument } from './schemas/track.schema.js';
import { TrackDeletionService } from './track-deletion.service.js';
import { TrackEditService } from './track-edit.service.js';
import { assertValidTrackId } from './track-id.js';
import { TrackPublicationService, type TrackPublicationJob } from './track-publication.service.js';
import { TrackUploadJobsService } from './track-upload-jobs.service.js';

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

@Injectable()
export class TrackService {
  constructor(
    @InjectModel(Track.name) private readonly trackModel: Model<TrackDocument>,
    @InjectConnection() private readonly connection: Connection,
    private readonly publication: TrackPublicationService,
    private readonly uploadJobs: TrackUploadJobsService,
    private readonly editor: TrackEditService,
    private readonly deletion: TrackDeletionService,
  ) {}

  enqueue(
    dto: CreateTrackDto,
    picture: Express.Multer.File,
    audio: Express.Multer.File,
    operationId: string,
    actor: Actor,
  ): Promise<UploadJobStatus> {
    return this.uploadJobs.enqueue(dto, picture, audio, operationId, actor);
  }

  uploadStatus(operationId: string, actor: Actor): Promise<UploadJobStatus> {
    return this.uploadJobs.uploadStatus(operationId, actor);
  }

  processUpload(operation: MediaOperation, staging: StagingService): Promise<void> {
    return this.uploadJobs.processUpload(operation, staging);
  }

  create(
    dto: CreateTrackDto,
    picture: Express.Multer.File,
    audio: Express.Multer.File,
    operationId: string,
    actor?: Actor,
    job?: TrackPublicationJob,
  ): Promise<TrackDetail> {
    return this.publication.create(dto, picture, audio, operationId, actor, job);
  }

  update(id: string, dto: UpdateTrackDto, actor?: Actor): Promise<TrackDetail> {
    return this.editor.update(id, dto, actor);
  }

  unpublish(id: string, reason: string, actor: Actor, audit?: { requestId?: string; confirmationToken?: unknown; sessionToken?: string; enforceAdminConfirmation?: boolean }): Promise<DeletionAccepted> {
    return this.deletion.unpublish(id, reason, actor, audit);
  }

  deleteOne(id: string, actor?: Actor, moderationReason?: string, audit?: { requestId?: string; confirmationToken?: unknown; sessionToken?: string; enforceAdminConfirmation?: boolean }): Promise<DeletionAccepted> {
    return this.deletion.deleteOne(id, actor, moderationReason, audit);
  }

  async getPage(query: ListTracksQuery): Promise<TrackListPage> {
    const after = query.cursor ? decodeCursor(query.cursor).after : undefined;
    const filter: Record<string, unknown> = { lifecycle: 'active' };
    if (after) filter._id = { $gt: new Types.ObjectId(after) };
    const records = (await this.trackModel
      .find(filter)
      .select('_id name artist audio picture duration listens')
      .sort({ _id: 1 })
      .limit(query.count + 1)
      .lean()
      .exec()) as TrackListRecord[];

    const hasMore = records.length > query.count;
    const pageRecords = records.slice(0, query.count);
    return Object.assign(new TrackListPage(), {
      items: pageRecords.map(toTrackListItem),
      nextCursor:
        hasMore && pageRecords.length > 0
          ? encodeCursor({ after: String(pageRecords.at(-1)!._id) })
          : null,
    });
  }

  async getOne(id: string): Promise<TrackDetail> {
    assertValidTrackId(id);

    const track = (await this.trackModel
      .findOne({ _id: new Types.ObjectId(id), lifecycle: 'active' })
      .select('_id name artist audio picture duration listens text ownerId album genres externalIds provenance publishedAt')
      .lean()
      .exec()) as TrackListRecord | null;

    if (!track) {
      throw new NotFoundException(`Track with id "${id}" was not found`);
    }

    return toTrackDetail(track);
  }

  async reports(actor: Actor) {
    if (actor.role !== 'admin') throw new ForbiddenException('Moderator access required');
    if (!actor.mfaEnabled) throw new ForbiddenException('MFA enrollment is required for operator actions');
    return this.connection.collection('trackreports').find({ state: 'open' }).sort({ _id: -1 }).limit(100).toArray();
  }

  async report(id: string, reason: string, actor: Actor): Promise<void> {
    assertValidTrackId(id);
    if (!reason.trim()) throw new BadRequestException('A report reason is required');
    if (!await this.trackModel.exists({ _id: id, lifecycle: 'active' })) throw new NotFoundException('Track not found');
    const indexes = await this.connection.collection('trackreports').listIndexes().toArray().catch(() => []);
    if (!indexes.some((index) => index.name === 'track_report_actor_unique' && index.unique)) throw new ServiceUnavailableException('Run migration 012-controlled-registration');
    try {
      await this.connection.collection('trackreports').updateOne({ trackId: new Types.ObjectId(id), reporterId: new Types.ObjectId(actor.id) },
        { $setOnInsert: { reason: reason.trim(), createdAt: new Date(), state: 'open' } }, { upsert: true });
    } catch (error) {
      if (!(error instanceof mongoose.mongo.MongoServerError && error.code === 11000
        && error.message.includes('track_report_actor_unique'))) throw error;
    }
  }

  async listen(id: string): Promise<ListenResult> {
    assertValidTrackId(id);

    // Атомарный инкремент: без race-условий read-modify-write.
    // Документ не найден → 404, как и раньше.
    const updated = await this.trackModel
      .findOneAndUpdate({ _id: new Types.ObjectId(id), lifecycle: 'active' }, { $inc: { listens: 1 } }, { returnDocument: 'after' })
      .select('listens')
      .exec();

    if (!updated) {
      throw new NotFoundException(`Track with id "${id}" was not found`);
    }

    return Object.assign(new ListenResult(), { listens: updated.listens });
  }

  async search(query: SearchTracksQuery): Promise<TrackSearchPage> {
    const { query: term, name, artist, text, nameOrArtist } = query;
    const scope = searchCursorScope({ query: term, name, artist, text, nameOrArtist });
    const cursor = query.cursor ? decodeScopedCursor(query.cursor) : undefined;
    if (cursor && cursor.scope !== scope) {
      throw new BadRequestException('"cursor" does not match the search filters');
    }

    const filter: Record<string, unknown> = { lifecycle: 'active' };

    if (term) {
      const re = new RegExp(escapeRegex(term), 'i');
      filter.$or = [{ name: re }, { artist: re }, { text: re }];
    }

    if (nameOrArtist) {
      const re = new RegExp(escapeRegex(nameOrArtist), 'i');
      // A separate clause preserves AND semantics with the legacy query filter.
      filter.$and = [{ $or: [{ name: re }, { artist: re }] }];
    }

    if (name) {
      filter.name = new RegExp(escapeRegex(name), 'i');
    }
    if (artist) {
      filter.artist = new RegExp(escapeRegex(artist), 'i');
    }
    if (text) {
      filter.text = new RegExp(escapeRegex(text), 'i');
    }

    if (Object.keys(filter).length === 0) {
      throw new BadRequestException(
        'Provide at least one of: query, name, artist, text',
      );
    }

    if (cursor) filter._id = { $gt: new Types.ObjectId(cursor.after) };
    const records = (await this.trackModel
      .find(filter)
      .select('_id name artist audio picture duration listens')
      .sort({ _id: 1 })
      .limit(query.count + 1)
      .lean()
      .exec()) as TrackListRecord[];
    const hasMore = records.length > query.count;
    const pageRecords = records.slice(0, query.count);
    return Object.assign(new TrackSearchPage(), {
      items: pageRecords.map(toTrackListItem),
      nextCursor: hasMore && pageRecords.length > 0
        ? encodeScopedCursor({ after: String(pageRecords.at(-1)!._id), scope })
        : null,
    });
  }
}
