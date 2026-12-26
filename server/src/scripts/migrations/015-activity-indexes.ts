import { isDeepStrictEqual } from 'node:util';
import type { IndexDescription } from 'mongodb';
import type { MigrationDefinition } from '../lib/migration-runner.js';

const expected: (IndexDescription & { collection: string })[] = [
  {
    collection: 'comments',
    key: { authorId: 1, createdAt: -1, _id: -1 },
    name: 'comment_author_timeline',
  },
  {
    collection: 'tracks',
    key: { ownerId: 1, lifecycle: 1, publishedAt: -1, _id: -1 },
    name: 'track_owner_timeline',
  },
];

/** Activity timeline indexes from PROD-20 are DDL and belong here, not in service startup. */
export const activityIndexesMigration: MigrationDefinition = {
  id: '015-activity-indexes',
  version: 1,
  description: 'Install comment author timeline and track owner timeline indexes without runtime DDL',
  async planBatch() { return []; },
  async finalize(db) {
    for (const { collection, ...index } of expected) {
      await db.collection(collection).createIndex(index.key, {
        name: index.name,
        ...(index.unique ? { unique: true } : {}),
        ...(index.sparse ? { sparse: true } : {}),
        ...(index.partialFilterExpression ? { partialFilterExpression: index.partialFilterExpression } : {}),
        ...(index.expireAfterSeconds !== undefined ? { expireAfterSeconds: index.expireAfterSeconds } : {}),
      });
    }
  },
  async verify(db) {
    let checked = 0;
    let issueCount = 0;
    for (const entry of expected) {
      const exists = await db.listCollections({ name: entry.collection }, { nameOnly: true }).hasNext();
      const actual = exists ? await db.collection(entry.collection).listIndexes().toArray() : [];
      checked += 1;
      const index = actual.find((value) => value.name === entry.name);
      if (!index || !isDeepStrictEqual(index.key, entry.key) ||
          Boolean(index.unique) !== Boolean(entry.unique) ||
          Boolean(index.sparse) !== Boolean(entry.sparse) ||
          !isDeepStrictEqual(index.partialFilterExpression, entry.partialFilterExpression) ||
          index.expireAfterSeconds !== entry.expireAfterSeconds || index.collation !== undefined) issueCount += 1;
    }
    return { checked, issueCount };
  },
};
