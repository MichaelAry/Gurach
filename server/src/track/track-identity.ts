import type { Model, Types } from 'mongoose';
import type { TrackDocument } from './schemas/track.schema.js';

/** Comparison keys only: never use these values as display metadata. */
export function normalizeTrackIdentity(value?: string | null): string {
  return (value ?? '').normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

export async function findDuplicateTrack(
  trackModel: Model<TrackDocument>,
  nameKey: string,
  artistKey: string,
  excludeId?: Types.ObjectId,
): Promise<string | undefined> {
  const exclusion = excludeId ? { _id: { $ne: excludeId } } : {};
  const keyed = await trackModel.findOne({ lifecycle: 'active', nameKey, artistKey, ...exclusion }).select('_id').lean().exec();
  if (keyed) return String(keyed._id);
  // A partial index alone cannot protect a legacy catalogue. Check all unkeyed
  // active rows with the same JS normalizer until the complete backfill passes.
  const legacy = trackModel.find({
    lifecycle: 'active',
    ...exclusion,
    $or: [{ nameKey: { $not: { $type: 'string' } } }, { artistKey: { $not: { $type: 'string' } } }],
  }).select('_id name artist').lean().cursor();
  for await (const track of legacy) {
    if (normalizeTrackIdentity(track.name) === nameKey && normalizeTrackIdentity(track.artist) === artistKey) {
      await legacy.close();
      return String(track._id);
    }
  }
  return undefined;
}
