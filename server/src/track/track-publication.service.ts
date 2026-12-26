import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import mongoose, { Types, type Connection, type Model } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { PermissionService } from '../auth/permission.service.js';
import type { Actor } from '../auth/session.service.js';
import type { TrackDetail } from '../contracts/track.contract.js';
import { commitAccountQuota } from '../file/account-quota.js';
import { AudioFingerprintService, similarAudio, type AudioFingerprints } from '../file/audio-fingerprint.service.js';
import { FileService, FileType } from '../file/file.service.js';
import { FILE_POLICY } from '../file/file-policy.js';
import { MediaValidatorService } from '../file/media-validator.service.js';
import { CacheEvent, type CacheEventDocument } from '../maintenance/schemas/cache-event.schema.js';
import { MediaOperation, type MediaOperationDocument } from '../maintenance/schemas/media-operation.schema.js';
import type { CreateTrackDto } from './dto/create-track.dto.js';
import { DuplicateTrackError } from './duplicate-track.error.js';
import { toTrackDetail } from './mappers/track.mapper.js';
import { AUDIO_EXACT_INDEXES, isAudioExactIndex, isTrackIdentityIndex, Track, TRACK_IDENTITY_INDEX, type TrackDocument } from './schemas/track.schema.js';
import { findDuplicateTrack, normalizeTrackIdentity } from './track-identity.js';
import { currentRequestId } from '../observability/correlation.js';

export interface TrackPublicationJob {
  operation: MediaOperation;
  output: string;
}

@Injectable()
export class TrackPublicationService {
  private readonly logger = new Logger(TrackPublicationService.name);

  constructor(
    @InjectModel(Track.name) private readonly trackModel: Model<TrackDocument>,
    @InjectModel(MediaOperation.name) private readonly operationModel: Model<MediaOperationDocument>,
    @InjectModel(CacheEvent.name) private readonly cacheEventModel: Model<CacheEventDocument>,
    @InjectConnection() private readonly connection: Connection,
    private readonly fileService: FileService,
    private readonly mediaValidator: MediaValidatorService,
    private readonly fingerprints: AudioFingerprintService,
  ) {}

  async create(
    dto: CreateTrackDto,
    picture: Express.Multer.File,
    audio: Express.Multer.File,
    operationId: string,
    actor?: Actor,
    job?: TrackPublicationJob,
  ): Promise<TrackDetail> {
    const identity = new PermissionService().requireActor(actor);
    if (!audio) {
      throw new BadRequestException('Audio file is required');
    }
    if (!picture) {
      throw new BadRequestException('Picture file is required');
    }
    if (!operationId || !/^[a-f0-9-]{36}$/i.test(operationId)) {
      throw new BadRequestException('Upload operation identity is missing or invalid');
    }

    const trackId = job?.operation.trackId ?? new Types.ObjectId();
    let intentCreated = false;
    let committed = false;
    let leaseToken: string | undefined = job?.operation.leaseToken;
    let audioPrints: AudioFingerprints | undefined;

    const nameKey = normalizeTrackIdentity(dto.name);
    const artistKey = normalizeTrackIdentity(dto.artist);
    try {
      const indexes = await this.trackModel.collection.listIndexes().toArray().catch((error: unknown) => {
        if (error instanceof mongoose.mongo.MongoServerError && error.code === 26) return [];
        throw error;
      });
      if (!indexes.some(isTrackIdentityIndex)) {
        throw new ServiceUnavailableException('Track identity index is missing; run migration 008-track-identity');
      }
      if (!AUDIO_EXACT_INDEXES.every((definition) => indexes.some((index) => isAudioExactIndex(index, definition)))) {
        throw new ServiceUnavailableException('Audio fingerprint indexes are missing; run migration 009-audio-fingerprint-indexes');
      }
      const existing = await findDuplicateTrack(this.trackModel, nameKey, artistKey);
      if (existing) throw new DuplicateTrackError(existing);
      const [audioValidation, coverValidation] = await Promise.allSettled([
        this.mediaValidator.validateAudio(audio.path, audio.originalname),
        this.mediaValidator.validateCover(picture.path, picture.originalname),
      ]);
      if (audioValidation.status === 'rejected') throw audioValidation.reason;
      if (coverValidation.status === 'rejected') throw coverValidation.reason;
      const audioMetadata = audioValidation.value;
      const coverMetadata = coverValidation.value;
      if (audioMetadata.durationSeconds > FILE_POLICY.maxAudioDurationSeconds) {
        throw new BadRequestException('Audio duration exceeds one hour');
      }
      // Still private: no allocated or public file exists when preflight rejects.
      audioPrints = await this.fingerprints.compute(audio.path);
      await this.assertNoAudioDuplicate(audioPrints);
      const compatiblePath = job?.output ?? path.join(path.dirname(audio.path), `${operationId}.mp3`);
      await this.mediaValidator.createCompatibleAudio(audio.path, compatiblePath);
      const compatibleMetadata = await this.mediaValidator.validateAudio(compatiblePath, 'compatible.mp3');
      if (Math.abs(compatibleMetadata.durationSeconds - audioMetadata.durationSeconds) > 2) {
        throw new BadRequestException('Compatible audio was truncated');
      }
      const compatibleSize = (await stat(compatiblePath)).size;
      await this.assertNoAudioDuplicate(audioPrints);
      await this.assertNoAudioDuplicate(await this.fingerprints.compute(compatiblePath));
      const audioFile = this.fileService.allocateFile(FileType.AUDIO, 'compatible.mp3');
      if (job) audioFile.name = job.operation.audioKey!;
      const pictureFile = this.fileService.allocateFile(FileType.PICTURE, picture.originalname);
      if (job) pictureFile.name = job.operation.pictureKey!;
      const validatedMetadata = {
        audioDurationSeconds: audioMetadata.durationSeconds,
        audioSizeBytes: compatibleSize,
        audioMimeType: audioFile.mimeType,
        audioCodec: compatibleMetadata.codec,
        audioContainer: compatibleMetadata.container,
        pictureSizeBytes: picture.size,
        pictureMimeType: pictureFile.mimeType,
        pictureWidth: coverMetadata.width,
        pictureHeight: coverMetadata.height,
        pictureFormat: coverMetadata.format,
        picturePages: coverMetadata.pages,
      };

      if (!job) {
        const requestId = currentRequestId();
        await this.operationModel.create({
          operationId,
          kind: 'upload',
          trackId,
          ...(requestId ? { requestId } : {}),
          audioKey: audioFile.name,
          pictureKey: pictureFile.name,
          stageDirectory: operationId,
          metadata: validatedMetadata,
          ownerId: new Types.ObjectId(identity.id),
          state: 'uploading',
          attempts: 0,
          nextAttemptAt: new Date(),
          startedAt: new Date(),
        });
        intentCreated = true;

        leaseToken = randomUUID();
        const leased = await this.operationModel.updateOne(
          { operationId, trackId, state: 'uploading' },
          {
            $set: {
              state: 'publishing',
              leaseOwner: `http:${operationId}`,
              leaseToken,
              leaseUntil: new Date(Date.now() + 30_000),
            },
          },
        ).exec();
        if (leased.matchedCount !== 1) throw new Error('Upload operation could not acquire its publication lease');

      }
      if (job) {
        const owned = await this.operationModel.exists({ operationId, state: 'processing', leaseToken, leaseUntil: { $gt: new Date() } }).exec();
        if (!owned) throw new Error('Upload lease lost');
      }
      await this.fileService.publishStagedFile(FileType.AUDIO, compatiblePath, 'compatible.mp3', audioFile.name, Boolean(job));
      await this.fileService.publishStagedFile(FileType.PICTURE, picture.path, picture.originalname, pictureFile.name, Boolean(job));
      if (job) await rm(job.output, { force: true });

      let createdTrack: TrackDocument | undefined;
      const session = await this.connection.startSession();
      try {
        await session.withTransaction(async () => {
          const track = new this.trackModel({
            _id: trackId,
            ownerId: new Types.ObjectId(identity.id),
            // Map explicitly so DTO fields cannot bypass the file layer.
            name: dto.name,
            artist: dto.artist,
            nameKey,
            artistKey,
            ...audioPrints,
            text: dto.text,
            album: dto.catalogMetadata?.album || undefined,
            genres: dto.catalogMetadata?.genres,
            externalIds: dto.catalogMetadata?.externalIds,
            provenance: dto.catalogMetadata && {
              albumSource: dto.catalogMetadata.albumSource ?? (dto.catalogMetadata.album !== undefined ? 'manual' : undefined),
              pictureSource: dto.catalogMetadata.pictureSource ?? 'manual',
              genreEvidence: dto.catalogMetadata.genreEvidence,
              manualGenres: dto.catalogMetadata.genres?.filter((genre) =>
                !dto.catalogMetadata?.genreEvidence?.some((entry) => entry.genre === genre)),
            },
            duration: audioMetadata.durationSeconds,
            listens: 0,
            audio: audioFile.name,
            picture: pictureFile.name,
            lifecycle: 'active',
            publishedAt: new Date(),
          });
          await commitAccountQuota(this.connection, identity.id, operationId, trackId, compatibleSize + picture.size + (job ? audio.size + picture.size : 0), session);
          await track.save({ session });

          const completed = await this.operationModel.updateOne(
            { operationId, trackId, state: job ? 'processing' : 'publishing', leaseToken, ...(job ? { leaseUntil: { $gt: new Date() } } : {}) },
            {
              $set: { state: 'done', ...(job ? { result: 'published', metadata: validatedMetadata } : {}), nextAttemptAt: new Date(), completedAt: new Date() },
              $unset: { leaseOwner: '', leaseToken: '', leaseUntil: '' },
            },
            { session },
          ).exec();
          if (completed.matchedCount !== 1) {
            throw new Error('Upload publication lease was lost before transaction commit');
          }

          const requestId = currentRequestId();
          await this.cacheEventModel.create([{
            eventId: `${operationId}:activated`,
            type: 'track.activated',
            trackId,
            ...(requestId ? { requestId } : {}),
            state: 'pending',
            attempts: 0,
            nextAttemptAt: new Date(),
          }], { session });
          createdTrack = track;
        });
      } finally {
        await session.endSession();
      }
      if (!createdTrack) throw new Error('Upload transaction committed without returning its track');
      committed = true;
      return toTrackDetail(createdTrack);
    } catch (error) {
      if (!job && intentCreated && !committed) await this.markUploadForCleanup(operationId, leaseToken, error);
      // Cleanup must happen before looking up the winner of a publication race.
      if (error instanceof mongoose.mongo.MongoServerError && error.code === 11000
        && error.message.includes(`index: ${TRACK_IDENTITY_INDEX} dup key`)) {
        const existing = await findDuplicateTrack(this.trackModel, nameKey, artistKey).catch(() => undefined);
        throw new DuplicateTrackError(existing);
      }
      if (error instanceof mongoose.mongo.MongoServerError && error.code === 11000 && audioPrints) {
        const definition = AUDIO_EXACT_INDEXES.find(({ name }) => error.message.includes(`index: ${name} dup key`));
        if (definition) {
          const existing = await this.trackModel.findOne({ lifecycle: 'active', [definition.field]: audioPrints[definition.field] })
            .select('_id').lean().exec().catch(() => null);
          throw new DuplicateTrackError(existing ? String(existing._id) : undefined,
            definition.field === 'fileSha256' ? 'file_sha256' : 'decoded_audio_sha256');
        }
      }
      throw error;
    }
  }

  private async assertNoAudioDuplicate(prints: AudioFingerprints): Promise<void> {
    for (const { field } of AUDIO_EXACT_INDEXES) {
      const existing = await this.trackModel.findOne({ lifecycle: 'active', [field]: prints[field] }).select('_id').lean().exec();
      if (existing) throw new DuplicateTrackError(String(existing._id), field === 'fileSha256' ? 'file_sha256' : 'decoded_audio_sha256');
    }
    const duration = prints.audioFingerprint.duration;
    const candidates = this.trackModel.find({ lifecycle: 'active',
      'audioFingerprint.duration': { $gte: duration - 2, $lte: duration + 2 },
    }).select('_id audioFingerprint').lean().cursor();
    try {
      for await (const candidate of candidates) {
        if (candidate.audioFingerprint && similarAudio(prints.audioFingerprint, candidate.audioFingerprint)) {
          throw new DuplicateTrackError(String(candidate._id), 'chromaprint');
        }
      }
    } finally { await candidates.close(); }
  }

  private async markUploadForCleanup(operationId: string, leaseToken: string | undefined, error: unknown): Promise<void> {
    const errorObject = error as { code?: unknown; name?: unknown };
    const rawCode = typeof errorObject?.code === 'string'
      ? errorObject.code
      : typeof errorObject?.name === 'string' ? errorObject.name : 'unknown';
    const lastErrorCode = /^[A-Za-z0-9_-]{1,64}$/.test(rawCode) ? rawCode : 'upload_failed';
    const filter: Record<string, unknown> = leaseToken
      ? {
          $or: [
            { operationId, state: 'uploading' },
            { operationId, state: 'publishing', leaseToken },
          ],
        }
      : { operationId, state: { $in: ['uploading', 'publishing'] } };
    try {
      await this.operationModel.updateOne(filter, {
        $set: { state: 'cleanup', nextAttemptAt: new Date(), lastErrorCode },
        $inc: { attempts: 1 },
        $unset: { leaseOwner: '', leaseToken: '', leaseUntil: '' },
      }).exec();
    } catch (cleanupError) {
      this.logger.error(`Could not mark upload operation ${operationId} for cleanup (${this.safeErrorCode(cleanupError)})`);
    }
  }

  private safeErrorCode(error: unknown): string {
    const value = error as { code?: unknown; name?: unknown };
    const code = typeof value?.code === 'string' ? value.code : typeof value?.name === 'string' ? value.name : 'unknown';
    return /^[A-Za-z0-9_-]{1,64}$/.test(code) ? code : 'unknown';
  }
}
