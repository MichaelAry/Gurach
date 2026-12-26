import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MongoClient, ObjectId, type Db } from 'mongodb';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { assertIsolatedTestDatabase } from '../src/common/test-database.js';
import { inventory, quarantine } from '../src/scripts/media-reconcile.js';

const mongoUri = process.env.MONGODB_URI;
if (!mongoUri) throw new Error('MONGODB_URI is required for integration tests');
const databaseName = new URL(mongoUri).pathname.slice(1);
assertIsolatedTestDatabase(databaseName);

describe('media reconciliation audit (isolated Mongo integration)', () => {
  let client: MongoClient;
  let db: Db;
  let root: string;
  let staticRoot: string;
  let stagingRoot: string;
  let reportRoot: string;
  const insertedTrackIds: ObjectId[] = [];
  const insertedOperations: string[] = [];

  beforeAll(async () => {
    client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 10_000 });
    await client.connect();
    db = client.db(databaseName);
    root = path.join(os.tmpdir(), `gurach-reconcile-${randomUUID()}`);
    staticRoot = path.join(root, 'static');
    stagingRoot = path.join(root, 'staging');
    reportRoot = path.join(root, '.local');
    await Promise.all([
      mkdir(path.join(staticRoot, 'audio'), { recursive: true }),
      mkdir(path.join(staticRoot, 'picture'), { recursive: true }),
      mkdir(stagingRoot, { recursive: true }),
      mkdir(reportRoot, { recursive: true, mode: 0o700 }),
    ]);
  }, 30_000);

  afterEach(async () => {
    if (insertedTrackIds.length) {
      await db.collection('tracks').deleteMany({ _id: { $in: insertedTrackIds.splice(0) } });
    }
    if (insertedOperations.length) {
      await db.collection('mediaoperations').deleteMany({ operationId: { $in: insertedOperations.splice(0) } });
    }
  });

  afterAll(async () => {
    await client?.close();
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('reports missing originals, shared keys, unpublished allocations, staging and old orphan files', async () => {
    const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const missingAudio = `${randomUUID()}.mp3`;
    const missingPicture = `${randomUUID()}.png`;
    const sharedAudio = `${randomUUID()}.mp3`;
    const sharedPicture = `${randomUUID()}.png`;
    const orphanAudio = `${randomUUID()}.mp3`;
    const deletedAudio = `${randomUUID()}.mp3`;
    const allocatedAudio = `${randomUUID()}.mp3`;
    const operationId = randomUUID();
    const trackMissing = new ObjectId();
    const trackSharedA = new ObjectId();
    const trackSharedB = new ObjectId();
    const trackDeleted = new ObjectId();
    insertedTrackIds.push(trackMissing, trackSharedA, trackSharedB, trackDeleted);
    insertedOperations.push(operationId);

    const sharedAudioPath = path.join(staticRoot, 'audio', sharedAudio);
    const sharedPicturePath = path.join(staticRoot, 'picture', sharedPicture);
    const orphanAudioPath = path.join(staticRoot, 'audio', orphanAudio);
    const deletedAudioPath = path.join(staticRoot, 'audio', deletedAudio);
    const pendingPath = path.join(staticRoot, 'audio', `.pending-${randomUUID()}.upload`);
    await Promise.all([
      writeFile(sharedAudioPath, 'shared audio'),
      writeFile(sharedPicturePath, 'shared picture'),
      writeFile(orphanAudioPath, 'orphan audio'),
      writeFile(deletedAudioPath, 'deleted audio'),
      writeFile(pendingPath, 'temporary'),
    ]);
    await Promise.all([
      utimes(orphanAudioPath, oldTime, oldTime),
      utimes(deletedAudioPath, oldTime, oldTime),
    ]);
    const operationPath = path.join(stagingRoot, operationId);
    await mkdir(operationPath, { mode: 0o700 });
    await writeFile(path.join(operationPath, 'operation.json'), JSON.stringify({
      operationId, state: 'receiving', createdAt: oldTime.toISOString(),
    }));

    await db.collection('tracks').insertMany([
      { _id: trackMissing, lifecycle: 'active', name: 'missing', audio: missingAudio, picture: missingPicture },
      { _id: trackSharedA, lifecycle: 'active', name: 'shared one', audio: sharedAudio, picture: sharedPicture },
      { _id: trackSharedB, lifecycle: 'active', name: 'shared two', audio: sharedAudio, picture: sharedPicture },
      { _id: trackDeleted, lifecycle: 'deleted', name: 'deleted', audio: deletedAudio, picture: `${randomUUID()}.png` },
    ]);
    await db.collection('mediaoperations').insertOne({
      operationId, kind: 'upload', trackId: new ObjectId(), state: 'queued', attempts: 0,
      audioKey: allocatedAudio, pictureKey: `${randomUUID()}.png`, stageDirectory: operationId,
      nextAttemptAt: new Date(0), createdAt: oldTime, updatedAt: oldTime,
    });

    const result = await inventory(db, staticRoot, stagingRoot);
    expect(result.activeMissingMedia).toEqual(expect.arrayContaining([
      { trackId: String(trackMissing), kind: 'audio', key: missingAudio },
      { trackId: String(trackMissing), kind: 'picture', key: missingPicture },
    ]));
    expect(result.sharedKeys).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: sharedAudio, active: 2 }),
      expect.objectContaining({ key: sharedPicture, active: 2 }),
    ]));
    expect(result.allocatedButUnpublished).toEqual(expect.arrayContaining([
      { operationId, kind: 'audio', key: allocatedAudio, state: 'queued' },
    ]));
    expect(result.temporaryPublishFiles).toEqual([
      expect.objectContaining({ kind: 'audio', name: path.basename(pendingPath) }),
    ]);
    expect(result.staging).toEqual(expect.arrayContaining([
      expect.objectContaining({ operationId, manifest: 'receiving' }),
    ]));
    expect(result.orphanCandidates).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'audio', name: orphanAudio, reason: 'unreferenced-over-24h' }),
      expect.objectContaining({ kind: 'audio', name: deletedAudio, reason: 'deleted-track-reference-only' }),
    ]));
    const candidate = result.orphanCandidates.find((item) => item.name === orphanAudio);
    expect(candidate).toBeDefined();
    const outcomes = await quarantine(db, staticRoot, reportRoot, [candidate!], 'f'.repeat(64));
    expect(outcomes).toEqual([expect.objectContaining({
      kind: 'audio', name: orphanAudio, result: 'quarantined',
      sha256: createHash('sha256').update('orphan audio').digest('hex'),
    })]);
    await expect(stat(orphanAudioPath)).rejects.toMatchObject({ code: 'ENOENT' });
    const runDirectories = await readdir(path.join(reportRoot, 'media-quarantine'));
    expect(runDirectories).toHaveLength(1);
    const runDirectory = path.join(reportRoot, 'media-quarantine', runDirectories[0]!);
    const manifest = JSON.parse(await readFile(path.join(runDirectory, 'restore-manifest.json'), 'utf8')) as { files?: unknown };
    expect(manifest.files).toEqual(outcomes);
    const quarantined = path.join(runDirectory, (outcomes[0] as { quarantinedAs: string }).quarantinedAs);
    expect(await readFile(quarantined, 'utf8')).toBe('orphan audio');
    await expect(stat(sharedAudioPath)).resolves.toBeDefined();
    await expect(stat(deletedAudioPath)).resolves.toBeDefined();
  }, 30_000);
});
