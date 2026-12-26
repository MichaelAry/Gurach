import type { INestApplication, NestMiddleware } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { env } from './env.js';

export const HTTP_PERMISSIONS_POLICY =
  'camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=(), interest-cohort=()';

export const HTTP_API_CSP =
  "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export const CORS_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];
export const CORS_ALLOWED_HEADERS = [
  'Accept',
  'Authorization',
  'Content-Type',
  'Range',
  'X-Gurach-Request',
  'X-Gurach-Upload-Mode',
  'X-Request-Id',
];
export const CORS_EXPOSED_HEADERS = [
  'Accept-Ranges',
  'Content-Disposition',
  'Content-Length',
  'Content-Range',
];

export function applySecurityHeaders(production = env.isProduction) {
  return (_request: Request, response: Response, next: NextFunction): void => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Permissions-Policy', HTTP_PERMISSIONS_POLICY);
    response.setHeader('Content-Security-Policy', HTTP_API_CSP);
    if (production) {
      response.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  };
}

export interface HttpSecurityOptions {
  corsOrigins: readonly string[];
  production?: boolean;
}

/** Same middleware used by main.ts and isolated tests; origins are exact allowlist entries. */
export function configureHttpSecurity(
  app: INestApplication,
  options: HttpSecurityOptions = { corsOrigins: env.corsOrigins, production: env.isProduction },
): void {
  app.use(applySecurityHeaders(options.production ?? env.isProduction));
  app.enableCors({
    origin: [...options.corsOrigins],
    methods: CORS_METHODS,
    allowedHeaders: CORS_ALLOWED_HEADERS,
    exposedHeaders: CORS_EXPOSED_HEADERS,
    credentials: false,
    maxAge: 600,
  });
}

@Injectable()
export class SecurityHeadersMiddleware implements NestMiddleware {
  use(request: Request, response: Response, next: NextFunction): void {
    applySecurityHeaders(env.isProduction)(request, response, next);
  }
}
