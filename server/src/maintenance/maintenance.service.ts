import { DuplicateTrackError } from '../track/duplicate-track.error.js';
import { TrackUploadJobsService } from '../track/track-upload-jobs.service.js';
import { StagingService } from '../file/staging.service.js';
import { BadRequestException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import type { Connection, Model } from 'mongoose';
import { FileService } from '../file/file.service.js';
import { env } from '../common/env.js';
import { CacheEvent, CacheEventDocument } from './schemas/cache-event.schema.js';
import { MediaOperation, MediaOperationDocument } from './schemas/media-operation.schema.js';
import { Comment, CommentDocument } from '../comment/schemas/comment.schema.js';
import { Track, TrackDocument } from '../track/schemas/track.schema.js';
import { deliverCacheEvent } from './cache-event-delivery.js';
import { LostMaintenanceLeaseError, type ClaimedOperation } from './claimed-media-operation.js';
import { MediaCleanup } from './media-cleanup.js';
import { MAX_UPLOAD_ATTEMPTS } from './media-operation-constants.js';
import { runWithCorrelation } from '../observability/correlation.js';
import { emitLog } from '../observability/logging.js';
import { metrics, recordBackgroundJob } from '../observability/metrics.js';

const LEASE_DURATION_MS = 30_000;
const LEASE_HEARTBEAT_MS = 10_000;
const MAX_RETRY_DELAY_MS = 5 * 60_000;
const DEFAULT_BATCH_SIZE = 100;

export interface MaintenanceRunResult {
  claimed: number;
  completed: number;
  retried: number;
  eventsClaimed: number;
  eventsDelivered: number;
  eventsRetried: number;
}

interface ClaimedCacheEvent {
  eventId: string;
  type: 'track.activated' | 'track.deleted' | 'track.updated';
  trackId: string;
  leaseToken: string;
  attempts: number;
  requestId?: string;
}

@Injectable()
export class MaintenanceService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MaintenanceService.name);
  private readonly cleanup: MediaCleanup;
  private readonly workerId = `maintenance:${process.pid}:${randomUUID()}`;
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private inFlight?: Promise<MaintenanceRunResult>;

  constructor(
    @InjectModel(Track.name) trackModel: Model<TrackDocument>,
    @InjectModel(Comment.name) commentModel: Model<CommentDocument>,
    @InjectModel(MediaOperation.name) private readonly operationModel: Model<MediaOperationDocument>,
    @InjectModel(CacheEvent.name) private readonly cacheEventModel: Model<CacheEventDocument>,
    @InjectConnection() connection: Connection,
    fileService: FileService,
    private readonly staging?: StagingService,
    private readonly uploadJobs?: TrackUploadJobsService,
  ) {
    this.cleanup = new MediaCleanup(trackModel, commentModel, operationModel, connection, fileService, this.logger, staging);
  }

  onModuleInit(): void {
    if (!env.cacheEvents.callbackUrl || !env.cacheEvents.secret) {
      this.logger.warn('Cache-event delivery is disabled until CACHE_EVENT_URL and CACHE_EVENT_SECRET are configured');
    }
    this.timer = setInterval(() => {
      void this.runOnce().catch((error: unknown) => {
        this.logger.error(`Maintenance poll failed (${this.safeErrorCode(error)})`);
      });
    }, env.maintenancePollIntervalMs);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.inFlight;
  }

  async runOnce(limit = DEFAULT_BATCH_SIZE): Promise<MaintenanceRunResult> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1_000) {
      throw new Error('Maintenance batch size must be between 1 and 1000');
    }
    if (this.running) {
      return { claimed: 0, completed: 0, retried: 0, eventsClaimed: 0, eventsDelivered: 0, eventsRetried: 0 };
    }
    this.running = true;
    metrics.setGauge('gurach_background_worker_busy', { worker: 'maintenance' }, 1);
    const inFlight = this.drain(limit);
    this.inFlight = inFlight;
    try {
      return await inFlight;
    } finally {
      this.inFlight = undefined;
      this.running = false;
      metrics.setGauge('gurach_background_worker_busy', { worker: 'maintenance' }, 0);
    }
  }

  private async drain(limit: number): Promise<MaintenanceRunResult> {
    const result: MaintenanceRunResult = {
      claimed: 0,
      completed: 0,
      retried: 0,
      eventsClaimed: 0,
      eventsDelivered: 0,
      eventsRetried: 0,
    };
    await this.cleanup.recoverUploads(limit);
    while (result.claimed < limit) {
      const operation = await this.claimNext();
      if (!operation) break;
      result.claimed += 1;
      if (await this.process(operation)) result.completed += 1;
      else result.retried += 1;
    }
    if (env.cacheEvents.callbackUrl && env.cacheEvents.secret) {
      while (result.eventsClaimed < limit) {
        const event = await this.claimNextCacheEvent();
        if (!event) break;
        result.eventsClaimed += 1;
        if (await this.deliverClaimedEvent(event)) result.eventsDelivered += 1;
        else result.eventsRetried += 1;
      }
    }
    await this.updateQueueMetrics();
    return result;
  }

  private async updateQueueMetrics(): Promise<void> {
    try {
      const [mediaPending, cachePending, oldestMedia, oldestCache] = await Promise.all([
        this.operationModel.countDocuments({ state: { $in: ['cleanup', 'queued', 'processing'] } }).exec(),
        this.cacheEventModel.countDocuments({ state: 'pending' }).exec(),
        this.operationModel.findOne({ state: { $in: ['cleanup', 'queued', 'processing'] } })
          .sort({ nextAttemptAt: 1 }).select('nextAttemptAt').lean().exec(),
        this.cacheEventModel.findOne({ state: 'pending' })
          .sort({ nextAttemptAt: 1 }).select('nextAttemptAt').lean().exec(),
      ]);
      const now = Date.now();
      const dueAge = (value: unknown): number => {
        const raw = (value as { nextAttemptAt?: unknown } | null | undefined)?.nextAttemptAt;
        if (!(raw instanceof Date) && typeof raw !== 'string') return 0;
        const timestamp = raw instanceof Date ? raw.getTime() : Date.parse(raw);
        return Number.isFinite(timestamp) ? Math.max(0, (now - timestamp) / 1000) : 0;
      };
      metrics.setGauge('gurach_maintenance_queue_jobs', { queue: 'mediaoperations', state: 'pending' }, mediaPending);
      metrics.setGauge('gurach_maintenance_queue_jobs', { queue: 'cacheevents', state: 'pending' }, cachePending);
      metrics.setGauge('gurach_maintenance_queue_oldest_due_age_seconds', { queue: 'mediaoperations' }, dueAge(oldestMedia));
      metrics.setGauge('gurach_maintenance_queue_oldest_due_age_seconds', { queue: 'cacheevents' }, dueAge(oldestCache));
    } catch (error) {
      emitLog('warn', 'maintenance.metrics_failed', { errorCode: this.safeErrorCode(error) });
    }
  }

  private async claimNext(): Promise<ClaimedOperation | null> {
    const now = new Date();
    const leaseToken = randomUUID();
    const claimed = await this.operationModel.findOneAndUpdate(
      {
        state: { $in: ['cleanup', 'queued', 'processing'] },
        nextAttemptAt: { $lte: now },
        $or: [
          { leaseUntil: { $exists: false } },
          { leaseUntil: { $lte: now } },
        ],
      },
      {
        $set: {
          leaseOwner: this.workerId,
          leaseToken,
          leaseUntil: new Date(now.getTime() + LEASE_DURATION_MS),
        },
        $min: { startedAt: now },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after', sort: { nextAttemptAt: 1, createdAt: 1 } },
    ).lean().exec();
    if (!claimed) return null;
    return {
      state: claimed.state,
      upload: claimed.upload,
      ownerId: claimed.ownerId,
      stageDirectory: claimed.stageDirectory,
      operationId: claimed.operationId,
      kind: claimed.kind,
      trackId: claimed.trackId,
      ...(claimed.audioKey ? { audioKey: claimed.audioKey } : {}),
      ...(claimed.pictureKey ? { pictureKey: claimed.pictureKey } : {}),
      leaseToken,
      attempts: claimed.attempts,
      ...(claimed.requestId ? { requestId: claimed.requestId } : {}),
    };
  }

  private async claimNextCacheEvent(): Promise<ClaimedCacheEvent | null> {
    const now = new Date();
    const leaseToken = randomUUID();
    const event = await this.cacheEventModel.findOneAndUpdate(
      {
        state: 'pending',
        nextAttemptAt: { $lte: now },
        $or: [
          { leaseUntil: { $exists: false } },
          { leaseUntil: { $lte: now } },
        ],
      },
      {
        $set: {
          leaseOwner: this.workerId,
          leaseToken,
          leaseUntil: new Date(now.getTime() + LEASE_DURATION_MS),
        },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after', sort: { nextAttemptAt: 1, createdAt: 1 } },
    ).lean().exec();
    if (!event) return null;
    return {
      eventId: event.eventId,
      type: event.type,
      trackId: String(event.trackId),
      leaseToken,
      attempts: event.attempts,
      ...(event.requestId ? { requestId: event.requestId } : {}),
    };
  }

  private async deliverClaimedEvent(event: ClaimedCacheEvent): Promise<boolean> {
    const url = env.cacheEvents.callbackUrl;
    const secret = env.cacheEvents.secret;
    if (!url || !secret) return false;
    return runWithCorrelation({ requestId: event.requestId, eventId: event.eventId }, async () => {
      const started = Date.now();
      emitLog('info', 'background.cache_event.started', {
        eventType: event.type,
        attempt: event.attempts,
      });
      try {
        await deliverCacheEvent(url, secret, {
          eventId: event.eventId,
          type: event.type,
          trackId: event.trackId,
        }, fetch, event.requestId);
        const delivered = await this.cacheEventModel.updateOne(
          { eventId: event.eventId, state: 'pending', leaseToken: event.leaseToken },
          {
            $set: { state: 'delivered', deliveredAt: new Date() },
            $unset: { leaseOwner: '', leaseToken: '', leaseUntil: '' },
          },
        ).exec();
        const completed = delivered.matchedCount === 1;
        const durationMs = Date.now() - started;
        recordBackgroundJob(metrics, 'cache_event', completed ? 'completed' : 'failed', durationMs, completed ? undefined : 'LeaseLost');
        emitLog(completed ? 'info' : 'warn', 'background.cache_event.completed', {
          durationMs,
          matched: delivered.matchedCount,
        });
        return completed;
      } catch (error) {
        await this.scheduleCacheEventRetry(event, error);
        const code = this.safeErrorCode(error);
        recordBackgroundJob(metrics, 'cache_event', 'failed', Date.now() - started, code);
        emitLog('warn', 'background.cache_event.retry', { errorCode: code, attempt: event.attempts });
        return false;
      }
    });
  }

  private async scheduleCacheEventRetry(
    event: { eventId: string; leaseToken: string; attempts: number },
    error: unknown,
  ): Promise<void> {
    const delay = Math.min(5_000 * (2 ** Math.min(event.attempts - 1, 6)), MAX_RETRY_DELAY_MS);
    try {
      await this.cacheEventModel.updateOne(
        { eventId: event.eventId, state: 'pending', leaseToken: event.leaseToken },
        {
          $set: {
            nextAttemptAt: new Date(Date.now() + delay),
            lastErrorCode: this.safeErrorCode(error),
          },
          $unset: { leaseOwner: '', leaseToken: '', leaseUntil: '' },
        },
      ).exec();
    } catch (retryError) {
      this.logger.error(`Could not schedule cache-event retry ${event.eventId} (${this.safeErrorCode(retryError)})`);
    }
  }

  private async process(operation: ClaimedOperation): Promise<boolean> {
    return runWithCorrelation({ requestId: operation.requestId, operationId: operation.operationId }, async () => {
      const started = Date.now();
      let leaseLost = false;
      const heartbeat = setInterval(() => {
        void this.renewLease(operation).catch(() => { leaseLost = true; });
      }, LEASE_HEARTBEAT_MS);
      emitLog('info', 'background.job.started', {
        kind: operation.kind,
        state: operation.state,
        attempt: operation.attempts,
      });
      const complete = (outcome: 'completed' | 'failed' | 'lost_lease', errorCode?: string) => {
        const durationMs = Date.now() - started;
        recordBackgroundJob(metrics, operation.kind, outcome, durationMs, errorCode);
        emitLog(
          outcome === 'completed' ? 'info' : 'warn',
          outcome === 'completed' ? 'background.job.completed'
            : outcome === 'lost_lease' ? 'background.job.lease_lost' : 'background.job.retry',
          {
            kind: operation.kind,
            state: operation.state,
            attempt: operation.attempts,
            durationMs,
            ...(errorCode ? { errorCode } : {}),
          },
        );
      };
      try {
        await this.renewLease(operation);
        if (operation.upload && operation.state !== 'cleanup') {
          if (!this.uploadJobs || !this.staging) throw new Error('Upload worker dependencies unavailable');
          const startedOperation = await this.operationModel.findOneAndUpdate(
            { operationId: operation.operationId, leaseToken: operation.leaseToken, state: { $in: ['queued', 'processing'] } },
            { $set: { state: 'processing' } }, { returnDocument: 'after' }).lean().exec();
          if (!startedOperation) throw new LostMaintenanceLeaseError();
          operation.state = 'processing';
          if (operation.attempts > MAX_UPLOAD_ATTEMPTS) throw new BadRequestException('Upload retry limit reached');
          await this.uploadJobs.processUpload(startedOperation, this.staging);
          complete('completed');
          return true;
        }
        await this.cleanup.removeArtifacts(operation, () => this.renewLease(operation));
        clearInterval(heartbeat);
        if (leaseLost) throw new LostMaintenanceLeaseError();
        await this.renewLease(operation);
        await this.cleanup.finalize(operation);
        complete('completed');
        return true;
      } catch (error) {
        if (!(error instanceof LostMaintenanceLeaseError)) {
          await this.scheduleRetry(operation, error);
          complete('failed', this.safeErrorCode(error));
        } else {
          complete('lost_lease', 'LostMaintenanceLeaseError');
        }
        return false;
      } finally {
        clearInterval(heartbeat);
      }
    });
  }

  private async renewLease(operation: ClaimedOperation): Promise<void> {
    const updated = await this.operationModel.updateOne(
      {
        operationId: operation.operationId,
        state: operation.upload && operation.state !== 'cleanup' ? { $in: ['queued', 'processing'] } : 'cleanup',
        leaseToken: operation.leaseToken,
      },
      { $set: { leaseUntil: new Date(Date.now() + LEASE_DURATION_MS) } },
    ).exec();
    if (updated.matchedCount !== 1) throw new LostMaintenanceLeaseError();
  }

  private async scheduleRetry(operation: ClaimedOperation, error: unknown): Promise<void> {
    const delay = Math.min(5_000 * (2 ** Math.min(operation.attempts - 1, 6)), MAX_RETRY_DELAY_MS);
    try {
      await this.operationModel.updateOne(
        {
          operationId: operation.operationId,
          state: operation.upload && operation.state !== 'cleanup' ? { $in: ['queued', 'processing'] } : 'cleanup',
          leaseToken: operation.leaseToken,
        },
        {
          $set: {
            ...(operation.upload && operation.state !== 'cleanup'
              ? operation.attempts >= MAX_UPLOAD_ATTEMPTS || error instanceof BadRequestException || (error as { getStatus?: () => number }).getStatus?.() === 409
                ? { state: 'cleanup', result: 'failed' }
                : { state: 'queued' } : {}),
            nextAttemptAt: new Date(Date.now() + delay),
            lastErrorCode: error instanceof DuplicateTrackError ? 'TRACK_DUPLICATE' : this.safeErrorCode(error),
            ...(error instanceof DuplicateTrackError ? { existingTrackId: error.existingTrackId, duplicateReason: error.duplicateReason } : {}),
          },
          $unset: { leaseOwner: '', leaseToken: '', leaseUntil: '' },
        },
      ).exec();
    } catch (retryError) {
      this.logger.error(`Could not schedule maintenance retry ${operation.operationId} (${this.safeErrorCode(retryError)})`);
    }
  }

  private safeErrorCode(error: unknown): string {
    const value = error as { code?: unknown; name?: unknown };
    const code = typeof value?.code === 'string'
      ? value.code
      : typeof value?.name === 'string' ? value.name : 'unknown';
    return /^[A-Za-z0-9_-]{1,64}$/.test(code) ? code : 'maintenance_failed';
  }
}
