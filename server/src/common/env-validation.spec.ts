import { describe, expect, it } from 'vitest';
import {
  parseCorsOrigins,
  parseSafeInteger,
  redactSecrets,
  validateCorsOrigin,
  validateHttpUrl,
  validateMongoUri,
  validateOrigin,
  validateOriginList,
} from './env-validation.js';

describe('environment validators', () => {
  it('accepts exact HTTP(S) origins and rejects paths, credentials and wildcards', () => {
    expect(validateOrigin('CORS_ORIGINS', 'http://127.0.0.1:3000')).toBe('http://127.0.0.1:3000');
    expect(validateOrigin('APP_ORIGIN', 'https://app.example.test')).toBe('https://app.example.test');
    for (const value of ['http://localhost:3000/', 'http://localhost:3000/path', 'https://user:secret@app.test', '*', 'ws://app.test']) {
      expect(() => validateOrigin('APP_ORIGIN', value)).toThrow();
    }
    expect(() => validateOriginList('CORS_ORIGINS', [])).toThrow(/at least one/);
    expect(() => validateOriginList('CORS_ORIGINS', ['http://127.0.0.1:3000', 'http://127.0.0.1:3000'])).toThrow(/duplicate/);
  });

  it('accepts safe positive integer values and defaults', () => {
    expect(parseSafeInteger('PORT', undefined, 5000, 1, 65535)).toBe(5000);
    expect(parseSafeInteger('PORT', '65535', 5000, 1, 65535)).toBe(65535);
  });

  it.each(['0', '-1', '1.5', '9007199254740992', '65536'])('rejects invalid integer %s', (value) => {
    expect(() => parseSafeInteger('PORT', value, 5000, 1, 65535)).toThrow();
  });

  it('validates HTTP(S) base URLs without exposing rejected input', () => {
    expect(validateHttpUrl('API_URL', 'https://api.example.test/base/').hostname).toBe('api.example.test');
    expect(() => validateHttpUrl('API_URL', 'ftp://user:private@example.test')).toThrow(/HTTP\(S\)/);
    expect(() => validateHttpUrl('API_URL', 'https://user:private@example.test')).toThrow(/HTTP\(S\)/);
  });

  it('accepts MongoDB schemes and rejects other URI schemes', () => {
    expect(validateMongoUri('MONGODB_URI', 'mongodb://user:secret@localhost:27017/gurach')).toContain('mongodb://');
    expect(validateMongoUri('MONGODB_URI', 'mongodb+srv://cluster.example.test/gurach')).toContain('mongodb+srv://');
    expect(validateMongoUri('MONGODB_URI', 'mongodb://app:pw@db1.example.test:27017,db2.example.test:27017/gurach?replicaSet=rs0&authSource=gurach')).toContain('db2.example.test');
    expect(() => validateMongoUri('MONGODB_URI', 'http://user:secret@localhost')).toThrow(/MongoDB URI/);
    expect(() => validateMongoUri('MONGODB_URI', 'mongodb://user:secret@host1:99999/db')).toThrow(/MongoDB URI/);
    expect(() => validateMongoUri('MONGODB_URI', 'mongodb+srv://host1:27017/db')).toThrow(/MongoDB URI/);
    expect(() => validateMongoUri('MONGODB_URI', 'mongodb://host1, /db')).toThrow(/MongoDB URI/);
  });

  it('requires exact HTTP(S) CORS origins and rejects wildcards or paths', () => {
    expect(parseCorsOrigins('CORS_ORIGINS', 'https://app.example, https://app.example', [])).toEqual(['https://app.example']);
    expect(parseCorsOrigins('CORS_ORIGINS', undefined, ['http://localhost:3000'])).toEqual(['http://localhost:3000']);
    for (const invalid of ['*', 'https://app.example/', 'https://app.example/path', 'https://user:pass@app.example', 'ftp://app.example', 'app.example', '']) {
      expect(() => validateCorsOrigin('CORS_ORIGINS', invalid)).toThrow(/exact HTTP\(S\) origins/);
    }
    expect(() => parseCorsOrigins('CORS_ORIGINS', ' , ', [])).toThrow(/at least one exact origin/);
  });

  it('redacts Mongo credentials, password-like values and shared playlist tokens', () => {
    const token = 't'.repeat(43);
    const message = redactSecrets(`failed mongodb://user:secret@db:27017/gurach password=another-secret GET /api/playlists/shared/${token}?token=${token}`);
    expect(message).not.toContain('secret');
    expect(message).not.toContain(token);
    expect(message).toContain('[REDACTED]');
    expect(message).toContain('[REDACTED_LINK_TOKEN]');
  });

  it('redacts authorization, cookies, shared tokens, recovery addresses and JSON fields', () => {
    const token = 't'.repeat(43);
    const samples = [
      `Authorization: Bearer ${token}`,
      `Cookie: gurach_session=${token}; theme=dark`,
      `Set-Cookie: __Host-gurach_session=${token}; Path=/; HttpOnly; Secure`,
      `x-gurach-cache-secret: ${token}`,
      `x-gurach-boundary: 1700000000000|203.0.113.10|${'a'.repeat(64)}`,
      `https://app.example/playlists/shared/${token}?token=${token}&email=person%40example.test`,
      `{"password":"p@ssw0rd","authorization":"Bearer ${token}","recoveryEmail":"person@example.test"}`,
      `recovery delivery failed for person@example.test at https://mail.example/recovery?token=${token}`,
    ];
    for (const sample of samples) {
      const redacted = redactSecrets(sample);
      expect(redacted).not.toContain(token);
      expect(redacted).not.toContain('p@ssw0rd');
      expect(redacted).not.toContain('person@example.test');
      expect(redacted).not.toContain('person%40example.test');
    }
    expect(redactSecrets(`Authorization: Bearer ${token}`)).toContain('[REDACTED]');
  });
});
