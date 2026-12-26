import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { secretInventoryEntry, type ServiceRole } from './secret-inventory.js';

export const SHARED_SECRET_PATTERN = /^[A-Za-z0-9._~-]{32,256}$/;
const MAX_SECRET_BYTES = 4096;

export interface PrivateFileInfo {
  path: string;
  size: number;
}

/** Validates a private regular file without following symlinks. */
export function assertPrivateSecretFile(name: string, filePath: string): PrivateFileInfo {
  if (!filePath.startsWith('/')) throw new Error(`${name} file path must be absolute`);
  let stats;
  try {
    stats = lstatSync(filePath);
  } catch {
    throw new Error(`${name} file is unavailable`);
  }
  if (!stats.isFile() || stats.isSymbolicLink()) throw new Error(`${name} must be a regular file, not a symlink`);
  if (typeof process.getuid === 'function' && stats.uid !== process.getuid()) {
    throw new Error(`${name} file must be owned by the service user`);
  }
  if ((stats.mode & 0o077) !== 0) throw new Error(`${name} file must not be accessible to group or other users`);
  if (stats.size === 0 || stats.size > MAX_SECRET_BYTES) throw new Error(`${name} file has an invalid size`);
  return { path: filePath, size: stats.size };
}

/**
 * Reads a registered secret from either NAME (environment) or NAME_FILE
 * (private file). The role must be declared as a reader in the inventory.
 * NAME_PREVIOUS / NAME_PREVIOUS_FILE forms the bounded rotation window.
 */
export function loadSecretValue(envName: string, role: ServiceRole = 'api'): string | undefined {
  const entry = secretInventoryEntry(envName);
  if (!entry.readers.includes(role)) throw new Error(`Secret ${entry.env} is not available to role ${role}`);
  const direct = process.env[envName]?.trim();
  const filePath = process.env[`${envName}_FILE`]?.trim();
  if (direct && filePath) throw new Error(`${envName} and ${envName}_FILE cannot both be set`);
  if (!direct && !filePath) return undefined;
  if (filePath) {
    assertPrivateSecretFile(envName, filePath);
    const value = readFileSync(filePath, 'utf8').trim();
    if (!value) throw new Error(`${envName} file is empty`);
    return value;
  }
  return direct;
}

/** Returns [current, previous?] and refuses a previous-only configuration. */
export function loadSecretRing(envName: string, role: ServiceRole = 'api'): string[] {
  const current = loadSecretValue(envName, role);
  const previous = loadSecretValue(`${envName}_PREVIOUS`, role);
  if (previous && !current) throw new Error(`${envName}_PREVIOUS requires a current ${envName}`);
  return [current, previous].filter((value): value is string => Boolean(value));
}

export function validateSharedSecretRing(envName: string, values: readonly string[]): string[] {
  for (const value of values) {
    if (!SHARED_SECRET_PATTERN.test(value)) {
      throw new Error(`${envName} must contain 32–256 URL-safe random characters`);
    }
  }
  return [...values];
}

/** Compares every candidate without early exit to avoid leaking which version matched. */
export function matchesSecret(candidates: readonly string[], supplied: string | null | undefined): boolean {
  if (!supplied) return false;
  const suppliedDigest = createHash('sha256').update(supplied, 'utf8').digest();
  let matched = false;
  for (const candidate of candidates) {
    const candidateDigest = createHash('sha256').update(candidate, 'utf8').digest();
    if (timingSafeEqual(candidateDigest, suppliedDigest)) matched = true;
  }
  return matched;
}

export function verifyHmac(candidates: readonly string[], value: string, signatureHex: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(signatureHex)) return false;
  const supplied = Buffer.from(signatureHex, 'hex');
  let matched = false;
  for (const candidate of candidates) {
    const expected = createHmac('sha256', candidate).update(value).digest();
    if (timingSafeEqual(expected, supplied)) matched = true;
  }
  return matched;
}
