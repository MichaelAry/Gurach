import { Controller, Get, Post, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  applySecurityHeaders,
  CORS_ALLOWED_HEADERS,
  CORS_EXPOSED_HEADERS,
  configureHttpSecurity,
  HTTP_API_CSP,
  HTTP_PERMISSIONS_POLICY,
} from './http-security.js';

function responseDouble() {
  const headers = new Map<string, string>();
  const response = {
    setHeader: vi.fn((name: string, value: string) => { headers.set(name.toLowerCase(), value); }),
    headers,
  };
  return response;
}

describe('Nest HTTP security policy', () => {
  it('sets defensive headers and frame-ancestors on API and media responses', () => {
    const response = responseDouble();
    const next = vi.fn();
    applySecurityHeaders(false)({} as never, response as never, next);
    expect(next).toHaveBeenCalledOnce();
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('permissions-policy')).toBe(HTTP_PERMISSIONS_POLICY);
    expect(response.headers.get('content-security-policy')).toBe(HTTP_API_CSP);
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(response.headers.get('permissions-policy')).toContain('camera=()');
    expect(response.headers.get('permissions-policy')).toContain('microphone=()');
    expect(response.headers.get('permissions-policy')).toContain('geolocation=()');
    expect(response.headers.has('strict-transport-security')).toBe(false);

    const production = responseDouble();
    applySecurityHeaders(true)({} as never, production as never, vi.fn());
    expect(production.headers.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains');
  });
});

@Controller('probe')
class ProbeController {
  @Get() get() { return { ok: true }; }
  @Post() post() { return { ok: true }; }
}

describe('Nest CORS allowlist', () => {
  let app: INestApplication;
  const allowed = 'https://app.example';
  const foreign = 'https://foreign.example';

  beforeAll(async () => {
    const module = await Test.createTestingModule({ controllers: [ProbeController] }).compile();
    app = module.createNestApplication();
    configureHttpSecurity(app, { corsOrigins: [allowed, 'https://second.example'], production: true });
    await app.init();
  });
  afterAll(async () => { await app?.close(); });

  it('returns exact allowed origin headers and never a wildcard', async () => {
    const response = await request(app.getHttpServer())
      .get('/probe')
      .set('Origin', allowed)
      .expect(200);
    expect(response.headers['access-control-allow-origin']).toBe(allowed);
    expect(response.headers['access-control-allow-credentials']).toBeUndefined();
    expect(response.headers.vary).toContain('Origin');
    expect(response.headers['access-control-expose-headers']).toBe(CORS_EXPOSED_HEADERS.join(','));
    expect(response.headers['access-control-expose-headers']).toContain('Content-Range');
    expect(response.headers['access-control-expose-headers']).toContain('Accept-Ranges');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-security-policy']).toContain("frame-ancestors 'none'");

    const second = await request(app.getHttpServer())
      .get('/probe')
      .set('Origin', 'https://second.example')
      .expect(200);
    expect(second.headers['access-control-allow-origin']).toBe('https://second.example');
  });

  it('omits CORS headers for unknown or wildcard-looking origins', async () => {
    for (const origin of [foreign, 'https://app.example.evil', 'null', '*']) {
      const response = await request(app.getHttpServer()).get('/probe').set('Origin', origin).expect(200);
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
      expect(response.headers['x-content-type-options']).toBe('nosniff');
    }
  });

  it('allows preflight only for configured origins, methods and headers', async () => {
    const preflight = await request(app.getHttpServer())
      .options('/probe')
      .set('Origin', allowed)
      .set('Access-Control-Request-Method', 'PUT')
      .set('Access-Control-Request-Headers', 'authorization, range, x-gurach-request, content-type')
      .expect(204);
    expect(preflight.headers['access-control-allow-origin']).toBe(allowed);
    expect(preflight.headers['access-control-allow-methods']).toContain('PUT');
    expect(preflight.headers['access-control-allow-headers'].toLowerCase()).toContain('range');
    expect(preflight.headers['access-control-allow-headers'].toLowerCase()).toContain('authorization');
    expect(preflight.headers['access-control-allow-headers'].toLowerCase()).toContain('x-gurach-request');
    expect(preflight.headers['access-control-allow-headers']).toBe(CORS_ALLOWED_HEADERS.join(','));

    const untrusted = await request(app.getHttpServer())
      .options('/probe')
      .set('Origin', foreign)
      .set('Access-Control-Request-Method', 'POST')
      .expect(204);
    expect(untrusted.headers['access-control-allow-origin']).toBeUndefined();
  });
});
