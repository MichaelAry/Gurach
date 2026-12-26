import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
// env подтягивает server/.env и валидирует переменные ДО старта приложения.
import { env } from './common/env.js';
import { AppModule } from './app.module.js';
import { redactSecrets } from './common/env-validation.js';
import { RedactingLogger } from './common/redacting-logger.js';
import { ApiErrorFilter } from './common/api-error.filter.js';
import { RequestIdMiddleware } from './common/request-id.middleware.js';
import { configureBodyParsers } from './common/body-parsers.js';
import { fieldEncryption } from './common/field-encryption-config.js';
import { ShutdownState } from './health/shutdown-state.service.js';
import type { NextFunction, Request, Response } from 'express';
import type { Server } from 'node:http';

const start = async () => {
  try {
    fieldEncryption();
    const app = await NestFactory.create(AppModule, { logger: false });
    const logger = new RedactingLogger();
    app.useLogger(logger);
    const shutdownState = app.get(ShutdownState);
    configureBodyParsers(app);
    const requestIdMiddleware = new RequestIdMiddleware();
    app.use(requestIdMiddleware.use.bind(requestIdMiddleware));
    app.use((request: Request, response: Response, next: NextFunction) => {
      if (shutdownState.isDraining && request.path !== '/health/live' && request.path !== '/health/ready') {
        response.setHeader('Retry-After', '1');
        response.setHeader('Cache-Control', 'no-store');
        response.status(503).json({
          error: { code: 'SERVICE_UNAVAILABLE', message: 'Server is shutting down' },
        });
        return;
      }
      shutdownState.beginRequest();
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        shutdownState.endRequest();
      };
      response.once('finish', done);
      response.once('close', done);
      next();
    });
    app.useGlobalFilters(new ApiErrorFilter());

    app.enableCors({
      // Не `*`: браузерные запросы идут только с фронтенда (см. README),
      // медиа (<audio>/<img>) CORS не требуют.
      origin: env.corsOrigins,
      methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
      // The audio worker reads byte-range metadata when warming the resume cache.
      exposedHeaders: ['Content-Range', 'Accept-Ranges'],
    });

    // Глобальная валидация DTO: whitelist срезает лишние поля,
    // transform приводит типы, ошибки без декораторов → 400.
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        transformOptions: { enableImplicitConversion: false },
      }),
    );

    const server = await app.listen(env.port, env.host, () => {
      logger.log(
        `[${env.nodeEnv}] Server started on http://${env.host}:${env.port} (public: ${env.publicUrl})`,
      );
      logger.log(`CORS origins: ${env.corsOrigins.join(', ')}`);
    });

    let shutdownStarted = false;
    const shutdown = async (signal: NodeJS.Signals) => {
      if (shutdownStarted) return;
      shutdownStarted = true;
      shutdownState.beginDrain();
      const startedAt = Date.now();
      logger.log(`[shutdown] signal=${signal} draining active=${shutdownState.activeRequests}`);
      try {
        if (env.shutdown.drainDelayMs > 0) {
          const delay = Math.min(env.shutdown.drainDelayMs, env.shutdown.drainMs);
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
        const remaining = Math.max(0, env.shutdown.drainMs - (Date.now() - startedAt));
        const idle = await shutdownState.waitForIdle(remaining);
        if (!idle) {
          logger.error(`[shutdown] drain timeout active=${shutdownState.activeRequests}; closing remaining connections`);
          (server as Server).closeAllConnections?.();
        }
        await app.close();
        logger.log(`[shutdown] complete signal=${signal} elapsedMs=${Date.now() - startedAt}`);
        process.exit(0);
      } catch (error) {
        const message = error instanceof Error ? error.stack ?? error.message : String(error);
        logger.error(redactSecrets(`[shutdown] failed: ${message}`));
        process.exit(1);
      }
    };
    process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
    process.once('SIGINT', () => { void shutdown('SIGINT'); });
  } catch (error) {
    const message = error instanceof Error ? error.stack ?? error.message : String(error);
    console.error(redactSecrets(message));
    process.exit(1);
  }
};

void start();
