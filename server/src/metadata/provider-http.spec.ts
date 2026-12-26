import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Agent } from 'undici';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createGuardedLookup,
  isAllowedProviderAddress,
  isAllowedProviderUrl,
  providerFetch,
  providerJson,
  validateProviderUrl,
  type ProviderSource,
} from './provider-http.js';

afterEach(() => { vi.unstubAllGlobals(); });

describe('provider request boundaries', () => {
  it('allows only fixed HTTPS hosts per provider', () => {
    const accepted: [ProviderSource, string][] = [
      ['musicbrainz', 'https://musicbrainz.org/ws/2/recording?fmt=json'],
      ['lastfm', 'https://ws.audioscrobbler.com/2.0/?method=track.getInfo'],
      ['discogs', 'https://api.discogs.com/database/search?q=test'],
      ['theaudiodb', 'https://www.theaudiodb.com/api/v1/json/123/searchtrack.php'],
      ['artwork', 'https://coverartarchive.org/release/a/front-500'],
      ['artwork', 'https://ia123.us.archive.org/download/a.png'],
    ];
    for (const [source, value] of accepted) expect(() => validateProviderUrl(source, new URL(value))).not.toThrow();
    const rejected: [ProviderSource, string][] = [
      ['musicbrainz', 'http://musicbrainz.org/ws/2/recording'],
      ['musicbrainz', 'https://musicbrainz.org:444/ws/2/recording'],
      ['musicbrainz', 'https://user:pass@musicbrainz.org/ws/2/recording'],
      ['musicbrainz', 'https://musicbrainz.org/ws/2/recording#fragment'],
      ['musicbrainz', 'https://musicbrainz.org.evil.example/ws/2/recording'],
      ['musicbrainz', 'https://127.0.0.1/ws/2/recording'],
      ['lastfm', 'https://musicbrainz.org/ws/2/recording'],
      ['artwork', 'https://archive.org.evil.example/image.png'],
      ['artwork', 'http://coverartarchive.org/release/a/front-500'],
    ];
    for (const [source, value] of rejected) {
      expect(() => validateProviderUrl(source, new URL(value))).toThrow(/not allowed/);
      expect(isAllowedProviderUrl(source, new URL(value))).toBe(false);
    }
  });

  it('defaults provider fetches to redirects as errors and validates before network I/O', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetcher);
    await providerFetch('musicbrainz', new URL('https://musicbrainz.org/ws/2/recording'), { headers: { accept: 'application/json' } });
    expect(fetcher).toHaveBeenCalledOnce();
    const firstCall = fetcher.mock.calls[0]!;
    expect(firstCall[1]).toMatchObject({ redirect: 'error' });
    expect((firstCall[1] as { dispatcher?: unknown }).dispatcher).toBeInstanceOf(Agent);
    await expect(providerFetch('musicbrainz', new URL('https://evil.example/'), {})).rejects.toThrow(/not allowed/);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('rejects loopback, private, link-local, reserved and mixed DNS answers', async () => {
    for (const address of ['93.184.216.34', '1.1.1.1', '2606:4700:4700::1111']) {
      expect(isAllowedProviderAddress(address)).toBe(true);
    }
    for (const address of [
      '0.0.0.0', '10.1.2.3', '100.64.0.5', '127.0.0.1', '169.254.169.254', '172.16.0.1',
      '192.0.2.10', '192.168.1.1', '198.18.0.1', '203.0.113.5', '224.0.0.1', '255.255.255.255',
      '::', '::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1', '2001:db8::1', 'fc00::1', 'fe80::1', 'ff02::1',
      'not-an-ip',
    ]) {
      expect(isAllowedProviderAddress(address)).toBe(false);
    }
    const publicAddress = { address: '93.184.216.34', family: 4 };
    const lookupFor = (addresses: { address: string; family: number }[], error: Error | null = null) =>
      createGuardedLookup((_hostname, _options, callback) => callback(error, addresses));
    const resolve = (lookup: ReturnType<typeof createGuardedLookup>, options: { all?: boolean } = {}) =>
      new Promise<{ error: Error | null; address?: unknown; family?: number }>((resolve) => {
        lookup('provider.test', options, (error, address, family) => resolve({ error, address, family }));
      });
    expect(await resolve(lookupFor([publicAddress]))).toEqual({ error: null, address: '93.184.216.34', family: 4 });
    expect(await resolve(lookupFor([publicAddress]), { all: true })).toEqual({ error: null, address: [publicAddress], family: undefined });
    for (const addresses of [
      [], [{ address: '10.0.0.7', family: 4 }],
      [publicAddress, { address: '127.0.0.1', family: 4 }],
      [publicAddress, { address: 'fc00::1', family: 6 }],
    ]) {
      expect((await resolve(lookupFor(addresses))).error?.message).toBe('Provider address is not allowed');
    }
    expect((await resolve(lookupFor([], new Error('resolver failed')))).error?.message).toBe('resolver failed');
  });

  it('validates resolved addresses at socket lookup time before any local connection', async () => {
    let requests = 0;
    const server = createServer((_request, response) => { requests += 1; response.end('local'); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const port = (server.address() as AddressInfo).port;
      const dispatcher = new Agent({
        connect: {
          lookup: createGuardedLookup((_hostname, _options, callback) =>
            callback(null, [{ address: '127.0.0.1', family: 4 }])) as unknown as never,
        },
      });
      let failure: { cause?: Error } | undefined;
      try {
        await fetch(`http://provider.test:${port}/`, { dispatcher } as RequestInit);
      } catch (error) { failure = error as { cause?: Error }; }
      expect(failure?.cause?.message).toBe('Provider address is not allowed');
      expect(requests).toBe(0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('bounds JSON responses by declared and streamed size and rejects non-OK responses', async () => {
    await expect(providerJson(new Response('{}', { headers: { 'content-length': String(2 * 1024 * 1024 + 1) } })))
      .rejects.toThrow(/body size/);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024));
        controller.enqueue(new Uint8Array(1024 * 1024));
        controller.enqueue(new Uint8Array(1));
        controller.close();
      },
    });
    await expect(providerJson(new Response(stream))).rejects.toThrow(/exceeds size limit/);
    await expect(providerJson(Response.json({ ok: true }))).resolves.toEqual({ ok: true });
    await expect(providerJson(new Response('private details', { status: 503 }))).rejects.toThrow(/unavailable/);
  });
});
