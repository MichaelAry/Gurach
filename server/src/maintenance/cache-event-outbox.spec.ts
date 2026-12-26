import { describe, expect, it } from 'vitest';
import {
  cacheEventDueTargets,
  cacheEventRetryDelayMs,
  nextCacheEventAttemptAt,
  reconcileCacheEventDeliveries,
} from './cache-event-outbox.js';

const a = 'http://127.0.0.1:3101/api/internal/cache-events';
const b = 'http://127.0.0.1:3102/api/internal/cache-events';

describe('multi-replica cache-event outbox', () => {
  it('tracks each replica independently and keeps already delivered targets acknowledged', () => {
    const now = new Date('2026-12-26T10:00:00Z');
    const deliveries = reconcileCacheEventDeliveries([
      { url: a, state: 'delivered', attempts: 1, nextAttemptAt: new Date(0), deliveredAt: new Date('2026-12-26T09:59:59Z') },
    ], [a, b], now);
    expect(deliveries).toEqual([
      expect.objectContaining({ url: a, state: 'delivered', attempts: 1 }),
      { url: b, state: 'pending', attempts: 0, nextAttemptAt: now },
    ]);
    expect(cacheEventDueTargets(deliveries, now.getTime()).map((delivery) => delivery.url)).toEqual([b]);
    expect(nextCacheEventAttemptAt(deliveries, now)).toEqual(now);
  });

  it('drops retired targets so they cannot stall the outbox and adds newly configured replicas once', () => {
    const now = new Date('2026-12-26T10:00:00Z');
    const deliveries = reconcileCacheEventDeliveries([
      { url: a, state: 'delivered', attempts: 1, nextAttemptAt: new Date(0) },
      { url: 'http://127.0.0.1:3999/old', state: 'pending', attempts: 4, nextAttemptAt: new Date(0) },
    ], [a], now);
    expect(deliveries).toEqual([expect.objectContaining({ url: a, state: 'delivered' })]);
    expect(nextCacheEventAttemptAt(deliveries, now)).toBeNull();
  });

  it('uses bounded exponential retry delays per replica and schedules the earliest pending target', () => {
    expect([1, 2, 3, 7, 20].map(cacheEventRetryDelayMs)).toEqual([5000, 10000, 20000, 300000, 300000]);
    const now = new Date('2026-12-26T10:00:00Z');
    const futureA = new Date(now.getTime() + 10_000);
    const futureB = new Date(now.getTime() + 30_000);
    const deliveries = [
      { url: a, state: 'pending' as const, attempts: 2, nextAttemptAt: futureB },
      { url: b, state: 'pending' as const, attempts: 1, nextAttemptAt: futureA },
    ];
    expect(nextCacheEventAttemptAt(deliveries, now)).toEqual(futureA);
    expect(cacheEventDueTargets(deliveries, now.getTime())).toEqual([]);
  });
});
