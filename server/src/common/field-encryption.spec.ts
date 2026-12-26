import { afterEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FieldEncryption,
  FieldEncryptionError,
  loadFieldKeyringBase64,
  loadFieldKeyringFile,
  parseFieldKeyring,
} from './field-encryption.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gurach-field-keyring-'));
  tempDirs.push(dir);
  chmodSync(dir, 0o700);
  return dir;
}

function keyring(active: string, ids: string[]) {
  return { active, keys: Object.fromEntries(ids.map((id) => [id, randomBytes(32).toString('hex')])) };
}

const purpose = 'musicfindings.note';
const context = 'musicfinding:user123:track456';

describe('field encryption keyring parsing', () => {
  it('accepts private 0600 keyring files and base64 for the local installer', () => {
    const ring = keyring('v2', ['v1', 'v2']);
    const dir = tempDir();
    const file = path.join(dir, 'keyring.json');
    const raw = JSON.stringify(ring);
    writeFileSync(file, raw, { mode: 0o600 });
    const fromFile = loadFieldKeyringFile(file);
    const fromBase64 = loadFieldKeyringBase64(Buffer.from(raw).toString('base64'));
    expect(fromFile.active).toBe('v2');
    expect([...fromFile.keys.keys()]).toEqual(['v1', 'v2']);
    expect([...fromBase64.keys.keys()]).toEqual(['v1', 'v2']);
  });

  it('rejects insecure files, symlinks, malformed JSON and wrong key material', () => {
    const raw = JSON.stringify(keyring('v1', ['v1']));
    const dir = tempDir();
    const file = path.join(dir, 'keyring.json');
    writeFileSync(file, raw, { mode: 0o600 });
    chmodSync(file, 0o644);
    expect(() => loadFieldKeyringFile(file)).toThrow(/group or other/);
    chmodSync(file, 0o600);
    const link = path.join(dir, 'link.json');
    symlinkSync(file, link);
    expect(() => loadFieldKeyringFile(link)).toThrow(/symlink/);

    expect(() => parseFieldKeyring('{')).toThrow(/valid JSON/);
    expect(() => parseFieldKeyring(JSON.stringify({ active: 'v1', keys: {} }))).toThrow(/1 to 8 keys/);
    expect(() => parseFieldKeyring(JSON.stringify({ active: 'v2', keys: { v1: randomBytes(32).toString('hex') } }))).toThrow(/active key/);
    expect(() => parseFieldKeyring(JSON.stringify({ active: 'v1', keys: { v1: 'too-short' } }))).toThrow(/32 bytes/);
    expect(() => parseFieldKeyring(JSON.stringify({ active: 'v1', keys: { v1: randomBytes(32).toString('hex') }, extra: true }))).toThrow(/unknown fields/);
    expect(() => loadFieldKeyringBase64('not base64!')).toThrow(/encoding/);
  });
});

describe('personal field protection with AES-256-GCM envelopes', () => {
  it('encrypts non-deterministically, binds purpose/context and reads legacy plaintext', () => {
    const encryption = new FieldEncryption(parseFieldKeyring(JSON.stringify(keyring('v1', ['v1']))));
    const plaintext = 'Личная заметка: снег в июле';
    const first = encryption.encrypt(plaintext, purpose, context);
    const second = encryption.encrypt(plaintext, purpose, context);
    expect(first).toMatch(/^enc:v1:v1:/);
    expect(first).not.toBe(second);
    expect(first).not.toContain(plaintext);
    expect(encryption.decrypt(first, purpose, context)).toBe(plaintext);
    expect(encryption.decrypt(second, purpose, context)).toBe(plaintext);
    expect(encryption.needsRewrap(first)).toBe(false);
    expect(encryption.decrypt(plaintext, purpose, context)).toBe(plaintext);
    expect(encryption.needsRewrap(plaintext)).toBe(true);
    expect(encryption.encrypt('', purpose, context)).toBe('');

    expect(() => encryption.decrypt(first, 'users.recoveryEmail', context)).toThrow(FieldEncryptionError);
    expect(() => encryption.decrypt(first, purpose, 'musicfinding:other:record')).toThrow(FieldEncryptionError);
    const parts = first.split(':');
    const flipFirst = (value: string) => `${value.startsWith('A') ? 'B' : 'A'}${value.slice(1)}`;
    const tampered = [
      [...parts.slice(0, 4), flipFirst(parts[4]), parts[5]].join(':'),
      [...parts.slice(0, 5), flipFirst(parts[5])].join(':'),
      'enc:v1:v1:short:short:short',
    ];
    for (const value of tampered) expect(() => encryption.decrypt(value, purpose, context)).toThrow(FieldEncryptionError);
  });

  it('supports rotation, refuses unreadable ciphertext when a key is missing, and restores after key recovery', () => {
    const keys = { k1: randomBytes(32).toString('hex'), k2: randomBytes(32).toString('hex') };
    const before = new FieldEncryption(parseFieldKeyring(JSON.stringify({ active: 'k1', keys: { k1: keys.k1 } })));
    const oldCiphertext = before.encrypt('recovery@example.test', 'users.recoveryEmail', 'user:u1');

    const rotated = new FieldEncryption(parseFieldKeyring(JSON.stringify({
      active: 'k2',
      keys: { k1: keys.k1, k2: keys.k2 },
    })));
    // Read old data during the rotation window and rewrap new writes with k2.
    expect(rotated.decrypt(oldCiphertext, 'users.recoveryEmail', 'user:u1')).toBe('recovery@example.test');
    expect(rotated.needsRewrap(oldCiphertext)).toBe(true);
    const rewrapped = rotated.rewrap(oldCiphertext, 'users.recoveryEmail', 'user:u1');
    expect(rewrapped).toMatch(/^enc:v1:k2:/);
    expect(rotated.decrypt(rewrapped, 'users.recoveryEmail', 'user:u1')).toBe('recovery@example.test');

    // Fail-closed when k1 is removed although old ciphertext still exists.
    const retiredTooEarly = new FieldEncryption(parseFieldKeyring(JSON.stringify({ active: 'k2', keys: { k2: keys.k2 } })));
    expect(() => retiredTooEarly.decrypt(oldCiphertext, 'users.recoveryEmail', 'user:u1')).toThrow(FieldEncryptionError);
    expect(retiredTooEarly.decrypt(rewrapped, 'users.recoveryEmail', 'user:u1')).toBe('recovery@example.test');

    // Restoring the key ring restores access to the old archive/copy.
    const restored = new FieldEncryption(parseFieldKeyring(JSON.stringify({
      active: 'k2',
      keys: { k1: keys.k1, k2: keys.k2 },
    })));
    expect(restored.decrypt(oldCiphertext, 'users.recoveryEmail', 'user:u1')).toBe('recovery@example.test');
    expect(restored.decrypt(rewrapped, 'users.recoveryEmail', 'user:u1')).toBe('recovery@example.test');
  });
});
