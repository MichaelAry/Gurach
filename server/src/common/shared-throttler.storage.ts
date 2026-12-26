import { Logger, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { ThrottlerStorageService, type ThrottlerStorage } from '@nestjs/throttler';
import type { Connection } from 'mongoose';
import { createHash } from 'node:crypto';
import { env } from './env.js';

export const RATE_LIMIT_COLLECTION = '_gurach_rate_limits';

interface RateLimitDocument {
  _id: string;
  hits: number;
  windowEndsAt: Date;
  blockedUntil: Date | null;
  expireAt: Date;
  isBlocked: boolean;
  timeToExpire: number;
  timeToBlockExpire: number;
}

interface ThrottlerStorageRecord {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
}

type UpdatePipeline = Record<string, unknown>[];

function isDuplicateKey(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 11000);
}

function errorCode(error: unknown): string {
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' || typeof code === 'number') return String(code);
    const name = (error as { name?: unknown }).name;
    if (typeof name === 'string' && name) return name;
  }
  return 'unknown';
}

function documentId(key: string, throttlerName: string): string {
  // Guard keys are already hashes; hash again so no tracker/IP/account value
  // can reach storage even if a custom key generator returns raw identifiers.
  return createHash('sha256').update(`${throttlerName}\0${key}`).digest('hex');
}

export function buildIncrementPipeline(ttl: number, limit: number, blockDuration: number): UpdatePipeline {
  const allowBlock = blockDuration > 0;
  const windowEnd = { $add: ['$$NOW', ttl] };
  const blockEnd = { $add: ['$$NOW', blockDuration] };
  const blockedUntilAfter = allowBlock
    ? {
      $cond: [
        '$_blockedNow',
        '$_blockedUntil',
        { $cond: [{ $gt: ['$_hitsAfter', limit] }, blockEnd, null] },
      ],
    }
    : { $cond: ['$_blockedNow', '$_blockedUntil', null] };
  const expireAt = allowBlock
    ? {
      $cond: [
        { $eq: ['$_blockedUntilAfter', null] },
        '$_windowEndsAtAfter',
        { $max: ['$_windowEndsAtAfter', '$_blockedUntilAfter'] },
      ],
    }
    : '$_windowEndsAtAfter';

  return [
    {
      $set: {
        _hits: { $ifNull: ['$hits', 0] },
        _windowEndsAt: { $ifNull: ['$windowEndsAt', '$$NOW'] },
        _blockedUntil: { $ifNull: ['$blockedUntil', null] },
      },
    },
    {
      $set: {
        _blockedNow: { $gt: ['$_blockedUntil', '$$NOW'] },
        // A new document, an expired window or a finished block starts a fresh
        // window. A still active block keeps its stored state.
        _reset: {
          $cond: [
            { $gt: ['$_blockedUntil', '$$NOW'] },
            false,
            {
              $or: [
                { $ne: ['$_blockedUntil', null] },
                { $lte: ['$_windowEndsAt', '$$NOW'] },
              ],
            },
          ],
        },
      },
    },
    {
      $set: {
        _baseHits: { $cond: ['$_reset', 0, '$_hits'] },
        _windowEndsAtAfter: { $cond: ['$_reset', windowEnd, '$_windowEndsAt'] },
      },
    },
    {
      $set: {
        // Blocked requests do not extend the window or consume another hit.
        _hitsAfter: { $cond: ['$_blockedNow', '$_hits', { $add: ['$_baseHits', 1] }] },
      },
    },
    {
      $set: {
        _isBlocked: { $or: ['$_blockedNow', { $gt: ['$_hitsAfter', limit] }] },
      },
    },
    {
      $set: {
        _blockedUntilAfter: blockedUntilAfter,
        _expireAt: expireAt,
      },
    },
    {
      $set: {
        _timeToExpire: {
          $max: [
            0,
            { $ceil: { $divide: [{ $subtract: ['$_windowEndsAtAfter', '$$NOW'] }, 1000] } },
          ],
        },
        _timeToBlockExpire: {
          $cond: [
            '$_isBlocked',
            {
              $max: [
                1,
                {
                  $ceil: {
                    $divide: [
                      {
                        $subtract: [
                          allowBlock ? '$_blockedUntilAfter' : '$_windowEndsAtAfter',
                          '$$NOW',
                        ],
                      },
                      1000,
                    ],
                  },
                },
              ],
            },
            0,
          ],
        },
      },
    },
    {
      $set: {
        hits: '$_hitsAfter',
        windowEndsAt: '$_windowEndsAtAfter',
        blockedUntil: '$_blockedUntilAfter',
        expireAt: '$_expireAt',
        isBlocked: '$_isBlocked',
        timeToExpire: '$_timeToExpire',
        timeToBlockExpire: '$_timeToBlockExpire',
      },
    },
    {
      $unset: [
        '_hits', '_windowEndsAt', '_blockedUntil', '_blockedNow', '_reset',
        '_baseHits', '_windowEndsAtAfter', '_hitsAfter', '_isBlocked',
        '_blockedUntilAfter', '_expireAt', '_timeToExpire', '_timeToBlockExpire',
      ],
    },
  ];
}

/**
 * Shared Nest throttler storage backed by MongoDB with a bounded process-local
 * fallback for transient storage failures. The local fallback preserves
 * availability but only enforces per-instance limits while shared storage is
 * unreachable.
 */
export class SharedThrottlerStorage implements ThrottlerStorage, OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(SharedThrottlerStorage.name);
  private readonly fallback = new ThrottlerStorageService();
  private readonly shared: boolean;
  private indexAttemptedAt = 0;
  private indexReady = false;
  private lastFailureLogAt = 0;

  constructor(private readonly connection: Connection) {
    this.shared = env.throttle.storage !== 'memory';
  }

  async onModuleInit(): Promise<void> {
    if (this.shared) await this.ensureIndexes();
  }

  onApplicationShutdown(): void {
    this.fallback.onApplicationShutdown();
  }

  private collection() {
    const db = this.connection.db;
    if (!db) throw new Error('MongoDB connection is not ready for shared throttling');
    return db.collection<RateLimitDocument>(RATE_LIMIT_COLLECTION);
  }

  private async ensureIndexes(): Promise<void> {
    if (!this.shared || this.indexReady) return;
    if (Date.now() - this.indexAttemptedAt < 60_000) return;
    this.indexAttemptedAt = Date.now();
    try {
      await this.collection().createIndex(
        { expireAt: 1 },
        { name: 'rate_limit_expiry', expireAfterSeconds: 0 },
      );
      this.indexReady = true;
    } catch (error) {
      this.logStorageError('index', error);
    }
  }

  private logStorageError(operation: string, error: unknown): void {
    const now = Date.now();
    if (now - this.lastFailureLogAt < 60_000) return;
    this.lastFailureLogAt = now;
    this.logger.warn(`Shared rate-limit ${operation} failed (${errorCode(error)}); using process-local fallback`);
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    if (!this.shared) return this.fallback.increment(key, ttl, limit, blockDuration, throttlerName);
    if (!this.indexReady) void this.ensureIndexes();
    try {
      return await this.incrementShared(key, ttl, limit, blockDuration, throttlerName);
    } catch (error) {
      this.logStorageError('increment', error);
      return this.fallback.increment(key, ttl, limit, blockDuration, throttlerName);
    }
  }

  private async incrementShared(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const id = documentId(key, throttlerName);
    const pipeline = buildIncrementPipeline(ttl, limit, blockDuration);
    // Upsert races are possible when two replicas see a new bucket at once.
    // The second writer retries against the inserted document.
    for (let attempt = 0; ; attempt += 1) {
      try {
        const document = await this.collection().findOneAndUpdate(
          { _id: id },
          pipeline as Parameters<ReturnType<typeof this.collection>['findOneAndUpdate']>[1],
          { upsert: true, returnDocument: 'after', maxTimeMS: 2_000 },
        );
        if (!document) throw new Error('Shared rate-limit update returned no document');
        return {
          totalHits: document.hits,
          timeToExpire: document.timeToExpire,
          isBlocked: document.isBlocked,
          timeToBlockExpire: document.timeToBlockExpire,
        };
      } catch (error) {
        if (isDuplicateKey(error) && attempt < 2) continue;
        throw error;
      }
    }
  }
}
