import { createHash, timingSafeEqual } from 'node:crypto';
import { Controller, Get, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../auth/session.guard.js';
import { metrics } from './metrics.js';
import { collectRuntimeMetrics } from './runtime.js';

const TOKEN_PATTERN = /^[A-Za-z0-9._~-]{32,256}$/;

function tokenMatches(expected: string, supplied: string | undefined): boolean {
  if (!supplied || supplied.length > 512) return false;
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
  const suppliedDigest = createHash('sha256').update(supplied, 'utf8').digest();
  return timingSafeEqual(expectedDigest, suppliedDigest);
}

/** Internal scrape endpoint; the ingress must close it and the token stay in a secret store. */
@Controller('internal/metrics')
export class MetricsController {
  @Public()
  @Get()
  scrape(@Req() request: Request, @Res() response: Response): void {
    const token = process.env.METRICS_TOKEN?.trim();
    if (!token || !TOKEN_PATTERN.test(token)) {
      response.status(404).end();
      return;
    }
    const authorization = request.headers.authorization;
    if (!authorization?.startsWith('Bearer ') || !tokenMatches(token, authorization.slice('Bearer '.length))) {
      response.setHeader('WWW-Authenticate', 'Bearer');
      response.status(401).end();
      return;
    }
    collectRuntimeMetrics(metrics);
    response.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.status(200).send(metrics.render());
  }
}
