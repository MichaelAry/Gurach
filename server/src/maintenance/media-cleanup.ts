import { BadRequestException, type Logger } from '@nestjs/common';
import type { Connection, Model } from 'mongoose';
import { quotaAccounts, releaseAccountQuota } from '../file/account-quota.js';
import { FileService, FileType } from '../file/file.service.js';
import type { StagingService } from '../file/staging.service.js';
import type { CommentDocument } from '../comment/schemas/comment.schema.js';
import type { TrackDocument } from '../track/schemas/track.schema.js';
import { LostMaintenanceLeaseError, type ClaimedOperation } from './claimed-media-operation.js';
import type { MediaOperationDocument } from './schemas/media-operation.schema.js';

export class MediaCleanup {
  constructor(
    private readonly trackModel: Model<TrackDocument>,
    private readonly commentModel: Model<CommentDocument>,
    private readonly operationModel: Model<MediaOperationDocument>,
    private readonly connection: Connection,
    private readonly fileService: FileService,
    private readonly logger: Logger,
    private readonly staging?: StagingService,
  ) {}

  async recoverUploads(limit: number): Promise<void> {
    // A crash after DB activation can leave an attempt-local encoded copy.
    const published = await this.operationModel.find({ kind: 'upload', state: 'done', result: 'published',
      derivedCleaned: { $ne: true } }).limit(limit).lean().exec();
    for (const operation of published) {
      await this.staging?.removeDerivedFiles(operation.operationId);
      await this.operationModel.updateOne({ operationId: operation.operationId, state: 'done' },
        { $set: { derivedCleaned: true } }).exec();
    }
    // Expiry fences publication: commitAccountQuota refuses expired holds.
    const expired = quotaAccounts(this.connection).find({ 'quotaEntries': { $elemMatch: {
      state: 'reserved', expiresAt: { $lte: new Date() },
    } } }).limit(limit);
    for await (const user of expired) {
      for (const entry of user.quotaEntries ?? []) {
        if (entry.state !== 'reserved' || !entry.expiresAt || entry.expiresAt > new Date()) continue;
        await this.operationModel.updateOne({ operationId: entry.operationId, kind: 'upload', state: { $in: ['queued', 'processing', 'uploading', 'publishing'] } },
          { $set: { state: 'cleanup', result: 'failed', lastErrorCode: 'quota_expired', nextAttemptAt: new Date() }, $unset: { leaseToken: '', leaseUntil: '', leaseOwner: '' } }).exec();
        await this.staging?.removeOperation(entry.operationId);
        await releaseAccountQuota(this.connection, entry.operationId);
      }
    }
  }

  async removeArtifacts(operation: ClaimedOperation, renewLease: () => Promise<void>): Promise<void> {
    if (operation.kind === 'delete') {
      await this.commentModel.deleteMany({ track_id: operation.trackId }).exec();
      const upload = await this.operationModel.findOne({ trackId: operation.trackId, kind: 'upload', upload: { $exists: true } }).lean().exec();
      if (upload) await this.staging?.removeOperation(upload.operationId);
    }

    await this.removeIfUnreferenced(operation, renewLease, operation.audioKey, FileType.AUDIO, 'audioKey');
    await this.removeIfUnreferenced(operation, renewLease, operation.pictureKey, FileType.PICTURE, 'pictureKey');
    if (operation.kind === 'upload' && operation.upload) await this.staging?.removeOperation(operation.operationId);
  }

  private async removeIfUnreferenced(
    operation: ClaimedOperation,
    renewLease: () => Promise<void>,
    key: string | undefined,
    type: FileType,
    field: 'audioKey' | 'pictureKey',
  ): Promise<void> {
    if (!key) return;
    await renewLease();
    // Old records can contain names outside the UUID storage policy. Leave those
    // files untouched for the explicit reconciliation workflow rather than
    // letting legacy metadata choose a filesystem path.
    try {
      this.fileService.resolveStoredPath(key, type);
    } catch (error) {
      if (error instanceof BadRequestException) {
        this.logger.warn(`Operation ${operation.operationId} has an unsafe legacy ${field}; left for reconciliation`);
        return;
      }
      throw error;
    }
    const trackField = field === 'audioKey' ? 'audio' : 'picture';
    const activeReference = await this.trackModel.exists({
      [trackField]: key,
      lifecycle: 'active',
    }).exec();
    if (activeReference) return;

    const inFlightUploadReference = await this.operationModel.exists({
      operationId: { $ne: operation.operationId },
      kind: 'upload',
      state: { $in: ['queued', 'processing', 'uploading', 'publishing'] },
      [field]: key,
    }).exec();
    if (inFlightUploadReference) return;

    await this.fileService.removeFile(key, type);
  }

  async finalize(operation: ClaimedOperation): Promise<void> {
    await this.connection.transaction(async (session) => {
      if (operation.kind === 'delete') {
        const track = await this.trackModel.findById(operation.trackId).session(session).lean().exec();
        if (track && track.lifecycle !== 'deleting' && track.lifecycle !== 'deleted') {
          throw new Error('Delete operation track is not in a deletable lifecycle state');
        }
        if (track) {
          await this.trackModel.updateOne(
            { _id: operation.trackId, lifecycle: { $in: ['deleting', 'deleted'] } },
            { $set: { lifecycle: 'deleted' } },
            { session },
          ).exec();
        }
      }

      if (operation.kind === 'upload') await releaseAccountQuota(this.connection, operation.operationId, session);
      else await quotaAccounts(this.connection).updateOne({ 'quotaEntries.trackId': operation.trackId },
        { $pull: { quotaEntries: { trackId: operation.trackId, state: 'committed' } } }, { session });

      const completed = await this.operationModel.updateOne(
        {
          operationId: operation.operationId,
          state: 'cleanup',
          leaseToken: operation.leaseToken,
        },
        {
          $set: { state: 'done', nextAttemptAt: new Date(), completedAt: new Date() },
          $unset: { leaseOwner: '', leaseToken: '', leaseUntil: '' },
        },
        { session },
      ).exec();
      if (completed.matchedCount !== 1) throw new LostMaintenanceLeaseError();
    });
  }
}
