import { setTimeout as sleep } from 'node:timers/promises';
import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { assertIsolatedTestDatabase } from '../src/common/test-database.js';
import { MusicBrainzProvider } from '../src/metadata/musicbrainz.provider.js';

const uri = process.env.MONGODB_URI!;
assertIsolatedTestDatabase(new URL(uri).pathname.slice(1));
const connections = [mongoose.createConnection(uri), mongoose.createConnection(uri)];
const [first, second] = connections.map(connection => new MusicBrainzProvider(connection));
const slots = connections[0].collection<{ _id: string; next: Date }>('metadata_provider_slots');
const signal = new AbortController().signal;

beforeAll(async () => {
  await Promise.all(connections.map(connection => connection.asPromise()));
  await slots.deleteOne({ _id: 'musicbrainz' });
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await slots.deleteOne({ _id: 'musicbrainz' });
});
afterAll(async () => { await Promise.all(connections.map(connection => connection.close())); });

// Delay delivery of a successful MongoDB reservation, before the provider can call fetch.
function afterReservation(callback: () => Promise<void>) {
  const reserve = slots.findOneAndUpdate.bind(slots);
  vi.spyOn(slots, 'findOneAndUpdate').mockImplementationOnce(async (...args) => {
    const result = await reserve(...args);
    await callback();
    return result;
  });
}

it.each([0, 1250])('keeps MusicBrainz starts a second apart with %i ms between reservation and dispatch', async delay => {
  const starts: number[] = [];
  vi.stubGlobal('fetch', async () => {
    starts.push(performance.now());
    return Response.json({ recordings: [] });
  });
  // Race for the initial upsert normally. In the delayed case start the
  // second worker once the first has reserved, while it still awaits Mongo.
  const reserved = delay ? new Promise<void>(resolve => afterReservation(async () => {
    resolve();
    await sleep(delay);
  })) : Promise.resolve();
  await Promise.all([
    first.get('recording', { query: 'first' }, signal),
    reserved.then(() => second.get('recording', { query: 'second' }, signal)),
  ]);
  expect(starts).toHaveLength(2);
  expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(1000);
}, 8000);

it('releases a cancelled reservation without dispatching and keeps the delay after a failed fetch', async () => {
  const cancelled = new AbortController();
  afterReservation(async () => { cancelled.abort(); });
  const starts: number[] = [];
  const fetch = vi.fn(async () => {
    starts.push(performance.now());
    if (starts.length === 1) throw new Error('network failure');
    return Response.json({});
  });
  vi.stubGlobal('fetch', fetch);
  await expect(first.get('recording', {}, cancelled.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).not.toHaveBeenCalled();
  await expect(second.get('recording', {}, signal)).rejects.toThrow('network failure');
  await first.get('recording', {}, signal);
  expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(1000);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([429, 503])('honors Retry-After across connections after %i and drops cancelled waiters', async status => {
  let throttledAt = 0;
  let retriedAt = 0;
  const fetch = vi.fn(async () => {
    if (!throttledAt) {
      await sleep(250);
      throttledAt = performance.now();
      return new Response(null, { status, headers: { 'Retry-After': '2' } });
    }
    retriedAt = performance.now();
    return Response.json({});
  });
  vi.stubGlobal('fetch', fetch);
  await expect(first.get('recording', {}, signal)).rejects.toThrow('throttled');
  const slot = await slots.findOne({ _id: 'musicbrainz' });
  expect(slot!.next.getTime() - Date.now()).toBeGreaterThan(1500);
  const controller = new AbortController();
  const waiting = second.get('recording', {}, controller.signal);
  await sleep(50);
  controller.abort();
  await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).toHaveBeenCalledOnce();
  await second.get('recording', {}, signal);
  expect(retriedAt - throttledAt).toBeGreaterThanOrEqual(2000);
  expect(fetch).toHaveBeenCalledTimes(2);
});
