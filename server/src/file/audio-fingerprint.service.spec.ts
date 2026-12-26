import { execFile } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { env } from '../common/env.js';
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

  it('runs local tools through prlimit with protocol whitelist and stdin-only Chromaprint', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'gurach-fingerprint-'));
    directories.push(directory);
    const input = path.join(directory, 'input.bin');
    await writeFile(input, 'fake local media input');
    const probeArgsPath = path.join(directory, 'ffprobe-args.txt');
    const ffmpegArgsPath = path.join(directory, 'ffmpeg-args.txt');
    const fpcalcArgsPath = path.join(directory, 'fpcalc-args.txt');
    const ffprobe = path.join(directory, 'fake-ffprobe');
    const ffmpeg = path.join(directory, 'fake-ffmpeg');
    const fpcalc = path.join(directory, 'fake-fpcalc');
    await writeFile(ffprobe, [
      '#!/bin/sh',
      'printf "%s\\n" "$@" > "$FP_PROBE_ARGS"',
      `printf '%s' '{"streams":[{"codec_type":"audio","sample_rate":"44100","channels":1,"channel_layout":"mono"}]}'`,
    ].join('\n'));
    await writeFile(ffmpeg, [
      '#!/bin/sh',
      'printf "%s\\n" "$@" >> "$FP_FFMPEG_ARGS"',
      'case "$*" in',
      '  *pcm_f64le*) bytes=10936800 ;;',
      '  *) bytes=683550 ;;',
      'esac',
      'head -c "$bytes" /dev/zero',
    ].join('\n'));
    await writeFile(fpcalc, [
      '#!/bin/sh',
      'printf "%s\\n" "$@" > "$FP_FPCALC_ARGS"',
      'cat >/dev/null',
      `printf '%s' '{"fingerprint":[1,2,3]}'`,
    ].join('\n'));
    await Promise.all([chmod(ffprobe, 0o700), chmod(ffmpeg, 0o700), chmod(fpcalc, 0o700)]);
    const mutableEnv = env as unknown as {
      ffprobePath: string; ffmpegPath: string; fpcalcPath: string; mediaPrlimitPath: string;
    };
    const previous = {
      ffprobePath: mutableEnv.ffprobePath, ffmpegPath: mutableEnv.ffmpegPath,
      fpcalcPath: mutableEnv.fpcalcPath, mediaPrlimitPath: mutableEnv.mediaPrlimitPath,
    };
    process.env.FP_PROBE_ARGS = probeArgsPath;
    process.env.FP_FFMPEG_ARGS = ffmpegArgsPath;
    process.env.FP_FPCALC_ARGS = fpcalcArgsPath;
    const service = new AudioFingerprintService();
    try {
      mutableEnv.ffprobePath = ffprobe;
      mutableEnv.ffmpegPath = ffmpeg;
      mutableEnv.fpcalcPath = fpcalc;
      const result = await service.compute(input);
      const probeArgs = (await readFile(probeArgsPath, 'utf8')).trimEnd().split('\n');
      expect(probeArgs).toEqual(expect.arrayContaining([
        '-protocol_whitelist', 'file', '-format_whitelist', 'mp3,wav,ogg,mov,aac,flac', '/proc/self/fd/3',
      ]));
      expect(probeArgs.some((arg) => /https?:/i.test(arg))).toBe(false);
      const ffmpegArgs = (await readFile(ffmpegArgsPath, 'utf8')).trimEnd().split('\n');
      expect(ffmpegArgs).toEqual(expect.arrayContaining([
        '-protocol_whitelist', 'file', '-format_whitelist', 'mp3,wav,ogg,mov,aac,flac',
        '-i', '/proc/self/fd/3', 'pcm_f64le', 'pcm_s16le',
      ]));
      expect(ffmpegArgs.some((arg) => /https?:/i.test(arg))).toBe(false);
      const fpcalcArgs = (await readFile(fpcalcArgsPath, 'utf8')).trimEnd().split('\n');
      expect(fpcalcArgs).toEqual(expect.arrayContaining([
        '-format', 's16le', '-rate', '11025', '-channels', '1', '-algorithm', '2', '-raw', '-json', '-',
      ]));
      expect(fpcalcArgs).not.toContain(input);
      expect(fpcalcArgs.some((arg) => /https?:/i.test(arg))).toBe(false);
      expect(result.audioFingerprint).toMatchObject({ channels: 1, layout: 'mono', chromaprints: [[1, 2, 3]] });
      expect(result.audioFingerprint.duration).toBeCloseTo(31, 1);

      mutableEnv.mediaPrlimitPath = path.join(directory, 'missing-prlimit');
      await expect(service.compute(input)).rejects.toMatchObject({
        status: 503, message: expect.stringContaining('MEDIA_PRLIMIT_PATH'),
      });
    } finally {
      Object.assign(mutableEnv, previous);
      delete process.env.FP_PROBE_ARGS;
      delete process.env.FP_FFMPEG_ARGS;
      delete process.env.FP_FPCALC_ARGS;
    }
  }, 30_000);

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
