import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Types, type Connection, type Model } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { PermissionService } from '../auth/permission.service.js';
import { SessionService, type Actor } from '../auth/session.service.js';
import { DeletionAccepted } from '../contracts/track.contract.js';
import { CacheEvent, type CacheEventDocument } from '../maintenance/schemas/cache-event.schema.js';
import { MediaOperation, type MediaOperationDocument } from '../maintenance/schemas/media-operation.schema.js';
import { Track, type TrackDocument } from './schemas/track.schema.js';
import { assertValidTrackId } from './track-id.js';
import { currentRequestId } from '../observability/correlation.js';
import { emitLog } from '../observability/logging.js';

export interface DeletionAuditContext {
  requestId?: string;
  confirmationToken?: unknown;
  sessionToken?: string;
  enforceAdminConfirmation?: boolean;
}

@Injectable()
export class TrackDeletionService {
  constructor(
    @InjectModel(Track.name) private readonly trackModel: Model<TrackDocument>,
    @InjectModel(MediaOperation.name) private readonly operationModel: Model<MediaOperationDocument>,
    @InjectModel(CacheEvent.name) private readonly cacheEventModel: Model<CacheEventDocument>,
    @InjectConnection() private readonly connection: Connection,
    private readonly sessions: SessionService,
  ) {}

  async unpublish(id: string, reason: string, actor: Actor, audit?: DeletionAuditContext): Promise<DeletionAccepted> {
    if (actor.role !== 'admin') throw new ForbiddenException('Moderator access required');
    if (!actor.mfaEnabled) throw new ForbiddenException('MFA enrollment is required for operator actions');
    if (!reason.trim()) throw new BadRequestException('A moderation reason is required');
    return this.deleteOne(id, actor, reason.trim(), audit);
  }

  async deleteOne(id: string, actor?: Actor, moderationReason?: string, audit?: DeletionAuditContext): Promise<DeletionAccepted> {
    const identity = new PermissionService().requireActor(actor);
    if (moderationReason && identity.role !== 'admin') throw new ForbiddenException('Moderator access required');
    assertValidTrackId(id);
    const trackId = new Types.ObjectId(id);
    const newOperationId = randomUUID();
    let operationId: string | undefined;
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        const current = await this.trackModel.findById(trackId).session(session).lean().exec();
        if (!current) throw new NotFoundException(`Track with id "${id}" was not found`);

        new PermissionService().assertOwner(identity, current.ownerId);
        const adminOverride = identity.role === 'admin'
          && (Boolean(moderationReason) || String(current.ownerId ?? '') !== identity.id);
        if (adminOverride) {
          if (!identity.mfaEnabled) throw new ForbiddenException('MFA enrollment is required for operator actions');
          if (audit?.enforceAdminConfirmation === true) {
            await this.sessions.consumeConfirmation(audit.confirmationToken, identity, audit.sessionToken, session);
          }
          const requestId = audit?.requestId ?? currentRequestId();
          await this.connection.collection('adminaudit').insertOne({
            at: new Date(),
            action: moderationReason ? 'track.unpublish' : 'track.delete_admin',
            actorId: identity.id,
            actorUsername: identity.username,
            actorRole: identity.role,
            targetType: 'track',
            targetId: id,
            ...(moderationReason ? { reason: moderationReason } : {}),
            ...(requestId ? { requestId } : {}),
          }, { session });
        }
        const trackSuffix = new RegExp(`:${trackId.toHexString()}$`);
        await this.connection.collection<{ _id: string }>('musicfindingentries').deleteMany({ _id: { $regex: trackSuffix } }, { session });
        await this.connection.collection<{ _id: string }>('artworkwearresets').deleteMany({ _id: { $regex: trackSuffix } }, { session });
        if (moderationReason) {
          await this.trackModel.updateOne({ _id: trackId }, { $set: {
            moderationRemovedAt: new Date(), moderationActorId: new Types.ObjectId(identity.id), moderationReason,
          } }, { session });
          await this.connection.collection('trackreports').updateMany({ trackId, state: 'open' },
            { $set: { state: 'removed', resolvedAt: new Date(), moderatorId: new Types.ObjectId(identity.id) } }, { session });
        }
        if (current.lifecycle !== 'active') {
          const existing = await this.operationModel.findOne({ kind: 'delete', trackId }).session(session).lean().exec();
          if (!existing) throw new Error('Track lifecycle has no matching delete operation');
          operationId = existing.operationId;
          return;
        }

        const transitioned = await this.trackModel.updateOne(
          { _id: trackId, lifecycle: 'active', ...(identity.role === 'admin' ? {} : { ownerId: new Types.ObjectId(identity.id) }) },
          { $set: { lifecycle: 'deleting' } },
          { session },
        ).exec();
        if (transitioned.matchedCount !== 1) throw new Error('Track lifecycle changed while accepting deletion');

        operationId = newOperationId;
        const requestId = currentRequestId();
        await this.operationModel.create([{
          operationId,
          kind: 'delete',
          trackId,
          ...(requestId ? { requestId } : {}),
          ...(current.audio ? { audioKey: current.audio } : {}),
          ...(current.picture ? { pictureKey: current.picture } : {}),
          ownerId: current.ownerId ?? null,
          state: 'cleanup',
          attempts: 0,
          nextAttemptAt: new Date(),
        }], { session });
        await this.cacheEventModel.create([{
          eventId: `track.deleted:${id}`,
          type: 'track.deleted',
          trackId,
          ...(requestId ? { requestId } : {}),
          state: 'pending',
          attempts: 0,
          nextAttemptAt: new Date(),
        }], { session });
      });
    } finally {
      await session.endSession();
    }
    if (!operationId) throw new Error('Delete transaction committed without returning its operation');
    const requestId = currentRequestId();
    emitLog('info', 'background.job.enqueued', {
      ...(requestId ? { requestId } : {}),
      operationId,
      kind: 'delete',
    });
    return Object.assign(new DeletionAccepted(), { _id: id, operationId, status: 'accepted' as const });
  }
}
