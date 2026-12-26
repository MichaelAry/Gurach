import { SessionService } from './session.service.js';
import { Inject, Injectable } from '@nestjs/common';
import { ThrottlerException, ThrottlerGuard, type ThrottlerLimitDetail } from '@nestjs/throttler';
import type { ExecutionContext } from '@nestjs/common';
import type { ActorRequest } from './session.guard.js';
import { env } from '../common/env.js';
import { peerBoundaryTracker, signedBoundaryTracker } from '../common/boundary-tracker.js';

@Injectable()
export class BoundaryThrottlerGuard extends ThrottlerGuard {
  @Inject(SessionService) private readonly sessions: SessionService;

  protected async getTracker(request: Record<string, unknown>): Promise<string> {
    const req = request as unknown as ActorRequest;
    const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '');
    if (!req.actor && bearer) {
      try { req.actor = (await this.sessions.authenticate(bearer[1])).user; } catch { /* Invalid tokens share the peer limit. */ }
    }
    if (req.actor) return `account:${req.actor.id}`;
    return signedBoundaryTracker(req, env.proxySecrets, this.ipv6SubnetPrefix)
      ?? peerBoundaryTracker(req, this.ipv6SubnetPrefix);
  }

  protected async throwThrottlingException(
    context: ExecutionContext,
    throttlerLimitDetail: ThrottlerLimitDetail,
  ): Promise<void> {
    const raw = Number.isFinite(throttlerLimitDetail.timeToBlockExpire)
      ? throttlerLimitDetail.timeToBlockExpire
      : throttlerLimitDetail.timeToExpire;
    const retryAfter = Math.max(1, Math.ceil(Number.isFinite(raw) ? raw : 1));
    const response = context.switchToHttp().getResponse<{ setHeader(name: string, value: string): void }>();
    response.setHeader('Retry-After', String(retryAfter));
    const exception = new ThrottlerException('Too many requests') as ThrottlerException & { retryAfter: number };
    exception.retryAfter = retryAfter;
    throw exception;
  }
}
