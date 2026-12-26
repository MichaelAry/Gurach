import { MetadataModule } from './metadata/metadata.module.js';
import { MediaAccessMiddleware } from './file/media-access.middleware.js';
import { SecurityHeadersMiddleware } from './common/http-security.js';
import { BoundaryThrottlerGuard } from './auth/boundary-throttler.guard.js';
import { PlaylistsModule } from './playlists/playlists.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { HomeModule } from './home/home.module.js';
import { FriendsModule } from './friends/friends.module.js';
import { UsersModule } from './users/users.module.js';
import { AccountModule } from './account/account.module.js';
import { QueueModule } from './queue/queue.module.js';
import { Module, type NestModule, type MiddlewareConsumer } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { ServeStaticModule } from '@nestjs/serve-static';
import { env } from './common/env.js';
import { SharedThrottlerStorage } from './common/shared-throttler.storage.js';
import { TrackModule } from './track/track.module.js';
import { HealthModule } from './health/health.module.js';
import { ObservabilityModule } from './observability/observability.module.js';
import { MaintenanceModule } from './maintenance/maintenance.module.js';
import { CommentModule } from './comment/comment.module.js';
import { AuthModule } from './auth/auth.module.js';

@Module({
  imports: [PlaylistsModule, NotificationsModule,
    HomeModule,
    AccountModule,
    FriendsModule,
    UsersModule,
    QueueModule,
    AuthModule,
    TrackModule,
    MetadataModule,
    CommentModule,
    MaintenanceModule,
    ObservabilityModule,
    HealthModule,
    MongooseModule.forRoot(env.mongodbUri, { ...env.mongoClientOptions, autoIndex: false, autoCreate: false }),
    ServeStaticModule.forRoot({
      rootPath: env.staticDir,
      serveRoot: '/static',
      serveStaticOptions: { cacheControl: false, etag: false, lastModified: false, index: false },
    }),
    // Глобальный rate limit: по умолчанию 100 запросов/мин на аккаунт или
    // подтверждённый адрес. Счётчики общие через Mongo; при сбое хранилища
    // действует ограниченный локальный резерв на процесс.
    ThrottlerModule.forRootAsync({
      inject: [getConnectionToken()],
      useFactory: (connection: Connection) => ({
        throttlers: [
          { ttl: env.throttle.ttlMs, limit: env.throttle.limit },
        ],
        storage: new SharedThrottlerStorage(connection),
        errorMessage: 'Too many requests',
      }),
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: BoundaryThrottlerGuard }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(SecurityHeadersMiddleware).forRoutes('{*path}');
    consumer.apply(MediaAccessMiddleware).forRoutes('static/{*path}');
  }
}
