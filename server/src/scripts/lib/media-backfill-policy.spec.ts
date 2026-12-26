import { describe, expect, it } from 'vitest';
import { collisionReasons } from '../audio-backfill.js';
import { AUDIO_FINGERPRINT_VERSION, CHROMAPRINT_VERSION, type AudioFingerprints } from '../../file/audio-fingerprint.service.js';

function prints(overrides: Partial<AudioFingerprints> = {}): AudioFingerprints {
  const frames = Array.from({ length: 400 }, (_, index) => 0x2000_0000 + index * 104729);
  return {
    fileSha256: 'a'.repeat(64),
    pcmSha256: `${AUDIO_FINGERPRINT_VERSION}:${'b'.repeat(64)}`,
    audioFingerprint: {
      version: AUDIO_FINGERPRINT_VERSION,
      chromaprintVersion: CHROMAPRINT_VERSION,
      duration: 45,
      sampleRate: 44100,
      channels: 2,
      layout: 'stereo',
      chromaprints: [frames, frames.map((value) => value ^ 0x0f0f_0f0f)],
    },
    ...overrides,
  };
}

describe('offline fingerprint collision classification', () => {
  it('reports exact file and decoded audio collisions before approximate matches', () => {
    const original = prints();
    expect(collisionReasons({ ...original }, original)).toEqual(['file_sha256', 'decoded_audio_sha256']);
    expect(collisionReasons(prints({ fileSha256: 'c'.repeat(64) }), original)).toEqual(['decoded_audio_sha256']);
    expect(collisionReasons(prints({
      fileSha256: 'c'.repeat(64),
      pcmSha256: `${AUDIO_FINGERPRINT_VERSION}:${'d'.repeat(64)}`,
    }), original)).toEqual(['chromaprint']);
    const different = prints({
      fileSha256: 'c'.repeat(64),
      pcmSha256: `${AUDIO_FINGERPRINT_VERSION}:${'d'.repeat(64)}`,
      audioFingerprint: {
        ...original.audioFingerprint,
        chromaprints: original.audioFingerprint.chromaprints.map((channel) => channel.map((value) => value ^ 0xffff_ffff)),
      },
    });
    expect(collisionReasons(different, original)).toEqual([]);
  });
});
