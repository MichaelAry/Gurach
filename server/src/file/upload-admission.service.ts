import { InjectConnection } from '@nestjs/mongoose';
import { Logger, Injectable, type OnModuleInit } from '@nestjs/common';
import type { Connection } from 'mongoose';
import { reserveAccountQuota, releaseAccountQuota } from './account-quota.js';
import { randomUUID } from 'node:crypto';
import { FILE_POLICY } from './file-policy.js';
import type { UploadReservation } from './upload-reservation.js';
import {
  UPLOAD_SLOT_HEARTBEAT_MS,
  acquireUploadSlot,
  ensureUploadAdmissionIndexes,
  releaseUploadSlot,
  renewUploadSlot,
} from './upload-admission-store.js';

function safeErrorCode(error: unknown): string {
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' || typeof code === 'number') return String(code).slice(0, 64);
    const name = (error as { name?: unknown }).name;
    if (typeof name === 'string' && name) return name.slice(0, 64);
  }
  return 'unknown';
}

@Injectable()
export class UploadAdmissionService implements OnModuleInit {
  private active = 0;
  private readonly logger = new Logger(UploadAdmissionService.name);
  private lastSharedFailureLogAt = 0;
  constructor(@InjectConnection() private readonly connection?: Connection) {}

  async onModuleInit(): Promise<void> {
    if (!this.connection?.db) return;
    try {
      await ensureUploadAdmissionIndexes(this.connection);
    } catch (error) {
      this.logSharedFailure('index', error);
    }
  }

  private logSharedFailure(operation: string, error: unknown): void {
    const now = Date.now();
    if (now - this.lastSharedFailureLogAt < 60_000) return;
    this.lastSharedFailureLogAt = now;
    this.logger.warn(`Shared upload admission ${operation} failed (${safeErrorCode(error)}); using process-local slots`);
  }

  async reserveForAccount(ownerId: string): Promise<UploadReservation | undefined> {
    const reservation = this.reserve();
    if (!reservation) return undefined;
    if (!this.connection) {
      reservation.release();
      throw new Error('Quota database unavailable');
    }
    const connection = this.connection;
    let sharedHeld = false;
    let sharedAvailable = true;
    try {
      try {
        sharedHeld = await acquireUploadSlot(
          connection,
          reservation.operationId,
          ownerId,
          FILE_POLICY.maxConcurrentUploads,
        );
      } catch (error) {
        sharedAvailable = false;
        this.logSharedFailure('acquire', error);
      }
      if (sharedAvailable && !sharedHeld) {
        reservation.release();
        return undefined;
      }
      await reserveAccountQuota(connection, ownerId, reservation.operationId);
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      if (sharedHeld) {
        heartbeat = setInterval(() => {
          void renewUploadSlot(connection, reservation.operationId).catch((error: unknown) => {
            this.logSharedFailure('renew', error);
          });
        }, UPLOAD_SLOT_HEARTBEAT_MS);
        heartbeat.unref?.();
      }
      let released = false;
      let sharedRelease: Promise<void> | undefined;
      const release = () => {
        if (released) return;
        released = true;
        if (heartbeat) clearInterval(heartbeat);
        reservation.release();
        if (sharedHeld) sharedRelease = releaseUploadSlot(connection, reservation.operationId);
      };
      return {
        ...reservation,
        release,
        releaseShared: () => {
          release();
          return sharedRelease ?? Promise.resolve();
        },
        releaseQuota: () => releaseAccountQuota(connection, reservation.operationId),
      };
    } catch (error) {
      if (sharedHeld) await releaseUploadSlot(connection, reservation.operationId);
      reservation.release();
      throw error;
    }
  }

  reserve(): UploadReservation | undefined {
    if (this.active >= FILE_POLICY.maxConcurrentUploads) return undefined;
    this.active += 1;
    let released = false;
    return {
      operationId: randomUUID(),
      release: () => {
        if (released) return;
        released = true;
        this.active -= 1;
      },
    };
  }

  get activeCount(): number {
    return this.active;
  }
}
