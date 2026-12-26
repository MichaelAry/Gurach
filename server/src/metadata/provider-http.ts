import { lookup as dnsLookup } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { Agent } from 'undici';

const blockedAddresses = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blockedAddresses.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['100::', 64],
  ['2001::', 32], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
] as const) blockedAddresses.addSubnet(network, prefix, 'ipv6');

/** Reject loopback, private, link-local, CGNAT, multicast and documentation ranges. */
export function isAllowedProviderAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blockedAddresses.check(address, 'ipv4');
  if (family === 6) return !blockedAddresses.check(address, 'ipv6');
  return false;
}

type DnsAddress = { address: string; family: number };
type DnsLookup = (
  hostname: string,
  options: { all: true; verbatim: true; family?: number; hints?: number },
  callback: (error: NodeJS.ErrnoException | null, addresses: DnsAddress[]) => void,
) => void;
type LookupCallback = (error: Error | null, address?: string | DnsAddress[], family?: number) => void;

/**
 * Undici/net lookup hook: resolve every A/AAAA answer through the guarded
 * lookup and refuse mixed or non-public answers before a socket is opened.
 * The returned validated address is the one actually connected to, which
 * closes the DNS rebinding gap between a separate pre-check and fetch().
 */
export function createGuardedLookup(resolver: DnsLookup = dnsLookup as unknown as DnsLookup) {
  return (
    hostname: string,
    options: { all?: boolean; family?: number; hints?: number } | undefined,
    callback: LookupCallback,
  ): void => {
    resolver(hostname, { ...options, all: true, verbatim: true }, (error, addresses) => {
      if (error) { callback(error); return; }
      if (!Array.isArray(addresses) || addresses.length === 0
        || addresses.some(({ address }) => !isAllowedProviderAddress(address))) {
        callback(new Error('Provider address is not allowed'));
        return;
      }
      if (options?.all) callback(null, addresses);
      else callback(null, addresses[0]!.address, addresses[0]!.family);
    });
  };
}

const guardedLookup = createGuardedLookup();
const providerAgent = new Agent({ connect: { lookup: guardedLookup as unknown as never } });

export type ProviderSource = 'musicbrainz' | 'lastfm' | 'discogs' | 'theaudiodb' | 'artwork';

const PROVIDER_HOSTS: Readonly<Record<Exclude<ProviderSource, 'artwork'>, readonly string[]>> = {
  musicbrainz: ['musicbrainz.org'],
  lastfm: ['ws.audioscrobbler.com'],
  discogs: ['api.discogs.com'],
  theaudiodb: ['www.theaudiodb.com'],
};

function isArtworkHost(hostname: string): boolean {
  return hostname === 'coverartarchive.org' || hostname === 'archive.org'
    || /^(?:ia\d+|www)\.archive\.org$/.test(hostname)
    || /^ia\d+\.us\.archive\.org$/.test(hostname);
}

export function validateProviderUrl(source: ProviderSource, url: URL): void {
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || isIP(url.hostname)) {
    throw new Error('Provider URL is not allowed');
  }
  const allowed = source === 'artwork' ? isArtworkHost(url.hostname) : PROVIDER_HOSTS[source]?.includes(url.hostname);
  if (!allowed) throw new Error('Provider host is not allowed');
}

export function isAllowedProviderUrl(source: ProviderSource, url: URL): boolean {
  try { validateProviderUrl(source, url); return true; }
  catch { return false; }
}

export async function providerFetch(source: ProviderSource, url: URL, init: RequestInit = {}): Promise<Response> {
  validateProviderUrl(source, url);
  // Node's fetch (undici) honors the dispatcher option; the pinned lookup
  // validates DNS answers at connect time and is also used after redirects.
  const options = {
    ...init,
    redirect: init.redirect ?? 'error',
    dispatcher: providerAgent,
  } as RequestInit;
  return fetch(url, options);
}

export async function boundedProviderBody(response: Response, limit: number): Promise<Buffer> {
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new Error('Invalid provider body size');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error('Provider body exceeds size limit');
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

export async function providerJson<T>(response: Response): Promise<T> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Provider unavailable');
  }
  return JSON.parse((await boundedProviderBody(response, 2 * 1024 * 1024)).toString('utf8')) as T;
}

export function retryAfter(value: string | null): number {
  if (!value) return 1000;
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(delay) ? Math.max(1000, delay) : 1000;
}
