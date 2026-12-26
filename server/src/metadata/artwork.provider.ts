import { Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { FILE_POLICY, COVER_EXTENSIONS, canonicalMimeType } from '../file/file-policy.js';
import { boundedProviderBody, isAllowedProviderUrl, providerFetch } from './provider-http.js';

const coverTypes = new Set(COVER_EXTENSIONS.map((ext) => canonicalMimeType('picture', ext)));

@Injectable()
export class ArtworkProvider {
  async get(releaseMbid: string, parent: AbortSignal) {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(4000)]);
    let url = new URL(`https://coverartarchive.org/release/${releaseMbid}/front-500`);
    try {
      for (let hop = 0; hop <= 4 && isAllowedProviderUrl('artwork', url); hop++) {
        const response = await providerFetch('artwork', url, {
          signal, redirect: 'manual', headers: { accept: 'image/jpeg, image/png, image/webp, image/avif, image/gif' },
        });
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          await response.body?.cancel();
          const location = response.headers.get('location');
          if (!location) break;
          url = new URL(location, url);
          continue;
        }
        const type = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
        if (!response.ok || !type || !coverTypes.has(type)) {
          await response.body?.cancel();
          if (response.status === 404) throw new NotFoundException('Release artwork not found');
          break;
        }
        const bytes = await boundedProviderBody(response, FILE_POLICY.maxCoverBytes);
        if (bytes.length) return { bytes, type };
        break;
      }
    } catch (error) {
      if (error instanceof NotFoundException || parent.aborted) throw error;
    }
    throw new ServiceUnavailableException('Cover Art Archive unavailable');
  }
}
