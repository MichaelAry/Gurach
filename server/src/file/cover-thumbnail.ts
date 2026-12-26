import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { FILE_POLICY } from './file-policy.js';
import { withSharpSlot } from './sharp-limits.js';

export const COVER_THUMBNAIL_SIZES = [48, 96, 144] as const;

const cache = new Map<string, { data: Buffer; bytes: number }>();
const pending = new Map<string, Promise<Buffer>>();
let cacheBytes = 0;

function cached(key: string): Buffer | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  cache.delete(key);
  cache.set(key, hit);
  return hit.data;
}

function remember(key: string, data: Buffer) {
  const previous = cache.get(key);
  if (previous) {
    cache.delete(key);
    cacheBytes -= previous.bytes;
  }
  if (data.length > FILE_POLICY.thumbnailCacheBytes) return;
  cache.set(key, { data, bytes: data.length });
  cacheBytes += data.length;
  while (cache.size > FILE_POLICY.thumbnailCacheEntries || cacheBytes > FILE_POLICY.thumbnailCacheBytes) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    const removed = cache.get(oldest);
    cache.delete(oldest);
    cacheBytes -= removed?.bytes ?? 0;
  }
}

/** Small, first-frame previews; originals and the upload lifecycle stay intact. */
export async function coverThumbnail(root: string, name: string, size: number): Promise<Buffer> {
  if (!/^[a-zA-Z0-9._-]+$/.test(name) || name === '.' || name === '..'
    || !COVER_THUMBNAIL_SIZES.some((value) => value === size)) throw new Error('Invalid thumbnail');
  // Open/stat before the cache: missing, replaced or symlinked files never reuse
  // cached bytes, while catalogue moderation checks remain before this call.
  const file = await fs.open(path.join(root, 'picture', name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size <= 0 || stat.size > FILE_POLICY.maxCoverBytes) throw new Error('Invalid cover');
    const key = [root, name, size, stat.dev, stat.ino, stat.size, stat.mtimeMs].join('\0');
    const hit = cached(key);
    if (hit) return hit;
    const inFlight = pending.get(key);
    if (inFlight) return await inFlight;
    const task = withSharpSlot(async () => {
      const input = await file.readFile();
      return await sharp(input, {
        limitInputPixels: FILE_POLICY.maxCoverPixels, limitInputChannels: 4, sequentialRead: true,
      }).timeout({ seconds: FILE_POLICY.coverDecodeTimeoutSeconds })
        .rotate().resize(size, size, { fit: 'cover', withoutEnlargement: true }).webp({ quality: 75 }).toBuffer();
    });
    pending.set(key, task);
    try {
      const data = await task;
      remember(key, data);
      return data;
    } finally {
      pending.delete(key);
    }
  } finally { await file.close(); }
}
