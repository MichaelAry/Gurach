import { describe, expect, it } from 'vitest';
import { scrypt } from 'node:crypto';
import { PasswordService } from './password.service.js';

describe('real scrypt policy', () => {
  it('accepts eight-character passwords for hashing and login and rejects seven', async () => {
    const service = new PasswordService();
    await expect(service.hash('1234567')).rejects.toThrow();
    const hash = await service.hash('12345678');
    expect(await service.verify('12345678', hash)).toBe(true);
    expect(await service.verify('1234567', hash)).toBe(false);
  });

  it('upgrades legacy scrypt parameters while keeping old records verifiable', async () => {
    const service = new PasswordService();
    const password = 'legacy compatible password';
    const salt = Buffer.from('0102030405060708090a0b0c0d0e0f10', 'hex');
    const legacy = await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => error ? reject(error) : resolve(key));
    });
    const stored = { algorithm: 'scrypt', version: 1, N: 16384, r: 8, p: 1, salt: salt.toString('hex'), hash: legacy.toString('hex') };
    expect(await service.verify(password, stored)).toBe(true);
    expect(service.needsRehash(stored)).toBe(true);
    expect(await service.verify('another long password', stored)).toBe(false);
    const current = await service.hash(password);
    expect(service.needsRehash(current)).toBe(false);
    expect(await service.verify(password, { ...stored, N: 8192 })).toBe(false);
  }, 15_000);

  it('salts hashes, verifies safely and rejects overload', async () => {
    const service = new PasswordService();
    const password = ' a long Unicode password 🔑 ';
    const first = service.hash(password);
    const second = service.hash(password);
    await expect(service.hash(password)).rejects.toThrow('busy');
    const [a, b] = await Promise.all([first, second]);
    expect(a.salt).not.toBe(b.salt);
    expect(await service.verify(password, a)).toBe(true);
    expect(await service.verify('a different long password', a)).toBe(false);
    expect(await service.verify(password, { ...a, N: 1 })).toBe(false);
    expect(await service.verify(password, { ...a, hash: 'invalid' })).toBe(false);
    expect(await service.dummyVerify(password)).toBe(false);
    expect(() => service.validate('short')).toThrow();
    expect(() => service.validate('🔑'.repeat(128))).not.toThrow();
    expect(() => service.validate('🔑'.repeat(129))).toThrow();
  }, 15_000);
});
