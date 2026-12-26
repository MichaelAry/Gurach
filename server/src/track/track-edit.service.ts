import { BadRequestException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import mongoose, { Types, type Connection, type Model } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { PermissionService } from '../auth/permission.service.js';
import type { Actor } from '../auth/session.service.js';
import type { TrackDetail } from '../contracts/track.contract.js';
import { CacheEvent, type CacheEventDocument } from '../maintenance/schemas/cache-event.schema.js';
import type { UpdateTrackDto } from './dto/update-track.dto.js';
import { DuplicateTrackError } from './duplicate-track.error.js';
import { toTrackDetail } from './mappers/track.mapper.js';
import { isTrackIdentityIndex, Track, TRACK_IDENTITY_INDEX, type TrackDocument } from './schemas/track.schema.js';
import { assertValidTrackId } from './track-id.js';
import { findDuplicateTrack, normalizeTrackIdentity } from './track-identity.js';
import { currentRequestId } from '../observability/correlation.js';

@Injectable()
export class TrackEditService {
  constructor(
    @InjectModel(Track.name) private readonly trackModel: Model<TrackDocument>,
    @InjectModel(CacheEvent.name) private readonly cacheEventModel: Model<CacheEventDocument>,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  async update(id: string, dto: UpdateTrackDto, actor?: Actor): Promise<TrackDetail> {
    const permissions = new PermissionService();
    const identity = permissions.requireActor(actor);
    assertValidTrackId(id);
    if (dto.name === undefined && dto.artist === undefined && dto.text === undefined && dto.album === undefined && dto.genres === undefined) {
      throw new BadRequestException('Provide at least one of: name, artist, text, album, genres');
    }
    const trackId = new Types.ObjectId(id);
    const eventId = `${randomUUID()}:updated`;
    let nameKey = '';
    let artistKey = '';
    let result: TrackDetail | undefined;
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        const current = await this.trackModel.findOne({ _id: trackId, lifecycle: 'active' }).session(session).lean().exec();
        if (!current) throw new NotFoundException(`Track with id "${id}" was not found`);
        permissions.assertOwner(identity, current.ownerId);
        const adminOverride = identity.role === 'admin' && String(current.ownerId ?? '') !== identity.id;
        if (adminOverride && !identity.mfaEnabled) {
          throw new ForbiddenException('MFA enrollment is required for operator actions');
        }

        const indexes = await this.trackModel.collection.listIndexes().toArray();
        if (!indexes.some(isTrackIdentityIndex)) {
          throw new ServiceUnavailableException('Track identity index is missing; run migration 008-track-identity');
        }
        nameKey = normalizeTrackIdentity(dto.name ?? current.name);
        artistKey = normalizeTrackIdentity(dto.artist ?? current.artist);
        const duplicate = await findDuplicateTrack(this.trackModel, nameKey, artistKey, trackId);
        if (duplicate) throw new DuplicateTrackError(duplicate);

        const identityChanged = nameKey !== normalizeTrackIdentity(current.name)
          || artistKey !== normalizeTrackIdentity(current.artist);
        const albumChanged = dto.album !== undefined && (dto.album || null) !== (current.album || null);
        const genresChanged = dto.genres !== undefined && !isDeepStrictEqual(dto.genres, current.genres ?? []);
        const externalIds = Object.assign({}, current.externalIds);
        if (identityChanged) {
          delete externalIds.discogsReleaseId;
          delete externalIds.audioDbTrackId;
          delete externalIds.recordingMbid;
        }
        if (identityChanged || albumChanged) delete externalIds.releaseMbid;
        const provenance = Object.assign({}, current.provenance);
        if (albumChanged) provenance.albumSource = 'manual';
        if (genresChanged) {
          provenance.genreEvidence = provenance.genreEvidence?.filter(({ genre }) => dto.genres!.includes(genre));
          provenance.manualGenres = dto.genres!.filter((genre) => !provenance.genreEvidence?.some((entry) => entry.genre === genre));
        }

        // An explicit $set keeps media, fingerprints, ownership and counters untouched.
        // The transaction retries against fresh metadata after concurrent edits/deletion.
        const updated = await this.trackModel.findOneAndUpdate(
          { _id: trackId, lifecycle: 'active', ...(identity.role === 'admin' ? {} : { ownerId: new Types.ObjectId(identity.id) }) },
          { $set: {
            ...(dto.name !== undefined ? { name: dto.name } : {}),
            ...(dto.artist !== undefined ? { artist: dto.artist } : {}),
            ...(dto.text !== undefined ? { text: dto.text } : {}),
            ...(albumChanged ? { album: dto.album || null } : {}),
            ...(genresChanged ? { genres: dto.genres } : {}),
            ...(albumChanged || genresChanged ? { provenance } : {}),
            nameKey,
            artistKey,
            ...((identityChanged || albumChanged) && Object.keys(externalIds).length ? { externalIds } : {}),
          }, ...((identityChanged || albumChanged) && !Object.keys(externalIds).length ? { $unset: { externalIds: '' } } : {}) },
          { session, returnDocument: 'after', runValidators: true },
        ).select('_id name artist audio picture duration listens text ownerId album genres externalIds provenance publishedAt').lean().exec();
        if (!updated) throw new NotFoundException(`Track with id "${id}" was not found`);
        const requestId = currentRequestId();
        if (adminOverride) {
          await this.connection.collection('adminaudit').insertOne({
            at: new Date(), action: 'track.edit_admin', actorId: identity.id,
            actorUsername: identity.username, actorRole: identity.role,
            targetType: 'track', targetId: id,
            ...(requestId ? { requestId } : {}),
          }, { session });
        }
        await this.cacheEventModel.create([{
          eventId,
          type: 'track.updated',
          trackId,
          ...(requestId ? { requestId } : {}),
          state: 'pending',
          attempts: 0,
          nextAttemptAt: new Date(),
        }], { session });
        result = toTrackDetail(updated);
      });
    } catch (error) {
      if (error instanceof mongoose.mongo.MongoServerError && error.code === 11000
        && error.message.includes(`index: ${TRACK_IDENTITY_INDEX} dup key`)) {
        const existing = await findDuplicateTrack(this.trackModel, nameKey, artistKey, trackId).catch(() => undefined);
        throw new DuplicateTrackError(existing);
      }
      throw error;
    } finally {
      await session.endSession();
    }
    if (!result) throw new Error('Update transaction committed without returning its track');
    return result;
  }
}
