import { isDeepStrictEqual } from 'node:util';
import type { IndexDescription } from 'mongodb';
import type { MigrationDefinition } from '../lib/migration-runner.js';

const expected: (IndexDescription & { collection: string })[] = [
  {
    collection: 'mfa_challenges',
    key: { tokenHash: 1 },
    name: 'mfa_challenge_token_unique',
    unique: true,
  },
  {
    collection: 'mfa_challenges',
    key: { expiresAt: 1 },
    name: 'mfa_challenge_expiry',
    expireAfterSeconds: 0,
  },
  {
    collection: 'mfa_challenges',
    key: { userId: 1, expiresAt: 1 },
    name: 'mfa_challenge_user_expiry',
  },
  {
    collection: 'auth_confirmations',
    key: { tokenHash: 1 },
    name: 'auth_confirmation_token_unique',
    unique: true,
  },
  {
    collection: 'auth_confirmations',
    key: { expiresAt: 1 },
    name: 'auth_confirmation_expiry',
    expireAfterSeconds: 0,
  },
  {
    collection: 'adminaudit',
    key: { at: -1, _id: -1 },
    name: 'admin_audit_recent',
  },
];

/** Runtime auth services must not issue DDL. Install MFA, confirmation and audit indexes here. */
export const authMfaIndexesMigration: MigrationDefinition = {
  id: '014-auth-mfa-indexes',
  version: 1,
  description: 'Install MFA challenge/confirmation unique and TTL indexes plus admin audit listing index',
  async planBatch() { return []; },
  async finalize(db) {
    for (const collection of new Set(expected.map(({ collection }) => collection))) {
      await db.collection(collection).createIndexes(
        expected.filter((entry) => entry.collection === collection)
          .map(({ collection: _collection, ...index }) => index),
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
