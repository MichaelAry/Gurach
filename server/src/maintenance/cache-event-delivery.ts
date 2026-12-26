export interface CacheEventMessage {
  eventId: string;
  type: 'track.activated' | 'track.deleted' | 'track.updated';
  trackId: string;
}

export type CacheEventFetch = typeof fetch;

function cacheCallbackError(code: string): Error & { code: string } {
  return Object.assign(new Error('Cache event receiver rejected delivery'), { code });
}

/**
 * Sends one durable invalidation event to one Next replica. The caller passes
 * the bounded rotation ring [current, previous]; a 401/403 retries the same
 * request with the next secret so rolling Next replicas can overlap safely.
 * Network/timeout failures never try another secret: the receiver may already
 * have invalidated its cache and the durable outbox retries later.
 */
export async function deliverCacheEvent(
  url: string,
  secretOrSecrets: string | readonly string[],
  event: CacheEventMessage,
  fetcher: CacheEventFetch = fetch,
  requestId?: string,
): Promise<void> {
  const secrets = (typeof secretOrSecrets === 'string' ? [secretOrSecrets] : [...secretOrSecrets])
    .filter((value) => value.length > 0);
  if (!secrets.length) throw cacheCallbackError('CACHE_CALLBACK_NO_SECRET');
  let rejectedStatus: number | undefined;
  for (const secret of secrets) {
    const response = await fetcher(url, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'x-gurach-cache-secret': secret,
        ...(requestId ? { 'x-request-id': requestId } : {}),
      },
      body: JSON.stringify(event),
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status === 401 || response.status === 403) {
      rejectedStatus = response.status;
      await response.body?.cancel().catch(() => undefined);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw cacheCallbackError(`CACHE_CALLBACK_${response.status}`);
    }
    await response.body?.cancel().catch(() => undefined);
    return;
  }
  throw cacheCallbackError(`CACHE_CALLBACK_${rejectedStatus ?? 401}`);
}
