import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { assertPrivateSecretFile } from './secrets.js';

const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const PURPOSE = /^[A-Za-z0-9._:-]{1,128}$/;
const HEX_KEY = /^[a-f0-9]{64}$/i;
const BASE64URL_KEY = /^[A-Za-z0-9_-]{43}$/;
const BASE64URL_FIELD = /^[A-Za-z0-9_-]+$/;
const VERSION = 'v1';
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAX_KEYS = 8;
const MAX_KEYRING_BYTES = 4096;

export class FieldEncryptionError extends Error {
  readonly code = 'FIELD_DECRYPTION_FAILED';
  constructor() {
    super('Unable to decrypt protected field');
    this.name = 'FieldEncryptionError';
  }
}

export interface FieldKeyring {
  active: string;
  keys: ReadonlyMap<string, Buffer>;
}

function decodeKey(value: unknown): Buffer {
  if (typeof value !== 'string') throw new Error('Field encryption key must be a string');
  const key = HEX_KEY.test(value)
    ? Buffer.from(value, 'hex')
    : BASE64URL_KEY.test(value)
      ? Buffer.from(value, 'base64url')
      : null;
  if (!key || key.byteLength !== 32) throw new Error('Field encryption keys must encode 32 bytes');
  return key;
}

export function parseFieldKeyring(raw: string): FieldKeyring {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error('Field encryption keyring is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Field encryption keyring must be an object');
  const record = parsed as Record<string, unknown>;
  if (Object.keys(record).some((name) => name !== 'active' && name !== 'keys')) throw new Error('Field encryption keyring has unknown fields');
  if (typeof record.active !== 'string' || !KEY_ID.test(record.active)) throw new Error('Field encryption keyring active key id is invalid');
  if (!record.keys || typeof record.keys !== 'object' || Array.isArray(record.keys)) throw new Error('Field encryption keyring keys must be an object');
  const entries = Object.entries(record.keys as Record<string, unknown>);
  if (entries.length < 1 || entries.length > MAX_KEYS) throw new Error('Field encryption keyring must contain 1 to 8 keys');
  const keys = new Map<string, Buffer>();
  for (const [id, value] of entries) {
    if (!KEY_ID.test(id)) throw new Error('Field encryption key id is invalid');
    keys.set(id, decodeKey(value));
  }
  if (!keys.has(record.active)) throw new Error('Field encryption active key is missing from keyring');
  return { active: record.active, keys };
}

export function loadFieldKeyringFile(filePath: string): FieldKeyring {
  assertPrivateSecretFile('FIELD_ENCRYPTION_KEYRING', filePath);
  const raw = readFileSync(filePath, 'utf8');
  if (Buffer.byteLength(raw, 'utf8') > MAX_KEYRING_BYTES) throw new Error('Field encryption keyring file is too large');
  return parseFieldKeyring(raw);
}

export function loadFieldKeyringBase64(encoded: string): FieldKeyring {
  const value = encoded.trim();
  if (!value || value.length > 5464 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new Error('Field encryption keyring encoding is invalid');
  }
  let raw: string;
  try {
    raw = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(value, 'base64'));
  } catch {
    throw new Error('Field encryption keyring encoding is invalid');
  }
  if (Buffer.byteLength(raw, 'utf8') > MAX_KEYRING_BYTES) throw new Error('Field encryption keyring is too large');
  return parseFieldKeyring(raw);
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function validatePurpose(purpose: string, context: string): void {
  if (!PURPOSE.test(purpose)) throw new Error('Field encryption purpose is invalid');
  if (!context || context.length > 512 || hasControlCharacter(context)) {
    throw new Error('Field encryption context is invalid');
  }
}

function additionalData(version: string, keyId: string, purpose: string, context: string): Buffer {
  return Buffer.from(`gurach-field:${version}:${keyId}:${purpose}:${context}`, 'utf8');
}

export class FieldEncryption {
  private readonly ring: FieldKeyring;

  constructor(ring: FieldKeyring) {
    this.ring = ring;
  }

  get activeKeyId(): string {
    return this.ring.active;
  }

  encrypt(value: string, purpose: string, context: string): string {
    validatePurpose(purpose, context);
    if (value === '') return '';
    const key = this.ring.keys.get(this.ring.active);
    if (!key) throw new FieldEncryptionError();
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(additionalData(VERSION, this.ring.active, purpose, context));
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [
      'enc',
      VERSION,
      this.ring.active,
      iv.toString('base64url'),
      ciphertext.toString('base64url'),
      tag.toString('base64url'),
    ].join(':');
  }

  /** Legacy plaintext values are returned unchanged only for migration reads. */
  decrypt(value: string, purpose: string, context: string): string {
    validatePurpose(purpose, context);
    if (value === '') return '';
    if (!value.startsWith('enc:')) return value;
    const parts = value.split(':');
    if (parts.length !== 6 || parts[0] !== 'enc' || parts[1] !== VERSION || !KEY_ID.test(parts[2])) {
      throw new FieldEncryptionError();
    }
    const [, , keyId, ivEncoded, ciphertextEncoded, tagEncoded] = parts;
    if (!/^[A-Za-z0-9_-]{16}$/.test(ivEncoded) || !BASE64URL_FIELD.test(ciphertextEncoded) || !/^[A-Za-z0-9_-]{22}$/.test(tagEncoded)) {
      throw new FieldEncryptionError();
    }
    const key = this.ring.keys.get(keyId);
    if (!key) throw new FieldEncryptionError();
    const iv = Buffer.from(ivEncoded, 'base64url');
    const ciphertext = Buffer.from(ciphertextEncoded, 'base64url');
    const tag = Buffer.from(tagEncoded, 'base64url');
    if (iv.byteLength !== IV_BYTES || tag.byteLength !== TAG_BYTES) throw new FieldEncryptionError();
    try {
      const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
      decipher.setAAD(additionalData(VERSION, keyId, purpose, context));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    } catch {
      throw new FieldEncryptionError();
    }
  }

  needsRewrap(value: string): boolean {
    if (value === '') return false;
    if (!value.startsWith('enc:')) return true;
    const parts = value.split(':');
    return parts.length !== 6 || parts[0] !== 'enc' || parts[1] !== VERSION || parts[2] !== this.ring.active;
  }

  rewrap(value: string, purpose: string, context: string): string {
    return this.encrypt(this.decrypt(value, purpose, context), purpose, context);
  }
}
