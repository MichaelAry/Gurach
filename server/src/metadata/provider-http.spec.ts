import { afterEach, describe, expect, it, vi } from 'vitest';
import {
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
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error' });
    await expect(providerFetch('musicbrainz', new URL('https://evil.example/'), {})).rejects.toThrow(/not allowed/);
    expect(fetcher).toHaveBeenCalledOnce();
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
