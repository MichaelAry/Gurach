import type { Connection } from 'mongoose';

export const UPLOAD_ADMISSION_COLLECTION = '_gurach_upload_slots';
export const UPLOAD_SLOT_LEASE_MS = 60_000;
export const UPLOAD_SLOT_HEARTBEAT_MS = 20_000;
const SLOT_DOCUMENT_ID = 'global';

interface UploadSlotLease {
  token: string;
  ownerId: string;
  expiresAt: Date;
}

interface UploadSlotsDocument {
  _id: string;
  leases: UploadSlotLease[];
  expireAt: Date;
}

let indexAttemptedAt = 0;
let indexReady = false;

function collection(connection: Connection) {
  const db = connection.db;
  if (!db) throw new Error('MongoDB connection is not ready for upload admission');
  return db.collection<UploadSlotsDocument>(UPLOAD_ADMISSION_COLLECTION);
}

function isDuplicateKey(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === 11000);
}

export async function ensureUploadAdmissionIndexes(connection: Connection): Promise<void> {
  if (indexReady) return;
  if (Date.now() - indexAttemptedAt < 60_000) return;
  indexAttemptedAt = Date.now();
  await collection(connection).createIndex(
    { expireAt: 1 },
    { name: 'upload_admission_expiry', expireAfterSeconds: 0 },
  );
  indexReady = true;
}

/**
 * Atomically acquire one of the shared upload slots. Expired leases are
 * removed inside the update pipeline so a crashed replica cannot hold a slot
 * forever. Returns false only when the shared limit is full.
 */
export async function acquireUploadSlot(
  connection: Connection,
  token: string,
  ownerId: string,
  maxSlots: number,
): Promise<boolean> {
  const pipeline = [
    {
      $set: {
        _leases: {
          $filter: {
            input: { $ifNull: ['$leases', []] },
            as: 'lease',
            cond: { $gt: ['$$lease.expiresAt', '$$NOW'] },
          },
        },
      },
    },
    {
      $set: {
        _canAcquire: { $lt: [{ $size: '$_leases' }, maxSlots] },
      },
    },
    {
      $set: {
        _leasesAfter: {
          $cond: [
            '$_canAcquire',
            {
              $concatArrays: [
                '$_leases',
                [{ token, ownerId, expiresAt: { $add: ['$$NOW', UPLOAD_SLOT_LEASE_MS] } }],
              ],
            },
            '$_leases',
          ],
        },
      },
    },
    {
      $set: {
        leases: '$_leasesAfter',
        expireAt: {
          $reduce: {
            input: '$_leasesAfter',
            initialValue: '$$NOW',
            in: {
              $cond: [
                { $gt: ['$$this.expiresAt', '$$value'] },
                '$$this.expiresAt',
                '$$value',
              ],
            },
          },
        },
      },
    },
    { $unset: ['_leases', '_canAcquire', '_leasesAfter'] },
  ];
  for (let attempt = 0; ; attempt += 1) {
    try {
      const document = await collection(connection).findOneAndUpdate(
        { _id: SLOT_DOCUMENT_ID },
        pipeline,
        { upsert: true, returnDocument: 'after', maxTimeMS: 2_000 },
      );
      if (!document) throw new Error('Shared upload admission update returned no document');
      return document.leases.some((lease) => lease.token === token);
    } catch (error) {
      if (isDuplicateKey(error) && attempt < 2) continue;
      throw error;
    }
  }
}

export async function renewUploadSlot(connection: Connection, token: string): Promise<boolean> {
  const result = await collection(connection).updateOne(
    { _id: SLOT_DOCUMENT_ID, 'leases.token': token },
    [
      {
        $set: {
          leases: {
            $map: {
              input: '$leases',
              as: 'lease',
              in: {
                $cond: [
                  { $eq: ['$$lease.token', token] },
                  {
                    $mergeObjects: [
                      '$$lease',
                      { expiresAt: { $add: ['$$NOW', UPLOAD_SLOT_LEASE_MS] } },
                    ],
                  },
                  '$$lease',
                ],
              },
            },
          },
        },
      },
      {
        $set: {
          expireAt: {
            $reduce: {
              input: '$leases',
              initialValue: '$$NOW',
              in: {
                $cond: [
                  { $gt: ['$$this.expiresAt', '$$value'] },
                  '$$this.expiresAt',
                  '$$value',
                ],
              },
            },
          },
        },
      },
    ],
  );
  return result.matchedCount === 1;
}

export async function releaseUploadSlot(connection: Connection, token: string): Promise<void> {
  try {
    await collection(connection).updateOne(
      { _id: SLOT_DOCUMENT_ID },
      [
        {
          $set: {
            leases: {
              $filter: {
                input: { $ifNull: ['$leases', []] },
                as: 'lease',
                cond: { $ne: ['$$lease.token', token] },
              },
            },
          },
        },
        {
          $set: {
            expireAt: {
              $reduce: {
                input: '$leases',
                initialValue: '$$NOW',
                in: {
                  $cond: [
                    { $gt: ['$$this.expiresAt', '$$value'] },
                    '$$this.expiresAt',
                    '$$value',
                  ],
                },
              },
            },
          },
        },
      ],
    );
  } catch {
    // A failed release is recovered by lease expiry; upload handling must not
    // fail after the response/cleanup has already been decided.
  }
}
