import { describe, expect, it, vi } from 'vitest';
import { deliverCacheEvent, type CacheEventFetch } from './cache-event-delivery.js';

const event = {
  eventId: 'track.deleted:507f1f77bcf86cd799439011',
  type: 'track.deleted' as const,
  trackId: '507f1f77bcf86cd799439011',
};
const current = 'b'.repeat(40);
const previous = 'a'.repeat(40);

describe('cache event delivery transport', () => {
  it('posts only the fixed event payload with the shared secret in a header', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 202 }));
    await deliverCacheEvent(
      'http://localhost:3000/api/internal/cache-events',
      'a-private-secret-that-is-never-logged',
      event,
      fetcher as CacheEventFetch,
    );

    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('http://localhost:3000/api/internal/cache-events');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('x-gurach-cache-secret')).toBe('a-private-secret-that-is-never-logged');
    expect(new Headers(init?.headers).has('x-request-id')).toBe(false);
    expect(init?.cache).toBe('no-store');
    expect(typeof init?.body).toBe('string');
    expect(JSON.parse(init?.body as string)).toEqual(event);
  });

  it('forwards a caller request ID for Next correlation without changing the payload', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 202 }));
    await deliverCacheEvent(
      'http://localhost:3000/api/internal/cache-events',
      'a-private-secret-that-is-never-logged',
      { eventId: 'track.deleted:507f1f77bcf86cd799439011', type: 'track.deleted', trackId: '507f1f77bcf86cd799439011' },
      fetcher as CacheEventFetch,
      'web-request-123',
    );
    const [, init] = fetcher.mock.calls[0]!;
    expect(new Headers(init?.headers).get('x-request-id')).toBe('web-request-123');
    expect(JSON.parse(init?.body as string)).toEqual({
      eventId: 'track.deleted:507f1f77bcf86cd799439011',
      type: 'track.deleted',
      trackId: '507f1f77bcf86cd799439011',
    });
  });

  it('surfaces an HTTP status as a safe retry code without reading the response body', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('private details', { status: 503 }));
    await expect(deliverCacheEvent(
      'http://localhost:3000/api/internal/cache-events',
      'a-private-secret-that-is-never-logged',
      event,
      fetcher as CacheEventFetch,
    )).rejects.toMatchObject({ code: 'CACHE_CALLBACK_503' });
  });

  it('falls back to the previous secret only when the receiver rejects the current version', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }));
    await deliverCacheEvent('http://replica-a.invalid/api/internal/cache-events', [current, previous], event, fetcher as CacheEventFetch);
    expect(fetcher.mock.calls.map(([, init]) => new Headers(init?.headers).get('x-gurach-cache-secret'))).toEqual([current, previous]);
  });

  it('does not retry another secret after an outage or a lost response, and reports rejection after both fail', async () => {
    const outage = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 }));
    await expect(deliverCacheEvent('http://replica.invalid', [current, previous], event, outage as CacheEventFetch))
      .rejects.toMatchObject({ code: 'CACHE_CALLBACK_503' });
    expect(outage).toHaveBeenCalledTimes(1);

    const lost = vi.fn<typeof fetch>().mockRejectedValue(Object.assign(new Error('socket closed'), { code: 'ECONNRESET' }));
    await expect(deliverCacheEvent('http://replica.invalid', [current, previous], event, lost as CacheEventFetch))
      .rejects.toMatchObject({ code: 'ECONNRESET' });
    expect(lost).toHaveBeenCalledTimes(1);

    const rejected = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 403 }));
    await expect(deliverCacheEvent('http://replica.invalid', [current, previous], event, rejected as CacheEventFetch))
      .rejects.toMatchObject({ code: 'CACHE_CALLBACK_403' });
    expect(rejected).toHaveBeenCalledTimes(2);
  });
});
