import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AudioFingerprintService,
  AUDIO_FINGERPRINT_VERSION,
  CHROMAPRINT_VERSION,
  similarAudio,
  type AudioFingerprint,
} from './audio-fingerprint.service.js';

const run = promisify(execFile);
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function fingerprint(overrides: Partial<AudioFingerprint> = {}): AudioFingerprint {
  const frames = Array.from({ length: 400 }, (_, index) => 0x1000_0000 + index * 7919);
  return {
    version: AUDIO_FINGERPRINT_VERSION,
    chromaprintVersion: CHROMAPRINT_VERSION,
    duration: 40,
    sampleRate: 44100,
    channels: 2,
    layout: 'stereo',
    chromaprints: [frames, frames.map((value) => value ^ 0x55aa_55aa)],
    ...overrides,
  };
}

describe('Audio fingerprint policy', () => {
  it('accepts only whole-recording, aligned multi-channel matches', () => {
    const left = fingerprint();
    expect(similarAudio(left, fingerprint())).toBe(true);
    expect(similarAudio(left, fingerprint({ duration: 42 }))).toBe(false);
    expect(similarAudio(left, fingerprint({ duration: 29.5 }))).toBe(false);
    expect(similarAudio(left, fingerprint({ channels: 1, chromaprints: [left.chromaprints[0]!], layout: 'mono' }))).toBe(false);
    expect(similarAudio(left, fingerprint({ layout: 'joint-stereo' }))).toBe(false);
    expect(similarAudio(left, fingerprint({ version: 'old' }))).toBe(false);
    const shorter = fingerprint({ chromaprints: left.chromaprints.map((channel) => channel.slice(0, 370)) });
    expect(similarAudio(left, shorter)).toBe(false);
    const noisy = fingerprint({
      chromaprints: left.chromaprints.map((channel) => channel.map((value, index) => index % 5 === 0 ? value ^ 0xffff_ffff : value)),
    });
    expect(similarAudio(left, noisy)).toBe(false);
    const lowFrames = Array.from({ length: 400 }, () => 7);
    const lowInformation = fingerprint({ chromaprints: [lowFrames, lowFrames] });
    expect(similarAudio(lowInformation, fingerprint({ chromaprints: [lowFrames, lowFrames] }))).toBe(false);
  });

  it('computes deterministic hashes from local synthetic audio without Chromaprint for short clips', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'gurach-fingerprint-'));
    directories.push(directory);
    const wav = path.join(directory, 'sample.wav');
    await run('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'pcm_s16le', wav]);
    const flac = path.join(directory, 'sample.flac');
    await run('ffmpeg', ['-v', 'error', '-nostdin', '-i', wav, '-c:a', 'flac', flac]);
    const service = new AudioFingerprintService();
    const first = await service.compute(wav);
    const second = await service.compute(flac);
    expect(first.fileSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(first.fileSha256).not.toBe(second.fileSha256);
    expect(first.pcmSha256).toBe(second.pcmSha256);
    expect(first.pcmSha256.startsWith(`${AUDIO_FINGERPRINT_VERSION}:`)).toBe(true);
    expect(first.audioFingerprint).toMatchObject({ version: AUDIO_FINGERPRINT_VERSION, chromaprintVersion: CHROMAPRINT_VERSION, channels: 1 });
    expect(first.audioFingerprint.duration).toBeCloseTo(1, 1);
    expect(first.audioFingerprint.chromaprints).toEqual([[]]);
    await expect(service.compute('relative.wav')).rejects.toThrow(/absolute/);
  }, 30_000);
});
