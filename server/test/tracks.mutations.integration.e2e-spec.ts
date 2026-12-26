import { getModelToken } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { Types, type Model } from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertIsolatedTestDatabase } from '../src/common/test-database.js';
import { CacheEvent } from '../src/maintenance/schemas/cache-event.schema.js';
import { MediaOperation } from '../src/maintenance/schemas/media-operation.schema.js';
import { Track } from '../src/track/schemas/track.schema.js';
import { TrackService } from '../src/track/track.service.js';
import { fixtureActor } from './auth-fixture.js';

const mongoUri = process.env.MONGODB_URI;
if (!mongoUri) throw new Error('MONGODB_URI is required for integration tests');
assertIsolatedTestDatabase(new URL(mongoUri).pathname.slice(1));

describe('Track mutation transactions', () => {
  let module: TestingModule;
  let service: TrackService;
  let tracks: Model<Track>;
  let events: Model<CacheEvent>;
  let operations: Model<MediaOperation>;
  let trackId: Types.ObjectId;

  beforeAll(async () => {
    const { AppModule } = await import('../src/app.module.js');
    module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    service = module.get(TrackService);
    tracks = module.get(getModelToken(Track.name));
    events = module.get(getModelToken(CacheEvent.name));
    operations = module.get(getModelToken(MediaOperation.name));
    await tracks.createIndexes();
  });

  beforeEach(async () => {
    const track = await tracks.create({
      name: `mutation-fixture-${randomUUID()}`,
      audio: `${randomUUID()}.mp3`,
      album: 'Original album',
    });
    trackId = track._id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await events.deleteMany({ trackId }).exec();
    await operations.deleteMany({ trackId }).exec();
    await tracks.deleteOne({ _id: trackId }).exec();
  });

  afterAll(async () => {
    await module?.close();
  });

  it('rolls back a failed edit with its cache event and accepts the retried edit', async () => {
    const writeEvent = vi.spyOn(events, 'create').mockRejectedValueOnce(new Error('cache event write failed'));
    const id = String(trackId);
    await expect(service.update(id, { album: 'Edited album' }, fixtureActor)).rejects.toThrow('cache event write failed');
    writeEvent.mockRestore();

    expect(await tracks.findById(trackId).lean().exec()).toMatchObject({ album: 'Original album' });
    expect(await events.countDocuments({ trackId }).exec()).toBe(0);

    await expect(service.update(id, { album: 'Edited album' }, fixtureActor)).resolves.toMatchObject({ album: 'Edited album' });
    expect(await events.countDocuments({ trackId, type: 'track.updated' }).exec()).toBe(1);
  });

  it('retries an overlapping edit against fresh provenance and emits one event per commit', async () => {
    let signalSnapshotRead!: () => void;
    const snapshotRead = new Promise<void>((resolve) => {
      signalSnapshotRead = resolve;
    });
    let resumeEdit!: () => void;
    const resumed = new Promise<void>((resolve) => {
      resumeEdit = resolve;
    });
    const listIndexes = tracks.collection.listIndexes.bind(tracks.collection);
    const indexReads = vi.spyOn(tracks.collection, 'listIndexes').mockImplementationOnce((...args) => {
      const cursor = listIndexes(...args);
      const toArray = cursor.toArray.bind(cursor);
      vi.spyOn(cursor, 'toArray').mockImplementationOnce(async () => {
        signalSnapshotRead();
        await resumed;
        return toArray();
      });
      return cursor;
    });

    const id = String(trackId);
    const albumEdit = service.update(id, { album: 'Concurrent album' }, fixtureActor);
    try {
      await Promise.race([snapshotRead, albumEdit]);
      await service.update(id, { genres: ['ambient'] }, fixtureActor);
    } finally {
      resumeEdit();
      await albumEdit;
    }

    expect(indexReads).toHaveBeenCalledTimes(3);
    expect(await tracks.findById(trackId).lean().exec()).toMatchObject({
      album: 'Concurrent album',
      genres: ['ambient'],
      provenance: { albumSource: 'manual', manualGenres: ['ambient'] },
    });
    expect(await events.countDocuments({ trackId, type: 'track.updated' }).exec()).toBe(2);
  });

  it('accepts concurrent deletions with a single operation and rejects a later edit', async () => {
    const id = String(trackId);
    const [first, second] = await Promise.all([
      service.deleteOne(id, fixtureActor),
      service.deleteOne(id, fixtureActor),
    ]);

    expect(first).toEqual(second);
    expect(await tracks.findById(trackId).lean().exec()).toMatchObject({ lifecycle: 'deleting' });
    expect(await operations.countDocuments({ trackId, kind: 'delete' }).exec()).toBe(1);
    expect(await events.countDocuments({ trackId, type: 'track.deleted' }).exec()).toBe(1);
    await expect(service.update(id, { album: 'Late edit' }, fixtureActor)).rejects.toThrow('was not found');
  });
});
