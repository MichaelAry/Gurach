export type CacheEventTargetState = 'pending' | 'delivered';

export interface CacheEventDeliveryState {
  url: string;
  state: CacheEventTargetState;
  attempts: number;
  nextAttemptAt: Date;
  deliveredAt?: Date;
  lastErrorCode?: string;
}

/** Completed outbox rows are retained briefly for duplicate delivery/audit, then purged. */
export const CACHE_EVENT_RETENTION_MS = 7 * 24 * 60 * 60_000;
export const MAX_CACHE_EVENT_RETRY_DELAY_MS = 5 * 60_000;

export function cacheEventRetryDelayMs(attempts: number): number {
  const exponent = Math.max(0, Math.min(attempts - 1, 6));
  return Math.min(5_000 * (2 ** exponent), MAX_CACHE_EVENT_RETRY_DELAY_MS);
}

/**
 * Reconciles a stored event with the current configured Next replicas.
 * Removed targets are dropped (so a retired replica cannot stall the outbox);
 * newly configured targets receive still-pending historical events once.
 */
export function reconcileCacheEventDeliveries(
  stored: readonly CacheEventDeliveryState[] | undefined,
  targets: readonly string[],
  now: Date,
): CacheEventDeliveryState[] {
  const targetSet = new Set(targets);
  const existing = new Map((stored ?? []).map((delivery) => [delivery.url, delivery]));
  return targets.map((url) => {
    const delivery = existing.get(url);
    if (!delivery) return { url, state: 'pending' as const, attempts: 0, nextAttemptAt: now };
    if (!delivery.nextAttemptAt || !(delivery.nextAttemptAt instanceof Date)) {
      return { ...delivery, nextAttemptAt: now };
    }
    return {
      url,
      state: delivery.state,
      attempts: Math.max(0, Math.trunc(delivery.attempts)),
      nextAttemptAt: delivery.nextAttemptAt,
      ...(delivery.deliveredAt ? { deliveredAt: delivery.deliveredAt } : {}),
      ...(delivery.lastErrorCode ? { lastErrorCode: delivery.lastErrorCode } : {}),
    };
  }).filter((delivery) => targetSet.has(delivery.url));
}

export function cacheEventDueTargets(
  deliveries: readonly CacheEventDeliveryState[],
  nowMs: number,
): CacheEventDeliveryState[] {
  return deliveries.filter((delivery) =>
    delivery.state === 'pending' && delivery.nextAttemptAt.getTime() <= nowMs,
  );
}

export function nextCacheEventAttemptAt(
  deliveries: readonly CacheEventDeliveryState[],
  now: Date,
): Date | null {
  const pending = deliveries.filter((delivery) => delivery.state === 'pending');
  if (!pending.length) return null;
  const earliest = Math.min(...pending.map((delivery) => delivery.nextAttemptAt.getTime()));
  return new Date(Math.max(now.getTime(), earliest));
}
