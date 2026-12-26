import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { getConnectionToken } from '@nestjs/mongoose';
import type { INestApplication } from '@nestjs/common';
import { ObjectId, type Db } from 'mongodb';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppModule } from '../src/app.module.js';
import { env } from '../src/common/env.js';
import { assertIsolatedTestDatabase } from '../src/common/test-database.js';
import { fieldEncryption } from '../src/common/field-encryption-config.js';
import { SessionService } from '../src/auth/session.service.js';
import { PasswordService } from '../src/auth/password.service.js';
import { AccountService } from '../src/account/account.service.js';
import { migratePersonalFields, verifyPersonalFields } from '../src/scripts/field-encryption-migrate.js';

assertIsolatedTestDatabase(new URL(process.env.MONGODB_URI!).pathname.slice(1));

const tempDirs: string[] = [];
const originalEnv = {
  fieldEncryption: env.fieldEncryption,
  recovery: env.recovery,
};
let app: INestApplication;
let db: Db;
let keyringDir: string;
let keyringFile: string;
let fullKeyringFile: string;
let sessions: SessionService;
let accounts: AccountService;
const userId = new ObjectId();
const legacyUserId = new ObjectId();
const trackId = new ObjectId();
const username = `field_${randomBytes(6).toString('hex')}`;
const legacyUsername = `legacy_${randomBytes(6).toString('hex')}`;
const email = 'private-recovery@example.test';
const password = 'field encryption test password';
const newPassword = 'rotated field test password';
const note = 'Личная заметка: снег в июле';
const mfaSecret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const mfaPendingSecret = 'KBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const legacyNote = 'Legacy plaintext note';
const k1 = randomBytes(32).toString('hex');
const k2 = randomBytes(32).toString('hex');
const deliveries: { email: string; purpose: 'verify' | 'reset'; token: string }[] = [];

function writeKeyring(file: string, ring: unknown): void {
  writeFileSync(file, JSON.stringify(ring), { mode: 0o600 });
  chmodSync(file, 0o600);
}

function useKeyring(file: string): void {
  Object.assign(env, { fieldEncryption: { keyringFile: file, keyringBase64: undefined } });
}

beforeAll(async () => {
  keyringDir = mkdtempSync(path.join(os.tmpdir(), 'gurach-field-e2e-'));
  tempDirs.push(keyringDir);
  chmodSync(keyringDir, 0o700);
  keyringFile = path.join(keyringDir, 'keyring-k1.json');
  fullKeyringFile = path.join(keyringDir, 'keyring-k1-k2.json');
  writeKeyring(keyringFile, { active: 'k1', keys: { k1 } });
  writeKeyring(fullKeyringFile, { active: 'k2', keys: { k1, k2 } });
  useKeyring(keyringFile);
  Object.assign(env, {
    recovery: {
      deliveryUrl: 'https://delivery.example.invalid/recovery',
      secret: 'r'.repeat(40),
      previousSecret: undefined,
      ttlMs: 15 * 60_000,
    },
  });
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? init.body : '{}';
    deliveries.push(JSON.parse(body) as { email: string; purpose: 'verify' | 'reset'; token: string });
    return new Response(null, { status: 204 });
  }));
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = module.createNestApplication();
  await app.init();
  db = app.get(getConnectionToken()).db;
  sessions = app.get(SessionService);
  accounts = app.get(AccountService);
  const passwords = app.get(PasswordService);
  await db.collection('users').insertOne({
    _id: userId,
    username,
    displayName: 'Field encryption',
    role: 'user',
    disabled: false,
    quotaReady: true,
    quotaEntries: [],
    passwordHash: await passwords.hash(password),
  });
  await db.collection('users').insertOne({
    _id: legacyUserId,
    username: legacyUsername,
    displayName: 'Legacy field',
    role: 'user',
    disabled: false,
    quotaReady: true,
    quotaEntries: [],
    passwordHash: await passwords.hash(password),
    recoveryEmail: 'legacy-recovery@example.test',
    recoveryVerifiedAt: new Date(),
    mfaSecret,
    mfaPendingSecret,
  });
  await db.collection('tracks').insertOne({
    _id: trackId,
    name: 'Encrypted-field test track',
    artist: 'Fixture',
    ownerId: legacyUserId,
    lifecycle: 'active',
    audio: 'fixture.mp3',
    listens: 0,
    timestamp: new Date(),
  });
  await db.collection<{ _id: string; note?: string; stamps?: string[] }>('musicfindingentries').insertOne({ _id: `${legacyUserId.toHexString()}:${trackId.toHexString()}`, note: legacyNote, stamps: ['rediscovered'] });
  await db.collection('recoverytokens').insertOne({
    userId: legacyUserId,
    purpose: 'reset',
    email: 'legacy-token@example.test',
    tokenHash: '0'.repeat(64),
    expiresAt: new Date(Date.now() + 60000),
  });
}, 30_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  if (db) {
    await db.collection('users').deleteMany({ username: { $in: [username, legacyUsername] } });
    await db.collection('recoverytokens').deleteMany({ userId: { $in: [userId, legacyUserId] } });
    await db.collection<{ _id: string; note?: string; stamps?: string[] }>('musicfindingentries').deleteMany({ _id: { $in: [`${legacyUserId.toHexString()}:${trackId.toHexString()}`, `${userId.toHexString()}:${trackId.toHexString()}`] } });
    await db.collection('tracks').deleteMany({ _id: trackId });
    await db.collection('sessions').deleteMany({ userId: { $in: [userId, legacyUserId] } });
  }
  await app?.close();
  Object.assign(env, originalEnv);
  fieldEncryption();
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

it('protects recovery email and tokens across channel verification, reset and session revocation', async () => {
  await sessions.requestChannel(
    { id: String(userId), username, displayName: 'Field encryption', role: 'user' },
    email,
    password,
  );
  const verifyDelivery = deliveries.at(-1)!;
  expect(verifyDelivery).toMatchObject({ email, purpose: 'verify' });
  const verifyRecord = await db.collection('recoverytokens').findOne({ userId, purpose: 'verify' });
  expect(String(verifyRecord?.email)).toMatch(/^enc:v1:k1:/);
  expect(JSON.stringify(verifyRecord)).not.toContain(email);
  const rawUser = await db.collection('users').findOne({ _id: userId });
  expect(JSON.stringify(rawUser)).not.toContain(email);

  await sessions.confirmRecovery(verifyDelivery.token);
  const confirmed = await db.collection('users').findOne({ _id: userId });
  expect(String(confirmed?.recoveryEmail)).toMatch(/^enc:v1:k1:/);
  expect(JSON.stringify(confirmed)).not.toContain(email);
  expect(confirmed?.recoveryVerifiedAt).toBeInstanceOf(Date);

  await db.collection('users').updateOne({ _id: userId }, { $set: { recoveryNextAt: new Date(0) } });
  await sessions.requestRecovery(username);
  const resetDelivery = deliveries.at(-1)!;
  expect(resetDelivery).toMatchObject({ email, purpose: 'reset' });
  const resetRecord = await db.collection('recoverytokens').findOne({ userId, purpose: 'reset' });
  expect(String(resetRecord?.email)).toMatch(/^enc:v1:k1:/);
  expect(JSON.stringify(resetRecord)).not.toContain(email);
  await sessions.confirmRecovery(resetDelivery.token, newPassword);
  await expect(sessions.login(username, password)).rejects.toThrow('Invalid credentials');
  const login = await sessions.login(username, newPassword);
  expect(login.user?.username).toBe(username);
  await sessions.logout(login.token!);
}, 30_000);

it('encrypts private music notes, reads legacy plaintext and migrates idempotently', async () => {
  const saved = await accounts.musicFinding(String(userId), String(trackId), { note, stamps: ['safekeeping'] });
  expect(saved).toEqual({ note, stamps: ['safekeeping'] });
  const raw = await db.collection<{ _id: string; note?: string; stamps?: string[] }>('musicfindingentries').findOne({ _id: `${userId.toHexString()}:${trackId.toHexString()}` });
  expect(String(raw?.note)).toMatch(/^enc:v1:k1:/);
  expect(JSON.stringify(raw)).not.toContain(note);
  expect(await accounts.musicFinding(String(userId), String(trackId))).toEqual({ note, stamps: ['safekeeping'] });
  expect(await accounts.musicFinding(String(legacyUserId), String(trackId))).toEqual({ note: legacyNote, stamps: ['rediscovered'] });

  const encryption = fieldEncryption()!;
  const dry = await migratePersonalFields(db, encryption, { apply: false });
  expect(dry.legacy).toBeGreaterThanOrEqual(5);
  expect(dry.applied).toBe(0);
  expect((await db.collection('users').findOne({ _id: legacyUserId }))?.recoveryEmail).toBe('legacy-recovery@example.test');

  const applied = await migratePersonalFields(db, encryption, { apply: true });
  expect(applied.legacy).toBeGreaterThanOrEqual(5);
  expect(applied.applied).toBeGreaterThanOrEqual(5);
  expect(applied.unreadable).toBe(0);
  expect((await verifyPersonalFields(db, encryption)).issueCount).toBe(0);
  const migratedUser = await db.collection('users').findOne({ _id: legacyUserId });
  const migratedToken = await db.collection('recoverytokens').findOne({ userId: legacyUserId, purpose: 'reset' });
  const migratedNote = await db.collection<{ _id: string; note?: string; stamps?: string[] }>('musicfindingentries').findOne({ _id: `${legacyUserId.toHexString()}:${trackId.toHexString()}` });
  expect(String(migratedUser?.recoveryEmail)).toMatch(/^enc:v1:k1:/);
  expect(String(migratedUser?.mfaSecret)).toMatch(/^enc:v1:k1:/);
  expect(String(migratedUser?.mfaPendingSecret)).toMatch(/^enc:v1:k1:/);
  expect(String(migratedToken?.email)).toMatch(/^enc:v1:k1:/);
  expect(String(migratedNote?.note)).toMatch(/^enc:v1:k1:/);
  expect(JSON.stringify({ migratedUser, migratedToken, migratedNote })).not.toContain('legacy-recovery@example.test');
  expect(JSON.stringify({ migratedUser, migratedToken, migratedNote })).not.toContain('legacy-token@example.test');
  expect(JSON.stringify({ migratedUser, migratedToken, migratedNote })).not.toContain(legacyNote);
  expect(JSON.stringify({ migratedUser, migratedToken, migratedNote })).not.toContain(mfaSecret);
  expect(JSON.stringify({ migratedUser, migratedToken, migratedNote })).not.toContain(mfaPendingSecret);

  const repeat = await migratePersonalFields(db, encryption, { apply: true });
  expect(repeat.applied).toBe(0);
  expect(repeat.unreadable).toBe(0);
  expect((await verifyPersonalFields(db, encryption)).issueCount).toBe(0);
}, 30_000);

it('rewraps old data after rotation, fails closed when a key is missing and recovers after restoring the key', async () => {
  const oldCiphertext = String((await db.collection<{ _id: string; note?: string; stamps?: string[] }>('musicfindingentries').findOne({ _id: `${legacyUserId.toHexString()}:${trackId.toHexString()}` }))?.note);
  expect(oldCiphertext).toMatch(/^enc:v1:k1:/);
  useKeyring(fullKeyringFile);
  const rotated = fieldEncryption()!;
  expect(rotated.activeKeyId).toBe('k2');
  expect(rotated.decrypt(oldCiphertext, 'musicfindings.note', `musicfinding:${legacyUserId.toHexString()}:${trackId.toHexString()}`)).toBe(legacyNote);
  expect((await verifyPersonalFields(db, rotated)).issueCount).toBeGreaterThanOrEqual(5);

  const rewrapped = await migratePersonalFields(db, rotated, { apply: true });
  expect(rewrapped.applied).toBeGreaterThanOrEqual(5);
  expect(rewrapped.unreadable).toBe(0);
  expect((await verifyPersonalFields(db, rotated)).issueCount).toBe(0);
  const newCiphertext = String((await db.collection<{ _id: string; note?: string; stamps?: string[] }>('musicfindingentries').findOne({ _id: `${legacyUserId.toHexString()}:${trackId.toHexString()}` }))?.note);
  expect(newCiphertext).toMatch(/^enc:v1:k2:/);
  const rotatedUser = await db.collection('users').findOne({ _id: legacyUserId });
  expect(String(rotatedUser?.mfaSecret)).toMatch(/^enc:v1:k2:/);
  expect(String(rotatedUser?.mfaPendingSecret)).toMatch(/^enc:v1:k2:/);
  expect(JSON.stringify(rotatedUser)).not.toContain(mfaSecret);
  expect(JSON.stringify(rotatedUser)).not.toContain(mfaPendingSecret);

  // Simulate retiring k1 before one old ciphertext was rewrapped.
  await db.collection<{ _id: string; note?: string; stamps?: string[] }>('musicfindingentries').updateOne(
    { _id: `${legacyUserId.toHexString()}:${trackId.toHexString()}` },
    { $set: { note: oldCiphertext } },
  );
  const k2OnlyFile = path.join(keyringDir, 'keyring-k2.json');
  writeKeyring(k2OnlyFile, { active: 'k2', keys: { k2 } });
  useKeyring(k2OnlyFile);
  const broken = fieldEncryption()!;
  const failedRead = await accounts.musicFinding(String(legacyUserId), String(trackId)).then(
    () => 'resolved',
    () => 'rejected',
  );
  expect(failedRead).toBe('rejected');
  expect((await verifyPersonalFields(db, broken)).issueCount).toBe(1);
  const blockedMigration = await migratePersonalFields(db, broken, { apply: true });
  expect(blockedMigration.unreadable).toBe(1);
  expect((await db.collection<{ _id: string; note?: string; stamps?: string[] }>('musicfindingentries').findOne({ _id: `${legacyUserId.toHexString()}:${trackId.toHexString()}` }))?.note).toBe(oldCiphertext);

  // Restoring k1 restores access to the old copy; migration completes and new key becomes active for writes.
  useKeyring(fullKeyringFile);
  const restored = fieldEncryption()!;
  expect(await accounts.musicFinding(String(legacyUserId), String(trackId))).toEqual({ note: legacyNote, stamps: ['rediscovered'] });
  const repaired = await migratePersonalFields(db, restored, { apply: true });
  expect(repaired.unreadable).toBe(0);
  expect((await verifyPersonalFields(db, restored)).issueCount).toBe(0);
  expect((await db.collection<{ _id: string; note?: string; stamps?: string[] }>('musicfindingentries').findOne({ _id: `${legacyUserId.toHexString()}:${trackId.toHexString()}` }))?.note).toMatch(/^enc:v1:k2:/);
  expect(await accounts.musicFinding(String(legacyUserId), String(trackId))).toEqual({ note: legacyNote, stamps: ['rediscovered'] });
}, 30_000);
