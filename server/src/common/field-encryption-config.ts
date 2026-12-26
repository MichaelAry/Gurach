import { env } from './env.js';
import {
  FieldEncryption,
  loadFieldKeyringBase64,
  loadFieldKeyringFile,
  type FieldKeyring,
} from './field-encryption.js';

let cachedSource = '';
let cachedEncryption: FieldEncryption | null | undefined;

function sourceKey(): string {
  const config = env.fieldEncryption;
  if (config.keyringFile) return `file:${config.keyringFile}`;
  if (config.keyringBase64) return `base64:${config.keyringBase64}`;
  return '';
}

function loadCurrent(): FieldEncryption | null {
  const config = env.fieldEncryption;
  let ring: FieldKeyring | null = null;
  if (config.keyringFile) ring = loadFieldKeyringFile(config.keyringFile);
  else if (config.keyringBase64) ring = loadFieldKeyringBase64(config.keyringBase64);
  return ring ? new FieldEncryption(ring) : null;
}

/** Reads the configured keyring once per source; rotation takes effect after restart. */
export function fieldEncryption(): FieldEncryption | null {
  const source = sourceKey();
  if (cachedEncryption === undefined || cachedSource !== source) {
    cachedSource = source;
    cachedEncryption = loadCurrent();
  }
  return cachedEncryption;
}

export function personalFieldContexts() {
  return {
    recoveryEmail: (userId: string) => `user:${userId}`,
    recoveryTokenEmail: (userId: string, purpose: 'verify' | 'reset') => `user:${userId}:${purpose}`,
    musicFindingNote: (key: string) => `musicfinding:${key}`,
    mfaSecret: (userId: string) => `user:${userId}`,
    mfaPendingSecret: (userId: string) => `user:${userId}`,
  } as const;
}

export function protectPersonalField(value: string, purpose: string, context: string): string {
  if (!value) return value;
  const encryption = fieldEncryption();
  return encryption ? encryption.encrypt(value, purpose, context) : value;
}

export function unprotectPersonalField(value: string, purpose: string, context: string): string {
  if (!value) return value;
  const encryption = fieldEncryption();
  return encryption ? encryption.decrypt(value, purpose, context) : value;
}
