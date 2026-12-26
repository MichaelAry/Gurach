import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { providerFetch, providerJson, retryAfter, validateProviderUrl, type ProviderSource } from './provider-http.js';
import { musicBrainzUserAgent } from '../common/env-validation.js';

const queueTimeout = 4000;
const requestTimeout = 4000;
// MongoDB dates have millisecond precision, and the shared slot is released
// after the response arrives. A small reserve keeps a Retry-After lower bound
// strict relative to the response the client observes, despite clock rounding
// and polling jitter between processes.
const retryAfterMarginMs = 100;

@Injectable()
export class MusicBrainzProvider {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  // A single document and MongoDB's clock coordinate workers sharing the same egress.
  private get slots() {
    return this.connection.collection<{ _id: string; next: Date; token: string }>('metadata_provider_slots');
  }

  private async acquire(id: string, interval: number, signal: AbortSignal): Promise<string> {
    const token = randomUUID();
    const available = { $lte: [{ $ifNull: ['$next', new Date(0)] }, '$$NOW'] };
    // Keep ownership through the latest possible dispatch and response headers.
    // If the process dies, the reservation expires with a full interval to spare.
    const lease = queueTimeout + requestTimeout + interval;
    while (true) {
      signal.throwIfAborted();
      const slot = await this.slots.findOneAndUpdate({ _id: id }, [{ $set: {
        token: { $cond: [available, token, '$token'] },
        next: { $cond: [available, { $add: ['$$NOW', lease] }, '$next'] },
      } }], { upsert: true, returnDocument: 'after', timeoutMS: 1000 }).catch((error: { code?: number }) => {
        if (error.code !== 11000) throw error;
        return null;
      });
      if (slot?.token === token) return token;
      // MongoDB decides eligibility, while its returned timestamp helps pace polling.
      const delay = slot ? slot.next.getTime() - Date.now() : 150;
      await sleep(Math.max(150, Math.min(delay, 1000)), undefined, { signal });
    }
  }

  private async release(source: string, token: string, delay: number): Promise<void> {
    // A late owner cannot overwrite a newer reservation.
    await this.slots.updateOne({ _id: source, token }, [{ $set: {
      next: { $add: ['$$NOW', delay] },
    } }], { timeoutMS: 1000 });
  }

  async get<T>(path: string, query: Record<string, string>, parent: AbortSignal): Promise<T> {
    const userAgent = musicBrainzUserAgent(process.env.MUSICBRAINZ_USER_AGENT);
    const url = new URL(`https://musicbrainz.org/ws/2/${path}`);
    url.search = new URLSearchParams({ ...query, fmt: 'json' }).toString();
    return this.request('musicbrainz', url, 1050, { 'User-Agent': userAgent }, parent);
  }

  async request<T>(source: ProviderSource, url: URL, interval: number, headers: Record<string, string>, parent: AbortSignal): Promise<T> {
    validateProviderUrl(source, url);
    const deadline = performance.now() + queueTimeout;
    const queueSignal = AbortSignal.any([parent, AbortSignal.timeout(queueTimeout)]);
    const token = await this.acquire(source, interval, queueSignal);
    let response: Response;
    let started: number | undefined;
    try {
      // A stalled event loop can resume before the timeout callback runs.
      queueSignal.throwIfAborted();
      if (performance.now() >= deadline) throw new DOMException('Provider queue timed out', 'TimeoutError');

      const pending = providerFetch(source, url, {
        signal: AbortSignal.any([parent, AbortSignal.timeout(requestTimeout)]),
        redirect: 'error', headers: { ...headers, Accept: 'application/json' },
      });
      started = performance.now();
      response = await pending;
    } catch (error) {
      // Cancellation before dispatch releases immediately. A failed fetch still
      // consumes its interval. If Mongo is unavailable the lease will expire.
      await this.release(source, token, started === undefined ? 0 : interval).catch(() => {});
      throw error;
    }

    const limited = response.status === 429 || response.status === 503;
    const limit = Number(response.headers.get('x-discogs-ratelimit'));
    const headerInterval = source === 'discogs' && limit > 0 ? Math.ceil(60_000 / limit) : 0;
    // Only time since dispatch counts. Retry-After starts at the response.
    const delay = Math.max(interval - Math.floor(performance.now() - started),
      limited ? retryAfter(response.headers.get('retry-after')) + retryAfterMarginMs : 0,
      headerInterval > interval ? headerInterval : 0);
    try {
      await this.release(source, token, delay);
    } catch (error) {
      await response.body?.cancel().catch(() => {});
      throw error;
    }
    if (limited) {
      await response.body?.cancel();
      throw new Error(source + ' throttled the lookup');
    }
    return providerJson<T>(response);
  }
}
