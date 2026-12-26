import { ServiceUnavailableException } from '@nestjs/common';
import sharp from 'sharp';
import { FILE_POLICY } from './file-policy.js';

// libvips caches decoded images and opens a thread pool by default. Keep both
// process-wide bounds finite so untrusted media cannot accumulate memory/threads.
sharp.concurrency(FILE_POLICY.sharpConcurrency);
sharp.cache({
  memory: FILE_POLICY.sharpCacheMemoryMb,
  files: 0,
  items: FILE_POLICY.sharpCacheItems,
});

let active = 0;
const waiters: Array<() => void> = [];

/** Shared admission across cover validation and thumbnail generation. */
export async function withSharpSlot<T>(operation: () => Promise<T>): Promise<T> {
  if (active >= FILE_POLICY.maxConcurrentImageDecodes) {
    if (waiters.length >= FILE_POLICY.maxImageDecodeWaiters) {
      throw new ServiceUnavailableException('Image processing capacity is full');
    }
    await new Promise<void>((resolve) => waiters.push(resolve));
  } else {
    active += 1;
  }
  try {
    return await operation();
  } finally {
    const next = waiters.shift();
    if (next) next();
    else active -= 1;
  }
}
