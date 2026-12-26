import { afterEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SECRET_INVENTORY } from './secret-inventory.js';
import {
  loadSecretRing,
  loadSecretValue,
  matchesSecret,
  validateSharedSecretRing,
  verifyHmac,
} from './secrets.js';
import { createHmac } from 'node:crypto';

const tempDirs: string[] = [];
const originalEnv = { ...process.env };

function privateFile(name: string, content: string, mode = 0o600): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gurach-secret-test-'));
  tempDirs.push(dir);
  chmodSync(dir, 0o700);
  const file = path.join(dir, name);
  writeFileSync(file, content, { mode });
  return file;
}

afterEach(() => {
  process.env = { ...originalEnv };
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const oldSecret = 'a'.repeat(40);
const newSecret = 'b'.repeat(40);

describe('secret inventory and private file loading', () => {
  it('declares owner, readers, rotation and emergency procedure for every shared secret', () => {
    expect(SECRET_INVENTORY.map((entry) => entry.env)).toEqual([
      'CACHE_EVENT_SECRET', 'RECOVERY_DELIVERY_SECRET', 'BFF_PROXY_SECRET', 'EDGE_PROXY_SECRET',
    ]);
    for (const entry of SECRET_INVENTORY) {
      expect(entry.owner).not.toBe('');
      expect(entry.readers.length).toBeGreaterThan(0);
      expect(entry.rotation.length).toBeGreaterThan(20);
      expect(entry.emergency.length).toBeGreaterThan(20);
    }
  });

  it('loads a private regular file only for allowed service roles', () => {
    const file = privateFile('cache.secret', `${newSecret}\n`);
    process.env.CACHE_EVENT_SECRET_FILE = file;
    expect(loadSecretValue('CACHE_EVENT_SECRET', 'api')).toBe(newSecret);
    expect(loadSecretValue('CACHE_EVENT_SECRET', 'web')).toBe(newSecret);

    const recovery = privateFile('recovery.secret', newSecret);
    process.env.RECOVERY_DELIVERY_SECRET_FILE = recovery;
    expect(loadSecretValue('RECOVERY_DELIVERY_SECRET', 'api')).toBe(newSecret);
    expect(() => loadSecretValue('RECOVERY_DELIVERY_SECRET', 'web')).toThrow(/role web/);
    expect(() => loadSecretValue('MONGODB_URI', 'api')).toThrow(/inventory/);
  });

  it('rejects ambiguous, relative, missing, symlinked and group-readable secret files', () => {
    const file = privateFile('cache.secret', newSecret);
    process.env.CACHE_EVENT_SECRET = newSecret;
    process.env.CACHE_EVENT_SECRET_FILE = file;
    expect(() => loadSecretValue('CACHE_EVENT_SECRET')).toThrow(/cannot both/);

    delete process.env.CACHE_EVENT_SECRET;
    process.env.CACHE_EVENT_SECRET_FILE = 'relative.secret';
    expect(() => loadSecretValue('CACHE_EVENT_SECRET')).toThrow(/absolute/);

    process.env.CACHE_EVENT_SECRET_FILE = path.join(path.dirname(file), 'missing');
    expect(() => loadSecretValue('CACHE_EVENT_SECRET')).toThrow(/unavailable/);

    chmodSync(file, 0o644);
    process.env.CACHE_EVENT_SECRET_FILE = file;
    expect(() => loadSecretValue('CACHE_EVENT_SECRET')).toThrow(/group or other/);

    chmodSync(file, 0o600);
    const link = path.join(path.dirname(file), 'link.secret');
    symlinkSync(file, link);
    process.env.CACHE_EVENT_SECRET_FILE = link;
    expect(() => loadSecretValue('CACHE_EVENT_SECRET')).toThrow(/symlink/);

    const directory = path.dirname(file);
    process.env.CACHE_EVENT_SECRET_FILE = directory;
    expect(() => loadSecretValue('CACHE_EVENT_SECRET')).toThrow(/regular file/);
  });
});

describe('bounded two-version rotation window', () => {
  it('loads current and previous secrets and refuses a previous-only value', () => {
    process.env.CACHE_EVENT_SECRET = newSecret;
    process.env.CACHE_EVENT_SECRET_PREVIOUS = oldSecret;
    expect(loadSecretRing('CACHE_EVENT_SECRET')).toEqual([newSecret, oldSecret]);

    delete process.env.CACHE_EVENT_SECRET;
    expect(() => loadSecretRing('CACHE_EVENT_SECRET')).toThrow(/requires a current/);
  });

  it('validates shape and enforces two-version issuance, rotation, retirement and revocation', () => {
    expect(() => validateSharedSecretRing('CACHE_EVENT_SECRET', ['short'])).toThrow(/32–256/);
    expect(validateSharedSecretRing('CACHE_EVENT_SECRET', [newSecret, oldSecret])).toEqual([newSecret, oldSecret]);

    // Sender still uses old value while receiver has moved to new current + old previous.
    const overlap = [newSecret, oldSecret];
    expect(matchesSecret(overlap, oldSecret)).toBe(true);
    expect(matchesSecret(overlap, newSecret)).toBe(true);
    expect(matchesSecret(overlap, 'c'.repeat(40))).toBe(false);

    // Sender switches to new value; overlap still accepts both.
    expect(matchesSecret(overlap, newSecret)).toBe(true);
    // Retiring the previous value during the coordinated window rejects the old signature.
    expect(matchesSecret([newSecret], oldSecret)).toBe(false);
    // Emergency revocation removes the previous version without waiting for expiry.
    expect(matchesSecret([newSecret], oldSecret)).toBe(false);

    const data = '1700000000000|203.0.113.10';
    const oldSignature = createHmac('sha256', oldSecret).update(data).digest('hex');
    const newSignature = createHmac('sha256', newSecret).update(data).digest('hex');
    expect(verifyHmac(overlap, data, oldSignature)).toBe(true);
    expect(verifyHmac(overlap, data, newSignature)).toBe(true);
    expect(verifyHmac([newSecret], data, oldSignature)).toBe(false);
    expect(verifyHmac([newSecret], data, newSignature)).toBe(true);
    expect(verifyHmac([newSecret], data, 'not-hex')).toBe(false);
  });
});
