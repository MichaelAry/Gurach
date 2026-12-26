import { env } from '../common/env.js';
import { fieldEncryption } from '../common/field-encryption-config.js';
import { isEmail } from 'class-validator';
import { Types } from 'mongoose';
import {
  BadRequestException, ConflictException, ForbiddenException, HttpException,
  Inject, Injectable, Optional, UnauthorizedException,
} from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, randomBytes } from 'node:crypto';
import type { ClientSession, Model } from 'mongoose';
import type { OnModuleInit } from '@nestjs/common';
import type { PasswordHash } from './password.service.js';
import { PasswordService } from './password.service.js';
import { User, type UserDocument, normalizeUsername } from './schemas/user.schema.js';
import { Session } from './schemas/session.schema.js';
import {
  generateRecoveryCodes, generateTotpSecret, normalizeRecoveryCode, totpUri, verifyTotp,
} from './mfa.service.js';
import { currentRequestId } from '../observability/correlation.js';

export interface Actor {
  id: string; username: string; displayName: string; role: 'user' | 'admin';
  preferredLocale?: 'en' | 'ru'; mfaEnabled?: boolean;
}

export interface LoginResult {
  token?: string;
  user?: Actor;
  expiresAt: string;
  mfaRequired?: boolean;
  challengeToken?: string;
}

export interface AdminAuditEntry {
  id: string;
  at: string;
  action: string;
  actorId?: string;
  actorUsername?: string;
  actorRole?: string;
  targetType?: string;
  targetId?: string;
  reason?: string;
  requestId?: string;
  metadata?: Record<string, unknown>;
}

interface AuditInput {
  action: string;
  actorId?: string;
  actorUsername?: string;
  actorRole?: string;
  targetType?: string;
  targetId?: string;
  reason?: string;
  requestId?: string;
  metadata?: Record<string, unknown>;
}

interface MfaChallengeRecord {
  _id: Types.ObjectId;
  tokenHash: string;
  userId: Types.ObjectId;
  role: 'user' | 'admin';
  expectedRevision: number;
  expiresAt: Date;
  attempts: number;
  createdAt?: Date;
}

const MFA_CHALLENGE_TTL_MS = 5 * 60_000;
const STEP_UP_TTL_MS = 5 * 60_000;
const MFA_PENDING_TTL_MS = 10 * 60_000;

function publicUser(user: UserDocument): Actor {
  return {
    id: String(user._id), username: user.username, displayName: user.displayName, role: user.role,
    mfaEnabled: Boolean(user.mfaEnabled),
    ...(user.preferredLocale ? { preferredLocale: user.preferredLocale } : {}),
  };
}
function tokenHash(token: string): string { return createHash('sha256').update(token).digest('hex'); }
function secretHash(value: string): string { return createHash('sha256').update(value).digest('hex'); }
function validToken(token: unknown): token is string { return typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token); }

@Injectable()
export class SessionService implements OnModuleInit {
  private readonly loginAttempts = new Map<string, { count: number; until: number }>();
  constructor(
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(Session.name) private readonly sessions: Model<Session>,
    private readonly passwords: PasswordService,
    @Optional() @Inject(ThrottlerStorage) private readonly throttlerStorage?: ThrottlerStorage,
  ) {}

  async onModuleInit(): Promise<void> {
    // autoIndex is disabled globally. Complete this before accepting registrations.
    // createIndexes preserves existing indexes and fails startup if duplicates exist.
    await this.users.createIndexes();
    await this.sessions.createIndexes();
    await this.challenges().createIndexes([
      { key: { tokenHash: 1 }, name: 'mfa_challenge_token_unique', unique: true },
      { key: { expiresAt: 1 }, name: 'mfa_challenge_expiry', expireAfterSeconds: 0 },
    ]);
    await this.confirmations().createIndexes([
      { key: { tokenHash: 1 }, name: 'auth_confirmation_token_unique', unique: true },
      { key: { expiresAt: 1 }, name: 'auth_confirmation_expiry', expireAfterSeconds: 0 },
    ]);
  }

  private challenges() { return this.users.db.collection<MfaChallengeRecord>('mfa_challenges'); }
  private confirmations() { return this.users.db.collection('auth_confirmations'); }
  private auditCollection() { return this.users.db.collection('adminaudit'); }

  async recordAudit(input: AuditInput, session?: ClientSession): Promise<void> {
    const { requestId: suppliedRequestId, ...rest } = input;
    const requestId = suppliedRequestId ?? currentRequestId();
    await this.auditCollection().insertOne({
      at: new Date(),
      ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)),
      ...(requestId ? { requestId } : {}),
    }, session ? { session } : {});
  }

  async listAdminAudit(actor: Actor): Promise<AdminAuditEntry[]> {
    if (actor.role !== 'admin') throw new ForbiddenException('Moderator access required');
    if (!actor.mfaEnabled) throw new ForbiddenException('MFA enrollment is required for operator actions');
    const rows = await this.auditCollection().find({}).sort({ at: -1, _id: -1 }).limit(100).toArray();
    return rows.map((row) => ({
      id: String(row._id),
      at: row.at instanceof Date ? row.at.toISOString() : String(row.at),
      action: String(row.action),
      ...(typeof row.actorId === 'string' ? { actorId: row.actorId } : {}),
      ...(typeof row.actorUsername === 'string' ? { actorUsername: row.actorUsername } : {}),
      ...(typeof row.actorRole === 'string' ? { actorRole: row.actorRole } : {}),
      ...(typeof row.targetType === 'string' ? { targetType: row.targetType } : {}),
      ...(typeof row.targetId === 'string' ? { targetId: row.targetId } : {}),
      ...(typeof row.reason === 'string' ? { reason: row.reason } : {}),
      ...(typeof row.requestId === 'string' ? { requestId: row.requestId } : {}),
      ...(row.metadata && typeof row.metadata === 'object' ? { metadata: row.metadata as Record<string, unknown> } : {}),
    }));
  }

  async register(username: string, displayName: string, password: string) {
    let normalized: string;
    try {
      normalized = normalizeUsername(username);
    } catch {
      throw new BadRequestException('Username must contain 3 to 32 ASCII letters, digits or underscores');
    }
    const name = displayName.trim();
    if (!name || name.length > 64) throw new HttpException('Invalid display name', 400);
    this.passwords.validate(password);
    if (!env.publicRegistration) throw new ForbiddenException('Public registration is disabled');
    const passwordHash = await this.passwords.hash(password);
    try {
      const user = await this.users.create({ username: normalized, displayName: name, passwordHash, role: 'user', disabled: false });
      return { id: String(user._id), username: user.username };
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 11000) throw new ConflictException('Username already exists');
      throw error;
    }
  }

  private recoveryTokens() { return this.users.db.collection('recoverytokens'); }

  private protectUserEmail(userId: string, email: string): string {
    const encryption = fieldEncryption();
    return encryption ? encryption.encrypt(email, 'users.recoveryEmail', `user:${userId}`) : email;
  }

  private readUserEmail(userId: string, stored: string): string {
    const encryption = fieldEncryption();
    return encryption ? encryption.decrypt(stored, 'users.recoveryEmail', `user:${userId}`) : stored;
  }

  private protectTokenEmail(userId: string, purpose: 'verify' | 'reset', email: string): string {
    const encryption = fieldEncryption();
    return encryption ? encryption.encrypt(email, 'recoverytokens.email', `user:${userId}:${purpose}`) : email;
  }

  private readTokenEmail(userId: string, purpose: 'verify' | 'reset', stored: string): string {
    const encryption = fieldEncryption();
    return encryption ? encryption.decrypt(stored, 'recoverytokens.email', `user:${userId}:${purpose}`) : stored;
  }

  private protectMfaSecret(userId: string, secret: string, purpose: 'users.mfaSecret' | 'users.mfaPendingSecret'): string {
    const encryption = fieldEncryption();
    return encryption ? encryption.encrypt(secret, purpose, `user:${userId}`) : secret;
  }

  private readMfaSecret(userId: string, stored: string, purpose: 'users.mfaSecret' | 'users.mfaPendingSecret'): string {
    const encryption = fieldEncryption();
    return encryption ? encryption.decrypt(stored, purpose, `user:${userId}`) : stored;
  }

  async requestRecovery(username: string) {
    let normalized: string | undefined;
    try { normalized = normalizeUsername(username); } catch { /* Generic response. */ }
    const user = normalized ? await this.users.findOne({ username: normalized, disabled: false })
      .select('+recoveryEmail +recoveryVerifiedAt').exec() : null;
    if (user?.recoveryEmail && user.recoveryVerifiedAt) {
      let email: string;
      try {
        email = this.readUserEmail(String(user._id), user.recoveryEmail);
      } catch {
        // An unreadable protected address must not produce a delivery attempt or a distinguishable response.
        return;
      }
      await this.deliverRecovery(String(user._id), email, 'reset', undefined, user.recoveryEmail);
    }
  }

  async requestChannel(actor: Actor, email: string, password: string, mfaCode?: string) {
    if (!env.recovery.deliveryUrl || !env.recovery.secret) throw new HttpException('Recovery is not configured', 503);
    if (!isEmail(email) || email.length > 254) throw new BadRequestException('Invalid recovery email');
    const user = await this.users.findById(actor.id).select('+passwordHash').exec();
    if (!user || user.disabled || !await this.passwords.verify(password, user.passwordHash)) throw new UnauthorizedException('Invalid credentials');
    if (user.mfaEnabled) {
      if (!mfaCode) throw new UnauthorizedException('Invalid verification code');
      await this.verifyMfaFactor(String(user._id), mfaCode);
    }
    await this.deliverRecovery(actor.id, email.trim().toLowerCase(), 'verify', user.passwordHash);
  }

  private async deliverRecovery(
    userId: string,
    email: string,
    purpose: 'verify' | 'reset',
    expectedPassword?: PasswordHash,
    expectedStoredEmail?: string,
  ) {
    const url = env.recovery.deliveryUrl;
    const secret = env.recovery.secret;
    if (!url || !secret) return;
    let storedEmail: string;
    try {
      storedEmail = this.protectTokenEmail(userId, purpose, email);
    } catch {
      return;
    }
    const token = randomBytes(32).toString('base64url');
    const hash = tokenHash(token);
    // One bounded request per identity, including across API processes.
    const now = new Date();
    const claimed = await this.users.collection.updateOne({ _id: new Types.ObjectId(userId), disabled: false,
      $or: [{ recoveryNextAt: { $exists: false } }, { recoveryNextAt: { $lte: now } }],
    }, { $set: { recoveryNextAt: new Date(now.getTime() + 60000) } });
    if (!claimed.matchedCount) return;
    try {
      await this.users.db.transaction(async (session) => {
        const fenced = await this.users.collection.updateOne({ _id: new Types.ObjectId(userId), disabled: false,
          ...(expectedPassword ? { passwordHash: expectedPassword }
            : { recoveryEmail: expectedStoredEmail ?? { $exists: true }, recoveryVerifiedAt: { $type: 'date' } }),
        }, { $inc: { sessionWriteRevision: 1 } }, { session });
        if (fenced.matchedCount !== 1) throw new Error('Recovery identity changed');
        await this.recoveryTokens().deleteMany({ userId: new Types.ObjectId(userId), purpose }, { session });
        await this.recoveryTokens().insertOne({ userId: new Types.ObjectId(userId), purpose, email: storedEmail, tokenHash: hash,
          expiresAt: new Date(Date.now() + env.recovery.ttlMs) }, { session });
      });
      const response = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` },
        body: JSON.stringify({ email, purpose, token, expiresInSeconds: env.recovery.ttlMs / 1000 }),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error('Delivery failed');
    } catch {
      // Never disclose delivery state or account existence, nor log raw tokens.
      await this.recoveryTokens().deleteOne({ tokenHash: hash }).catch(() => undefined);
    }
  }

  async confirmRecovery(token: string, password?: string, requestId?: string) {
    if (!validToken(token)) throw new BadRequestException('Invalid or expired recovery token');
    const passwordHash = password === undefined ? undefined : await this.passwords.hash(password);
    let auditUserId: Types.ObjectId | undefined;
    let auditPurpose: 'verify' | 'reset' | undefined;
    await this.users.db.transaction(async (session) => {
      const record = await this.recoveryTokens().findOneAndDelete({ tokenHash: tokenHash(token),
        purpose: passwordHash ? 'reset' : 'verify', expiresAt: { $gt: new Date() } }, { session });
      if (!record) throw new BadRequestException('Invalid or expired recovery token');
      const userId = String(record.userId);
      auditUserId = record.userId as Types.ObjectId;
      auditPurpose = passwordHash ? 'reset' : 'verify';
      const user = await this.users.findOne({ _id: record.userId, disabled: false }).select('+recoveryEmail +recoveryVerifiedAt')
        .session(session).exec();
      if (!user) throw new BadRequestException('Invalid or expired recovery token');
      let tokenEmail: string;
      try {
        tokenEmail = this.readTokenEmail(userId, record.purpose as 'verify' | 'reset', String(record.email ?? ''));
      } catch {
        throw new BadRequestException('Invalid or expired recovery token');
      }
      if (passwordHash) {
        if (!user.recoveryEmail || !user.recoveryVerifiedAt) throw new BadRequestException('Invalid or expired recovery token');
        let currentEmail: string;
        try {
          currentEmail = this.readUserEmail(userId, user.recoveryEmail);
        } catch {
          throw new BadRequestException('Invalid or expired recovery token');
        }
        if (currentEmail !== tokenEmail) throw new BadRequestException('Invalid or expired recovery token');
        const updated = await this.users.collection.updateOne({
          _id: user._id,
          disabled: false,
          recoveryEmail: user.recoveryEmail,
          recoveryVerifiedAt: { $type: 'date' },
        }, { $set: { passwordHash }, $inc: { sessionWriteRevision: 1 } }, { session });
        if (updated.matchedCount !== 1) throw new BadRequestException('Invalid or expired recovery token');
      } else {
        let protectedEmail: string;
        try {
          protectedEmail = this.protectUserEmail(userId, tokenEmail);
        } catch {
          throw new BadRequestException('Invalid or expired recovery token');
        }
        const updated = await this.users.collection.updateOne({ _id: user._id, disabled: false },
          { $set: { recoveryEmail: protectedEmail, recoveryVerifiedAt: new Date() },
            $inc: { sessionWriteRevision: 1 } }, { session });
        if (updated.matchedCount !== 1) throw new BadRequestException('Invalid or expired recovery token');
      }
      await this.sessions.updateMany({ userId: record.userId, revokedAt: null }, { $set: { revokedAt: new Date() } }, { session });
      await this.recoveryTokens().deleteMany({ userId: record.userId }, { session });
      await this.challenges().deleteMany({ userId: record.userId }, { session });
      await this.confirmations().deleteMany({ userId: record.userId }, { session });
    });
    if (auditUserId) {
      await this.recordAudit({
        action: auditPurpose === 'reset' ? 'auth.recovery_reset' : 'auth.recovery_channel_confirmed',
        actorId: String(auditUserId), targetType: 'user', targetId: String(auditUserId), requestId,
      });
    }
  }

  private async verifyMfaFactor(userId: string, code: string): Promise<void> {
    const user = await this.users.findById(userId).select('+mfaSecret +mfaLastStep +mfaRecoveryHashes').exec();
    if (!user || user.disabled || !user.mfaEnabled || !user.mfaSecret) {
      throw new UnauthorizedException('Invalid verification code');
    }
    let secret: string;
    try {
      secret = this.readMfaSecret(userId, user.mfaSecret, 'users.mfaSecret');
    } catch {
      throw new UnauthorizedException('Invalid verification code');
    }
    const trimmed = code.trim();
    if (/^\d{6}$/.test(trimmed)) {
      const verification = verifyTotp(secret, trimmed);
      if (!verification.valid || verification.step === undefined) throw new UnauthorizedException('Invalid verification code');
      const updated = await this.users.updateOne({
        _id: user._id, disabled: false, mfaEnabled: true, mfaSecret: user.mfaSecret,
        $or: [{ mfaLastStep: { $exists: false } }, { mfaLastStep: { $lt: verification.step } }],
      }, { $set: { mfaLastStep: verification.step } }).exec();
      if (updated.modifiedCount !== 1) throw new UnauthorizedException('Invalid verification code');
      return;
    }
    const normalized = normalizeRecoveryCode(trimmed);
    if (!/^[A-F0-9]{16}$/.test(normalized)) throw new UnauthorizedException('Invalid verification code');
    const hash = secretHash(normalized);
    const updated = await this.users.updateOne({
      _id: user._id, disabled: false, mfaEnabled: true, mfaRecoveryHashes: hash,
    }, { $pull: { mfaRecoveryHashes: hash } }).exec();
    if (updated.modifiedCount !== 1) throw new UnauthorizedException('Invalid verification code');
  }

  async login(username: string, password: string): Promise<LoginResult> {
    let normalized: string | undefined;
    try { normalized = normalizeUsername(username); } catch { /* Unknown identity follows the dummy verification path. */ }
    const attemptKey = normalized ?? '__invalid__';
    const now = Date.now();
    let retryAfter = 0;
    if (this.throttlerStorage) {
      // Shared across API replicas; the local map below preserves direct
      // service usage (tests/scripts) when no Nest throttler is injected.
      const record = await this.throttlerStorage.increment(
        `login:${attemptKey}`,
        60_000,
        5,
        0,
        'login-attempts',
      );
      if (record.isBlocked) retryAfter = Math.max(1, Math.ceil(record.timeToBlockExpire || 1));
    } else {
      for (const [key, value] of this.loginAttempts) if (value.until <= now) this.loginAttempts.delete(key);
      const attempt = this.loginAttempts.get(attemptKey);
      if ((attempt?.count ?? 0) >= 5 || (!attempt && this.loginAttempts.size >= 10000)) {
        retryAfter = attempt ? Math.max(1, Math.ceil((attempt.until - now) / 1000)) : 60;
      } else {
        this.loginAttempts.set(attemptKey, { count: (attempt?.count ?? 0) + 1, until: attempt?.until ?? now + 60000 });
      }
    }
    if (retryAfter > 0) {
      const error = new HttpException('Too many login attempts', 429) as HttpException & { retryAfter: number };
      error.retryAfter = retryAfter;
      throw error;
    }
    const user = normalized ? await this.users.findOne({ username: normalized })
      .select('+passwordHash +sessionWriteRevision').exec() : null;
    const verified = user ? await this.passwords.verify(password, user.passwordHash) : await this.passwords.dummyVerify(password);
    if (!user || !verified || user.disabled) throw new UnauthorizedException('Invalid credentials');
    if (user.mfaEnabled) {
      const challengeToken = randomBytes(32).toString('base64url');
      const expiresAt = new Date(Date.now() + MFA_CHALLENGE_TTL_MS);
      await this.challenges().deleteMany({ userId: user._id, expiresAt: { $lte: new Date() } });
      await this.challenges().insertOne({
        _id: new Types.ObjectId(),
        tokenHash: tokenHash(challengeToken), userId: user._id, role: user.role,
        expectedRevision: user.sessionWriteRevision ?? 0, expiresAt, attempts: 0, createdAt: new Date(),
      });
      return { mfaRequired: true, challengeToken, expiresAt: expiresAt.toISOString() };
    }
    const upgradedHash = this.passwords.needsRehash(user.passwordHash) ? await this.passwords.hash(password) : undefined;
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    let identity: Actor | undefined;
    await this.users.db.transaction(async (session) => {
      const current = await this.users.findOneAndUpdate(
        { _id: user._id, disabled: false, passwordHash: user.passwordHash },
        { $inc: { sessionWriteRevision: 1 }, ...(upgradedHash ? { $set: { passwordHash: upgradedHash } } : {}) },
        { session, returnDocument: 'after' },
      ).exec();
      if (!current) throw new UnauthorizedException('Invalid credentials');
      await this.sessions.create([{ userId: current._id, tokenHash: tokenHash(token), expiresAt, revokedAt: null, role: current.role }], { session });
      identity = publicUser(current);
    });
    if (!identity) throw new UnauthorizedException('Invalid credentials');
    return { token, user: identity, expiresAt: expiresAt.toISOString() };
  }

  async verifyMfaLogin(challengeToken: string, code: string, requestId?: string): Promise<LoginResult> {
    if (!validToken(challengeToken) || typeof code !== 'string' || code.length > 64) {
      throw new UnauthorizedException('Invalid verification code');
    }
    const challenges = this.challenges();
    const now = new Date();
    const challenge = await challenges.findOneAndUpdate(
      { tokenHash: tokenHash(challengeToken), expiresAt: { $gt: now }, attempts: { $lt: 5 } },
      { $inc: { attempts: 1 } },
      { returnDocument: 'after' },
    );
    if (!challenge) throw new UnauthorizedException('Invalid or expired verification');
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    let identity: Actor | undefined;
    try {
      await this.users.db.transaction(async (session) => {
        const expectedRevision = challenge.expectedRevision;
        const revisionClause = expectedRevision === 0
          ? { $or: [{ sessionWriteRevision: 0 }, { sessionWriteRevision: { $exists: false } }] }
          : { sessionWriteRevision: expectedRevision };
        const current = await this.users.findOne({
          _id: challenge.userId, disabled: false, mfaEnabled: true, ...revisionClause,
        }).select('+mfaSecret +mfaLastStep +mfaRecoveryHashes +sessionWriteRevision').session(session).exec();
        if (!current || !current.mfaSecret) throw new UnauthorizedException('Invalid verification code');
        let secret: string;
        try {
          secret = this.readMfaSecret(String(current._id), current.mfaSecret, 'users.mfaSecret');
        } catch {
          throw new UnauthorizedException('Invalid verification code');
        }
        const baseFilter = { _id: current._id, disabled: false, mfaEnabled: true };
        const trimmed = code.trim();
        let updated: UserDocument | null;
        if (/^\d{6}$/.test(trimmed)) {
          const verification = verifyTotp(secret, trimmed);
          if (!verification.valid || verification.step === undefined) throw new UnauthorizedException('Invalid verification code');
          updated = await this.users.findOneAndUpdate({
            ...baseFilter, mfaSecret: current.mfaSecret,
            $and: [revisionClause, { $or: [{ mfaLastStep: { $exists: false } }, { mfaLastStep: { $lt: verification.step } }] }],
          }, { $set: { mfaLastStep: verification.step }, $inc: { sessionWriteRevision: 1 } },
          { session, returnDocument: 'after' }).exec();
        } else {
          const normalized = normalizeRecoveryCode(trimmed);
          if (!/^[A-F0-9]{16}$/.test(normalized)) throw new UnauthorizedException('Invalid verification code');
          const hash = secretHash(normalized);
          updated = await this.users.findOneAndUpdate({
            ...baseFilter, ...revisionClause, mfaRecoveryHashes: hash,
          }, { $pull: { mfaRecoveryHashes: hash }, $inc: { sessionWriteRevision: 1 } },
          { session, returnDocument: 'after' }).exec();
        }
        if (!updated) throw new UnauthorizedException('Invalid verification code');
        await this.sessions.create([{ userId: updated._id, tokenHash: tokenHash(token), expiresAt, revokedAt: null, role: updated.role }], { session });
        await challenges.deleteOne({ _id: challenge._id }, { session });
        identity = publicUser(updated);
      });
    } catch (error) {
      if (challenge.attempts >= 5) await challenges.deleteOne({ _id: challenge._id }).catch(() => undefined);
      throw error;
    }
    if (!identity) throw new UnauthorizedException('Invalid verification code');
    await this.recordAudit({
      action: 'auth.mfa_login', actorId: identity.id, actorUsername: identity.username,
      actorRole: identity.role, requestId,
    });
    return { token, user: identity, expiresAt: expiresAt.toISOString() };
  }

  async authenticate(token: string) {
    if (!validToken(token)) throw new UnauthorizedException('Invalid session');
    const session = await this.sessions.findOne({ tokenHash: tokenHash(token), revokedAt: null, expiresAt: { $gt: new Date() } }).exec();
    if (!session) throw new UnauthorizedException('Invalid session');
    const user = await this.users.findOne({ _id: session.userId, disabled: false }).exec();
    if (!user) throw new UnauthorizedException('Invalid session');
    if (session.role && session.role !== user.role) {
      await this.sessions.updateMany({ userId: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } }).exec();
      throw new UnauthorizedException('Invalid session');
    }
    return { user: publicUser(user), expiresAt: session.expiresAt.toISOString() };
  }

  async logout(token: string): Promise<void> {
    if (!validToken(token)) return;
    await this.sessions.updateOne({ tokenHash: tokenHash(token), revokedAt: null }, { $set: { revokedAt: new Date() } }).exec();
  }

  async logoutAll(actor: Actor, requestId?: string): Promise<number> {
    const result = await this.sessions.updateMany(
      { userId: new Types.ObjectId(actor.id), revokedAt: null },
      { $set: { revokedAt: new Date() } },
    ).exec();
    await this.recordAudit({
      action: 'auth.sessions_revoked_all', actorId: actor.id, actorUsername: actor.username,
      actorRole: actor.role, requestId, metadata: { revoked: result.modifiedCount },
    });
    return result.modifiedCount;
  }

  async listSessions(actor: Actor, currentToken: string) {
    const records = await this.sessions.find({
      userId: new Types.ObjectId(actor.id), revokedAt: null, expiresAt: { $gt: new Date() },
    }).select('+tokenHash expiresAt createdAt').sort({ createdAt: -1, _id: -1 }).limit(100).lean().exec() as Array<{
      _id: Types.ObjectId; tokenHash: string; expiresAt: Date; createdAt?: Date;
    }>;
    const currentHash = tokenHash(currentToken);
    return records.map((record) => ({
      id: String(record._id),
      createdAt: (record.createdAt ?? record.expiresAt).toISOString(),
      expiresAt: record.expiresAt.toISOString(),
      current: record.tokenHash === currentHash,
    }));
  }

  async revokeSession(actor: Actor, id: string, requestId?: string): Promise<void> {
    if (!/^[a-f\d]{24}$/i.test(id)) throw new BadRequestException('Invalid session id');
    const result = await this.sessions.updateOne({
      _id: new Types.ObjectId(id), userId: new Types.ObjectId(actor.id), revokedAt: null,
    }, { $set: { revokedAt: new Date() } }).exec();
    if (result.matchedCount !== 1) return;
    await this.recordAudit({
      action: 'auth.session_revoked', actorId: actor.id, actorUsername: actor.username,
      actorRole: actor.role, targetType: 'session', targetId: id, requestId,
    });
  }

  async confirmAction(actor: Actor, password: string, code: string | undefined, sessionToken: string) {
    const user = await this.users.findOne({ _id: new Types.ObjectId(actor.id), disabled: false }).select('+passwordHash').exec();
    if (!user || !await this.passwords.verify(password, user.passwordHash)) throw new UnauthorizedException('Invalid credentials');
    if (user.mfaEnabled) {
      if (!code) throw new UnauthorizedException('Invalid verification code');
      await this.verifyMfaFactor(String(user._id), code);
    }
    if (user.role === 'admin' && !user.mfaEnabled) {
      throw new ForbiddenException('MFA enrollment is required before confirming administrative actions');
    }
    const confirmationToken = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + STEP_UP_TTL_MS);
    await this.confirmations().insertOne({
      tokenHash: tokenHash(confirmationToken),
      userId: user._id,
      sessionTokenHash: tokenHash(sessionToken),
      role: user.role,
      expiresAt,
    });
    return { confirmationToken, expiresAt: expiresAt.toISOString() };
  }

  async consumeConfirmation(token: unknown, actor: Actor, sessionToken: string | undefined, session?: ClientSession): Promise<void> {
    if (!validToken(token) || !sessionToken) throw new ForbiddenException('Fresh confirmation required');
    const filter = {
      tokenHash: tokenHash(token),
      userId: new Types.ObjectId(actor.id),
      sessionTokenHash: tokenHash(sessionToken),
      role: actor.role,
      expiresAt: { $gt: new Date() },
    };
    const consumed = session
      ? await this.confirmations().findOneAndDelete(filter, { session })
      : await this.confirmations().findOneAndDelete(filter);
    if (!consumed) throw new ForbiddenException('Fresh confirmation required');
  }

  async setupMfa(actor: Actor, password: string) {
    const user = await this.users.findById(actor.id).select('+passwordHash').exec();
    if (!user || user.disabled || !await this.passwords.verify(password, user.passwordHash)) throw new UnauthorizedException('Invalid credentials');
    if (user.mfaEnabled) throw new ConflictException('MFA is already enabled');
    const secret = generateTotpSecret();
    const expiresAt = new Date(Date.now() + MFA_PENDING_TTL_MS);
    let pending: string;
    try {
      pending = this.protectMfaSecret(String(user._id), secret, 'users.mfaPendingSecret');
    } catch {
      throw new HttpException('Field encryption is unavailable', 503);
    }
    const updated = await this.users.updateOne({ _id: user._id, disabled: false, mfaEnabled: false }, {
      $set: { mfaPendingSecret: pending, mfaPendingExpiresAt: expiresAt },
    }).exec();
    if (updated.matchedCount !== 1) throw new ConflictException('MFA is already enabled');
    return { secret, otpauthUri: totpUri('Gurach', user.username, secret), expiresAt: expiresAt.toISOString() };
  }

  async enableMfa(actor: Actor, code: string, sessionToken: string) {
    const user = await this.users.findById(actor.id).select('+mfaPendingSecret +mfaPendingExpiresAt').exec();
    if (!user || user.disabled) throw new UnauthorizedException('Invalid session');
    if (user.mfaEnabled) throw new ConflictException('MFA is already enabled');
    if (!user.mfaPendingSecret || !user.mfaPendingExpiresAt || user.mfaPendingExpiresAt <= new Date()) {
      throw new BadRequestException('MFA enrollment expired; start again');
    }
    let pendingSecret: string;
    try {
      pendingSecret = this.readMfaSecret(String(user._id), user.mfaPendingSecret, 'users.mfaPendingSecret');
    } catch {
      throw new BadRequestException('MFA enrollment expired; start again');
    }
    const verification = verifyTotp(pendingSecret, code.trim());
    if (!verification.valid || verification.step === undefined) throw new UnauthorizedException('Invalid verification code');
    const recoveryCodes = generateRecoveryCodes();
    const hashes = recoveryCodes.map((value) => secretHash(normalizeRecoveryCode(value)));
    const storedSecret = this.protectMfaSecret(String(user._id), pendingSecret, 'users.mfaSecret');
    await this.users.db.transaction(async (session) => {
      const updated = await this.users.findOneAndUpdate({
        _id: user._id, disabled: false, mfaEnabled: false, mfaPendingSecret: user.mfaPendingSecret,
      }, {
        $set: {
          mfaEnabled: true, mfaEnabledAt: new Date(), mfaSecret: storedSecret,
          mfaLastStep: verification.step, mfaRecoveryHashes: hashes,
        },
        $unset: { mfaPendingSecret: 1, mfaPendingExpiresAt: 1 },
      }, { session, returnDocument: 'after' }).exec();
      if (!updated) throw new ConflictException('MFA enrollment changed; start again');
      await this.sessions.updateMany({
        userId: user._id, revokedAt: null, tokenHash: { $ne: tokenHash(sessionToken) },
      }, { $set: { revokedAt: new Date() } }, { session });
    });
    await this.recordAudit({
      action: 'auth.mfa_enabled', actorId: actor.id, actorUsername: actor.username,
      actorRole: actor.role, targetType: 'user', targetId: actor.id,
    });
    return { mfaEnabled: true, recoveryCodes };
  }

  async disableMfa(actor: Actor, password: string, code: string, sessionToken: string, requestId?: string) {
    const user = await this.users.findById(actor.id).select('+passwordHash').exec();
    if (!user || user.disabled || !await this.passwords.verify(password, user.passwordHash)) throw new UnauthorizedException('Invalid credentials');
    if (!user.mfaEnabled) throw new BadRequestException('MFA is not enabled');
    if (!code) throw new UnauthorizedException('Invalid verification code');
    await this.verifyMfaFactor(actor.id, code);
    const updated = await this.users.updateOne({ _id: user._id, disabled: false, mfaEnabled: true }, {
      $set: { mfaEnabled: false },
      $unset: {
        mfaSecret: 1, mfaEnabledAt: 1, mfaLastStep: 1, mfaRecoveryHashes: 1,
        mfaPendingSecret: 1, mfaPendingExpiresAt: 1,
      },
    }).exec();
    if (updated.matchedCount !== 1) throw new ConflictException('MFA state changed');
    await this.sessions.updateMany({
      userId: user._id, revokedAt: null, tokenHash: { $ne: tokenHash(sessionToken) },
    }, { $set: { revokedAt: new Date() } }).exec();
    await this.recordAudit({
      action: 'auth.mfa_disabled', actorId: actor.id, actorUsername: actor.username,
      actorRole: actor.role, targetType: 'user', targetId: actor.id, requestId,
    });
  }

  async regenerateRecoveryCodes(actor: Actor, password: string, code: string, requestId?: string) {
    const user = await this.users.findById(actor.id).select('+passwordHash').exec();
    if (!user || user.disabled || !await this.passwords.verify(password, user.passwordHash)) throw new UnauthorizedException('Invalid credentials');
    if (!user.mfaEnabled) throw new BadRequestException('MFA is not enabled');
    if (!code) throw new UnauthorizedException('Invalid verification code');
    await this.verifyMfaFactor(actor.id, code);
    const recoveryCodes = generateRecoveryCodes();
    const hashes = recoveryCodes.map((value) => secretHash(normalizeRecoveryCode(value)));
    await this.users.updateOne({ _id: user._id, disabled: false, mfaEnabled: true }, {
      $set: { mfaRecoveryHashes: hashes },
    }).exec();
    await this.recordAudit({
      action: 'auth.mfa_recovery_codes_regenerated', actorId: actor.id, actorUsername: actor.username,
      actorRole: actor.role, targetType: 'user', targetId: actor.id, requestId,
    });
    return { recoveryCodes };
  }

  async changePassword(actor: Actor, currentPassword: string, newPassword: string, mfaCode?: string, requestId?: string) {
    this.passwords.validate(newPassword);
    const user = await this.users.findById(actor.id).select('+passwordHash').exec();
    if (!user || user.disabled || !await this.passwords.verify(currentPassword, user.passwordHash)) throw new UnauthorizedException('Invalid credentials');
    if (user.mfaEnabled) {
      if (!mfaCode) throw new UnauthorizedException('Invalid verification code');
      await this.verifyMfaFactor(actor.id, mfaCode);
    }
    const newHash = await this.passwords.hash(newPassword);
    await this.users.db.transaction(async (session) => {
      const updated = await this.users.collection.updateOne({
        _id: user._id, disabled: false, passwordHash: user.passwordHash,
      }, { $set: { passwordHash: newHash }, $inc: { sessionWriteRevision: 1 } }, { session });
      if (updated.matchedCount !== 1) throw new UnauthorizedException('Invalid credentials');
      await this.sessions.updateMany({ userId: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } }, { session });
      await this.recoveryTokens().deleteMany({ userId: user._id }, { session });
      await this.challenges().deleteMany({ userId: user._id }, { session });
      await this.confirmations().deleteMany({ userId: user._id }, { session });
      await this.recordAudit({
        action: 'auth.password_changed', actorId: actor.id, actorUsername: actor.username,
        actorRole: actor.role, targetType: 'user', targetId: actor.id, requestId,
      }, session);
    });
  }
}
