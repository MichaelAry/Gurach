import { isDeepStrictEqual } from 'node:util';
import type { IndexDescription } from 'mongodb';
import type { Schema } from 'mongoose';
import type { MigrationDefinition } from '../lib/migration-runner.js';
import { AccountFavoriteSchema } from '../../account/favorite.schema.js';
import { AccountListenSchema } from '../../account/listen.schema.js';

const groups: readonly [string, Schema][] = [
  ['accountfavorites', AccountFavoriteSchema],
  ['accountlistens', AccountListenSchema],
];

const expected: (IndexDescription & { collection: string })[] = [
  ...groups.flatMap(([collection, schema]) =>
    schema.indexes().map(([key, options]) => ({ collection, key, ...options }) as IndexDescription & { collection: string }),
  ),
  // Shared coordination collections from PROD-10 create/update documents at
  // runtime; their TTL indexes are DDL and belong in this versioned migration.
  {
    collection: '_gurach_rate_limits',
    key: { expireAt: 1 },
    name: 'rate_limit_expiry',
    expireAfterSeconds: 0,
  },
  {
    collection: '_gurach_upload_slots',
    key: { expireAt: 1 },
    name: 'upload_admission_expiry',
    expireAfterSeconds: 0,
  },
];

/** Runtime services must not issue DDL. Install account and shared coordination indexes here. */
export const serviceIndexesMigration: MigrationDefinition = {
  id: '013-service-indexes',
  version: 1,
  description: 'Install account and shared limiter/admission indexes without runtime index creation',
  async planBatch() { return []; },
  async finalize(db) {
    const collections = new Set(expected.map(({ collection }) => collection));
    for (const collection of collections) {
      await db.collection(collection).createIndexes(
        expected.filter((entry) => entry.collection === collection).map(({ collection: _collection, ...index }) => index),
      );
    }
  },
  async verify(db) {
    let checked = 0;
    let issueCount = 0;
    for (const collection of new Set(expected.map(({ collection }) => collection))) {
      const exists = await db.listCollections({ name: collection }, { nameOnly: true }).hasNext();
      const actual = exists ? await db.collection(collection).listIndexes().toArray() : [];
      for (const entry of expected.filter(({ collection: name }) => name === collection)) {
        checked += 1;
        const index = actual.find((value) => value.name === entry.name);
        if (!index || !isDeepStrictEqual(index.key, entry.key) ||
            Boolean(index.unique) !== Boolean(entry.unique) ||
            Boolean(index.sparse) !== Boolean(entry.sparse) ||
            !isDeepStrictEqual(index.partialFilterExpression, entry.partialFilterExpression) ||
            index.expireAfterSeconds !== entry.expireAfterSeconds || index.collation !== undefined) issueCount += 1;
      }
    }
    return { checked, issueCount };
  },
};
