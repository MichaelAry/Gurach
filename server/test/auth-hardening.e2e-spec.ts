import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { ObjectId, type Db } from 'mongodb';
import { createHash, randomBytes, scrypt } from 'node:crypto';
import request from 'supertest';
import { ApiErrorFilter } from '../src/common/api-error.filter.js';
import { AppModule } from '../src/app.module.js';
import { assertIsolatedTestDatabase } from '../src/common/test-database.js';
import { SessionService, type Actor } from '../src/auth/session.service.js';
import { PasswordService } from '../src/auth/password.service.js';
import { env } from '../src/common/env.js';
import { fieldEncryption } from '../src/common/field-encryption-config.js';
import { User } from '../src/auth/schemas/user.schema.js';
import { Session } from '../src/auth/schemas/session.schema.js';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { totpCode } from '../src/auth/mfa.service.js';

const uri = process.env.MONGODB_URI!;
assertIsolatedTestDatabase(new URL(uri).pathname.slice(1));
let app: INestApplication;
let db: Db;
let service: SessionService;
const passwords = new PasswordService();
const userIds: ObjectId[] = [];
const trackIds: ObjectId[] = [];
const originalRecovery = env.recovery;
const originalFieldEncryption = { ...env.fieldEncryption };
let keyringDir = '';

async function createUser(role: 'user' | 'admin' = 'user', extra: Record<string, unknown> = {}) {
  const password = 'correct horse battery staple';
  const username = `h_${randomBytes(6).toString('hex')}`;
  const passwordHash = await passwords.hash(password);
  const result = await db.collection('users').insertOne({
    username, displayName: 'Hardening Fixture', role, disabled: false, mfaEnabled: false,
    passwordHash, createdAt: new Date(), updatedAt: new Date(), ...extra,
  });
  userIds.push(result.insertedId);
  return {
    id: result.insertedId, username, password,
    actor: { id: String(result.insertedId), username, displayName: 'Hardening Fixture', role, mfaEnabled: false } as Actor,
  };
}

async function createTrack(ownerId?: ObjectId): Promise<ObjectId> {
  const id = new ObjectId();
  trackIds.push(id);
  await db.collection('tracks').insertOne({
    _id: id, name: `Hardening track ${String(id)}`, lifecycle: 'active', audio: 'fixture.mp3', listens: 0,
    ...(ownerId ? { ownerId } : {}),
  });
  return id;
}

async function enableMfaFor(actor: Actor, password: string, sessionToken: string) {
  const setup = await service.setupMfa(actor, password);
  const step = Math.floor(Date.now() / 30_000);
  const enabled = await service.enableMfa(actor, totpCode(setup.secret, step), sessionToken);
  return { secret: setup.secret, step, recoveryCodes: enabled.recoveryCodes };
}

beforeAll(async () => {
  keyringDir = mkdtempSync(path.join(os.tmpdir(), 'gurach-auth-hardening-'));
  chmodSync(keyringDir, 0o700);
  const keyringFile = path.join(keyringDir, 'keyring.json');
  writeFileSync(keyringFile, JSON.stringify({ active: 'k1', keys: { k1: randomBytes(32).toString('hex') } }), { mode: 0o600 });
  chmodSync(keyringFile, 0o600);
  Object.assign(env, { fieldEncryption: { keyringFile, keyringBase64: undefined } });
  app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
  app.useGlobalFilters(new ApiErrorFilter());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.init();
  db = app.get(getConnectionToken()).db;
  // Direct service instance avoids the shared login-attempt budget required by
  // repeated fixture scenarios; HTTP routes still use the application instance.
  service = new SessionService(app.get(getModelToken(User.name)), app.get(getModelToken(Session.name)), new PasswordService());
}, 30_000);

afterAll(async () => {
  Object.assign(env, { recovery: originalRecovery });
  Object.assign(env, { fieldEncryption: originalFieldEncryption });
  fieldEncryption();
  if (keyringDir) rmSync(keyringDir, { recursive: true, force: true });
  if (db) {
    await db.collection('sessions').deleteMany({ userId: { $in: userIds } });
    await db.collection('recoverytokens').deleteMany({ userId: { $in: userIds } });
    await db.collection('mfa_challenges').deleteMany({ userId: { $in: userIds } });
    await db.collection('auth_confirmations').deleteMany({ userId: { $in: userIds } });
    await db.collection('adminaudit').deleteMany({ actorId: { $in: userIds.map(String) } });
    await db.collection('adminaudit').deleteMany({ targetId: { $in: userIds.map(String) } });
    await db.collection('adminaudit').deleteMany({ targetId: { $in: trackIds.map(String) } });
    await db.collection('trackreports').deleteMany({ trackId: { $in: trackIds } });
    await db.collection('mediaoperations').deleteMany({ trackId: { $in: trackIds } });
    await db.collection('cacheevents').deleteMany({ trackId: { $in: trackIds } });
    await db.collection('tracks').deleteMany({ _id: { $in: trackIds } });
    await db.collection('users').deleteMany({ _id: { $in: userIds } });
  }
  await app?.close();
});

it('keeps legacy accounts usable, upgrades weak scrypt parameters on login and requires enrollment before admin confirmation', async () => {
  const username = `legacy_${randomBytes(6).toString('hex')}`;
  const password = 'legacy account password';
  const salt = randomBytes(16);
  const legacyKey = await new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => error ? reject(error) : resolve(key));
  });
  const legacyHash = { algorithm: 'scrypt', version: 1, N: 16384, r: 8, p: 1, salt: salt.toString('hex'), hash: legacyKey.toString('hex') };
  const inserted = await db.collection('users').insertOne({
    username, displayName: 'Legacy Operator', role: 'admin', disabled: false, passwordHash: legacyHash,
  });
  userIds.push(inserted.insertedId);
  const login = await service.login(username, password);
  expect(login.mfaRequired).toBeUndefined();
  expect(login.token).toBeTypeOf('string');
  expect(login.user).toMatchObject({ username, role: 'admin', mfaEnabled: false });
  const stored = await db.collection('users').findOne({ _id: inserted.insertedId });
  expect(stored?.passwordHash).toMatchObject({ N: 131072, r: 8, p: 1, version: 1 });
  const authenticated = await service.authenticate(login.token!);
  expect(authenticated.user).toMatchObject({ id: String(inserted.insertedId), role: 'admin', mfaEnabled: false });
  const actor = authenticated.user;
  await request(app.getHttpServer()).get('/tracks/reports').auth(login.token!, { type: 'bearer' }).expect(403);
  await request(app.getHttpServer()).get('/auth/admin/audit').auth(login.token!, { type: 'bearer' }).expect(403);
  const foreignTrack = await createTrack(new ObjectId());
  await request(app.getHttpServer()).patch(`/tracks/${String(foreignTrack)}`).auth(login.token!, { type: 'bearer' })
    .send({ name: 'Operator edit without MFA' }).expect(403);
  await expect(service.listAdminAudit(actor)).rejects.toMatchObject({ status: 403 });
  await expect(service.confirmAction(actor, password, '123456', login.token!)).rejects.toMatchObject({ status: 403 });
  await expect(service.confirmAction(actor, 'wrong password', undefined, login.token!)).rejects.toMatchObject({ status: 401 });
}, 20_000);

it('enrolls personal TOTP MFA, revokes older sessions, prevents code replay and consumes recovery codes once', async () => {
  const fixture = await createUser();
  const first = await service.login(fixture.username, fixture.password);
  const second = await service.login(fixture.username, fixture.password);
  const actor = (await service.authenticate(first.token!)).user;
  await expect(service.setupMfa(actor, 'wrong password')).rejects.toMatchObject({ status: 401 });
  const setup = await service.setupMfa(actor, fixture.password);
  expect(setup.secret).toMatch(/^[A-Z2-7]+$/);
  expect(setup.otpauthUri).toContain(`secret=${setup.secret}`);
  await expect(service.enableMfa(actor, '000000', first.token!)).rejects.toMatchObject({ status: 401 });
  const step = Math.floor(Date.now() / 30_000);
  const enabled = await service.enableMfa(actor, totpCode(setup.secret, step), first.token!);
  expect(enabled.mfaEnabled).toBe(true);
  expect(enabled.recoveryCodes).toHaveLength(10);
  expect(await service.authenticate(first.token!)).toMatchObject({ user: { mfaEnabled: true } });
  await expect(service.authenticate(second.token!)).rejects.toThrow('Invalid session');
  const stored = await db.collection('users').findOne({ _id: fixture.id }, { projection: { mfaRecoveryHashes: 1, mfaSecret: 1 } });
  expect(stored?.mfaRecoveryHashes).toHaveLength(10);
  expect(String(stored?.mfaSecret)).toMatch(/^enc:v1:k1:/);
  expect(JSON.stringify(stored)).not.toContain(setup.secret);
  expect(JSON.stringify(stored)).not.toContain(enabled.recoveryCodes[0]!);

  const challenge = await service.login(fixture.username, fixture.password);
  expect(challenge).toMatchObject({ mfaRequired: true, expiresAt: expect.any(String) });
  expect(challenge.token).toBeUndefined();
  expect(challenge.challengeToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
  await expect(service.verifyMfaLogin(challenge.challengeToken!, '111111')).rejects.toMatchObject({ status: 401 });
  await expect(service.verifyMfaLogin(challenge.challengeToken!, totpCode(setup.secret, step))).rejects.toMatchObject({ status: 401 });
  const recoveryLogin = await service.verifyMfaLogin(challenge.challengeToken!, enabled.recoveryCodes[0]!);
  expect(recoveryLogin.token).toBeTypeOf('string');
  expect(recoveryLogin.user).toMatchObject({ mfaEnabled: true });
  await expect(service.verifyMfaLogin(challenge.challengeToken!, enabled.recoveryCodes[1]!)).rejects.toMatchObject({ status: 401 });
  const reused = await service.login(fixture.username, fixture.password);
  await expect(service.verifyMfaLogin(reused.challengeToken!, enabled.recoveryCodes[0]!)).rejects.toMatchObject({ status: 401 });
  const nextTotp = totpCode(setup.secret, step + 1);
  const totpLogin = await service.verifyMfaLogin(reused.challengeToken!, nextTotp);
  expect(totpLogin.mfaRequired).toBeUndefined();
  expect(totpLogin.token).toBeTypeOf('string');
  const replay = await service.login(fixture.username, fixture.password);
  await expect(service.verifyMfaLogin(replay.challengeToken!, nextTotp)).rejects.toMatchObject({ status: 401 });

  // A challenge with five failed attempts is discarded before the brute-force window grows.
  const brute = await createUser();
  const bruteInitial = await service.login(brute.username, brute.password);
  const bruteActor = (await service.authenticate(bruteInitial.token!)).user;
  const bruteMfa = await enableMfaFor(bruteActor, brute.password, bruteInitial.token!);
  const exhausted = await service.login(brute.username, brute.password);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await expect(service.verifyMfaLogin(exhausted.challengeToken!, '123456')).rejects.toMatchObject({ status: 401 });
  }
  const fresh = await service.login(brute.username, brute.password);
  await expect(service.verifyMfaLogin(fresh.challengeToken!, bruteMfa.recoveryCodes[0]!)).resolves.toMatchObject({ user: { mfaEnabled: true } });
  await expect(service.verifyMfaLogin(exhausted.challengeToken!, bruteMfa.recoveryCodes[1]!)).rejects.toMatchObject({ status: 401 });
}, 30_000);

it('lists and revokes devices, signs out everywhere, and signs out all sessions on password change', async () => {
  const fixture = await createUser();
  const first = await service.login(fixture.username, fixture.password);
  const second = await service.login(fixture.username, fixture.password);
  const actor = (await service.authenticate(first.token!)).user;
  const sessions = await service.listSessions(actor, first.token!);
  expect(sessions).toHaveLength(2);
  expect(sessions.filter((session) => session.current)).toHaveLength(1);
  const other = sessions.find((session) => !session.current)!;
  await service.revokeSession(actor, other.id);
  await expect(service.authenticate(second.token!)).rejects.toThrow('Invalid session');
  await expect(service.authenticate(first.token!)).resolves.toMatchObject({ user: { id: fixture.actor.id } });
  await expect(service.revokeSession(actor, 'invalid')).rejects.toMatchObject({ status: 400 });
  await service.logoutAll(actor, 'hardening-request');
  await expect(service.authenticate(first.token!)).rejects.toThrow('Invalid session');
  const third = await service.login(fixture.username, fixture.password);
  const actorThird = (await service.authenticate(third.token!)).user;
  await expect(service.changePassword(actorThird, 'wrong password', 'a new sufficiently long password')).rejects.toMatchObject({ status: 401 });
  await service.changePassword(actorThird, fixture.password, 'a new sufficiently long password');
  await expect(service.authenticate(third.token!)).rejects.toThrow('Invalid session');
  await expect(service.login(fixture.username, fixture.password)).rejects.toMatchObject({ status: 401 });
  const changed = await service.login(fixture.username, 'a new sufficiently long password');
  expect(changed.token).toBeTypeOf('string');
  const audit = await service.listAdminAudit({ ...fixture.actor, role: 'admin', mfaEnabled: true });
  const actions = audit.filter((entry) => entry.actorId === fixture.actor.id).map((entry) => entry.action);
  expect(actions).toContain('auth.sessions_revoked_all');
  expect(actions).toContain('auth.session_revoked');
  expect(actions).toContain('auth.password_changed');
  expect(JSON.stringify(audit)).not.toMatch(/correct horse|a new sufficiently|tokenHash|mfaSecret/);
}, 30_000);

it('requires fresh MFA-confirmed step-up for administrative moderation and records a private audit trail', async () => {
  const adminFixture = await createUser('admin');
  const ownerFixture = await createUser('user');
  const first = await service.login(adminFixture.username, adminFixture.password);
  const adminActor = (await service.authenticate(first.token!)).user;
  const mfa = await enableMfaFor(adminActor, adminFixture.password, first.token!);
  const challenged = await service.login(adminFixture.username, adminFixture.password);
  const verified = await service.verifyMfaLogin(challenged.challengeToken!, mfa.recoveryCodes[0]!);
  const adminToken = verified.token!;
  const admin = verified.user!;
  const trackOne = await createTrack(ownerFixture.id);
  const trackTwo = await createTrack(ownerFixture.id);

  await request(app.getHttpServer()).post(`/tracks/${String(trackOne)}/unpublish`).auth(adminToken, { type: 'bearer' }).send({ reason: 'Hidden abuse' }).expect(403);
  await request(app.getHttpServer()).delete(`/tracks/${String(trackOne)}`).auth(adminToken, { type: 'bearer' }).expect(403);
  expect((await db.collection('tracks').findOne({ _id: trackOne }))?.lifecycle).toBe('active');

  const confirmationOne = await service.confirmAction(admin, adminFixture.password, mfa.recoveryCodes[1]!, adminToken);
  await request(app.getHttpServer()).post(`/tracks/${String(trackOne)}/unpublish`)
    .set('x-gurach-confirm', confirmationOne.confirmationToken)
    .auth(adminToken, { type: 'bearer' }).send({ reason: 'Hidden abuse' }).expect(202);
  expect((await db.collection('tracks').findOne({ _id: trackOne }))?.lifecycle).toBe('deleting');
  await request(app.getHttpServer()).post(`/tracks/${String(trackTwo)}/unpublish`)
    .set('x-gurach-confirm', confirmationOne.confirmationToken)
    .auth(adminToken, { type: 'bearer' }).send({ reason: 'Reused token' }).expect(403);
  expect((await db.collection('tracks').findOne({ _id: trackTwo }))?.lifecycle).toBe('active');

  const httpConfirm = await request(app.getHttpServer()).post('/auth/confirm')
    .auth(adminToken, { type: 'bearer' }).send({ password: adminFixture.password, code: mfa.recoveryCodes[2] })
    .expect(200);
  expect(httpConfirm.body.confirmationToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
  await request(app.getHttpServer()).delete(`/tracks/${String(trackTwo)}`)
    .set('x-gurach-confirm', httpConfirm.body.confirmationToken)
    .auth(adminToken, { type: 'bearer' }).expect(202);
  expect((await db.collection('tracks').findOne({ _id: trackTwo }))?.lifecycle).toBe('deleting');

  await request(app.getHttpServer()).get('/tracks/reports').auth(adminToken, { type: 'bearer' }).expect(200);
  const auditResponse = await request(app.getHttpServer()).get('/auth/admin/audit').auth(adminToken, { type: 'bearer' }).expect(200);
  expect(auditResponse.body).toEqual(expect.arrayContaining([
    expect.objectContaining({ action: 'track.unpublish', actorId: admin.id, targetType: 'track', targetId: String(trackOne), reason: 'Hidden abuse' }),
    expect.objectContaining({ action: 'track.delete_admin', actorId: admin.id, targetType: 'track', targetId: String(trackTwo) }),
  ]));
  expect(JSON.stringify(auditResponse.body)).not.toMatch(/confirmationToken|mfaSecret|passwordHash|correct horse/);
  const ownerLogin = await service.login(ownerFixture.username, ownerFixture.password);
  await request(app.getHttpServer()).get('/auth/admin/audit').auth(ownerLogin.token!, { type: 'bearer' }).expect(403);
  await expect(service.listAdminAudit({ ...ownerFixture.actor, role: 'user' })).rejects.toMatchObject({ status: 403 });
}, 30_000);

it('reports recovery failures without revealing accounts, stores only hashes and consumes tokens once', async () => {
  const deliveries: Array<{ url: string; body: Record<string, unknown> }> = [];
  let failNext = false;
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const rawBody = typeof init?.body === 'string' ? init.body : '';
    deliveries.push({ url, body: JSON.parse(rawBody) as Record<string, unknown> });
    if (failNext) { failNext = false; return new Response('delivery failed', { status: 500 }); }
    return new Response(null, { status: 204 });
  });
  try {
    Object.assign(env, { recovery: { deliveryUrl: 'https://delivery.invalid/recovery', secret: 's'.repeat(32), previousSecret: undefined, ttlMs: 15 * 60_000 } });
    const fixture = await createUser('user', { recoveryEmail: 'fixture@example.invalid', recoveryVerifiedAt: new Date() });
    const disabled = await createUser('user', { disabled: true, recoveryEmail: 'disabled@example.invalid', recoveryVerifiedAt: new Date() });
    const oldSession = await service.login(fixture.username, fixture.password);
    const unconfirmed = await createUser('user', { recoveryEmail: 'pending@example.invalid' });
    const unknown = await request(app.getHttpServer()).post('/auth/recovery/request').send({ username: 'missing_fixture' }).expect(200);
    const disabledResponse = await request(app.getHttpServer()).post('/auth/recovery/request').send({ username: disabled.username }).expect(200);
    expect(unknown.body).toEqual(disabledResponse.body);
    expect(deliveries).toHaveLength(0);
    failNext = true;
    const failed = await request(app.getHttpServer()).post('/auth/recovery/request').send({ username: fixture.username }).expect(200);
    expect(failed.body).toEqual(unknown.body);
    expect(deliveries).toHaveLength(1);
    expect(await db.collection('recoverytokens').countDocuments({ userId: fixture.id })).toBe(0);
    expect(await db.collection('recoverytokens').countDocuments({ userId: unconfirmed.id })).toBe(0);

    await db.collection('users').updateOne({ _id: fixture.id }, { $unset: { recoveryNextAt: 1 } });
    await service.requestRecovery(fixture.username);
    expect(deliveries).toHaveLength(2);
    const delivered = deliveries[1]!;
    expect(delivered.url).toBe('https://delivery.invalid/recovery');
    expect(delivered.body).toMatchObject({ email: 'fixture@example.invalid', purpose: 'reset', expiresInSeconds: 900 });
    expect(delivered.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const token = String(delivered.body.token);
    const stored = await db.collection('recoverytokens').findOne({ userId: fixture.id });
    expect(stored?.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(JSON.stringify(stored)).not.toContain(token);
    await expect(service.authenticate(oldSession.token!)).resolves.toMatchObject({ user: { id: fixture.actor.id } });
    await service.confirmRecovery(token, 'recovered password long');
    await expect(service.authenticate(oldSession.token!)).rejects.toThrow('Invalid session');
    await expect(service.confirmRecovery(token, 'another recovered password')).rejects.toMatchObject({ status: 400 });
    const relogin = await service.login(fixture.username, 'recovered password long');
    expect(relogin.token).toBeTypeOf('string');

    await db.collection('users').updateOne({ _id: fixture.id }, { $unset: { recoveryNextAt: 1 } });
    await service.requestChannel(relogin.user!, 'new@example.invalid', 'recovered password long');
    expect(deliveries).toHaveLength(3);
    const verifyBody = deliveries[2]!.body;
    expect(verifyBody).toMatchObject({ email: 'new@example.invalid', purpose: 'verify' });
    const verifyToken = String(verifyBody.token);
    await service.confirmRecovery(verifyToken);
    await expect(service.confirmRecovery(verifyToken)).rejects.toMatchObject({ status: 400 });
    const channelDoc = await db.collection('users').findOne({ _id: fixture.id }, { projection: { recoveryEmail: 1, recoveryVerifiedAt: 1 } });
    expect(String(channelDoc?.recoveryEmail)).toMatch(/^enc:v1:k1:/);
    expect(JSON.stringify(channelDoc)).not.toContain('new@example.invalid');
    expect(channelDoc?.recoveryVerifiedAt).toBeInstanceOf(Date);
    await expect(service.authenticate(relogin.token!)).rejects.toThrow('Invalid session');
  } finally {
    fetchMock.mockRestore();
    Object.assign(env, { recovery: originalRecovery });
  }
}, 30_000);

it('returns an MFA challenge from HTTP login, installs the session only after verification and signs out everywhere', async () => {
  const fixture = await createUser();
  const initial = await service.login(fixture.username, fixture.password);
  const actor = (await service.authenticate(initial.token!)).user;
  const mfa = await enableMfaFor(actor, fixture.password, initial.token!);
  const login = await request(app.getHttpServer()).post('/auth/login').send({ username: fixture.username, password: fixture.password }).expect(200);
  expect(login.body).toMatchObject({ mfaRequired: true });
  expect(login.body.token).toBeUndefined();
  expect(login.body.challengeToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const invalid = await request(app.getHttpServer()).post('/auth/mfa/verify').send({ challengeToken: login.body.challengeToken, code: '000000' }).expect(401);
  expect(invalid.body.error.code).toBe('UNAUTHORIZED');
  const verified = await request(app.getHttpServer()).post('/auth/mfa/verify').send({
    challengeToken: login.body.challengeToken, code: mfa.recoveryCodes[0],
  }).expect(200);
  expect(verified.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(verified.body.user).toMatchObject({ id: fixture.actor.id, mfaEnabled: true });
  expect(verified.headers['cache-control']).toBe('private, no-store');
  const me = await request(app.getHttpServer()).get('/auth/me').auth(verified.body.token, { type: 'bearer' }).expect(200);
  expect(me.body.user).toMatchObject({ id: fixture.actor.id, mfaEnabled: true });
  expect(JSON.stringify(me.body)).not.toMatch(/mfaSecret|tokenHash|correct horse/);
  const sessions = await request(app.getHttpServer()).get('/auth/sessions').auth(verified.body.token, { type: 'bearer' }).expect(200);
  expect(sessions.body.sessions).toEqual(expect.arrayContaining([expect.objectContaining({ current: true })]));
  await request(app.getHttpServer()).post('/auth/logout-all').auth(verified.body.token, { type: 'bearer' }).expect(204);
  await request(app.getHttpServer()).get('/auth/me').auth(verified.body.token, { type: 'bearer' }).expect(401);
  expect(await db.collection('sessions').countDocuments({ userId: fixture.id, revokedAt: null })).toBe(0);
}, 20_000);

it('revokes sessions and clears MFA when an operator updates credentials explicitly', async () => {
  const { provisionAccount } = await import('../src/auth/provision.service.js');
  const fixture = await createUser('admin');
  const connection = app.get(getConnectionToken());
  const initial = await service.login(fixture.username, fixture.password);
  const actor = (await service.authenticate(initial.token!)).user;
  await enableMfaFor(actor, fixture.password, initial.token!);
  const changed = await provisionAccount(connection, {
    username: fixture.username, displayName: 'Updated Operator', role: 'admin',
    password: 'updated provisioning password', update: true,
  });
  expect(changed).toMatchObject({ id: fixture.actor.id, operation: 'updated' });
  await expect(service.authenticate(initial.token!)).rejects.toThrow('Invalid session');
  const refreshed = await db.collection('users').findOne({ _id: fixture.id }, { projection: { mfaEnabled: 1, mfaSecret: 1, mfaRecoveryHashes: 1 } });
  expect(refreshed?.mfaEnabled).toBe(false);
  expect(refreshed?.mfaSecret).toBeUndefined();
  expect(refreshed?.mfaRecoveryHashes).toBeUndefined();
  const relogin = await service.login(fixture.username, 'updated provisioning password');
  expect(relogin.mfaRequired).toBeUndefined();
  expect(relogin.user).toMatchObject({ displayName: 'Updated Operator', role: 'admin', mfaEnabled: false });
  expect(await db.collection('adminaudit').countDocuments({ actorRole: 'system', targetId: fixture.actor.id })).toBeGreaterThan(0);
}, 20_000);
