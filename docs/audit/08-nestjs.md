# NestJS, Express и Node.js Runtime

Bootstrap включает shutdown hooks, body parsing, request ID, error filter, CORS, глобальный ValidationPipe с whitelist и без implicit conversion. Для некоторых query используется ручной строгий парсер. autoIndex выключен, отдельные startup hooks выполняют createIndexes. Runtime-файлы обслуживаются адаптером статики после middleware, health отдельно проверяет Mongo primary, журналы и индексы. Проверить нормализацию ошибок парсера, который выполняется раньше request ID.

Операции I/O асинхронны. Основные возможные пики — scrypt в libuv, Sharp, дочерние FFmpeg/ffprobe/fpcalc, крупные JSON и вычисления в JS. Измерить RSS, heap/external, event loop lag, descriptors, время drain и состояние задач на SIGTERM. Тайм-аут BFF не заменяет server-side cancellation операции и согласованные budgets драйвера. Dependency injection уже используется, но в TrackService есть ручные new и fallback в конструкторе. [Nest lifecycle](https://docs.nestjs.com/fundamentals/lifecycle-events) · [Node perf_hooks v24](https://nodejs.org/docs/latest-v24.x/api/perf_hooks.html).

## Доказательства и продолжение

[server/src/main.ts:11](../../server/src/main.ts#L11) · [server/src/common/body-parsers.ts:1](../../server/src/common/body-parsers.ts#L1) · [server/src/common/api-error.filter.ts:1](../../server/src/common/api-error.filter.ts#L1) · [server/src/track/dto/list-tracks-query.dto.ts:10](../../server/src/track/dto/list-tracks-query.dto.ts#L10) · [server/src/track/track.service.ts:55](../../server/src/track/track.service.ts#L55) · [server/src/health/health.controller.ts:36](../../server/src/health/health.controller.ts#L36)

Матрица требований [11](35-requirements-matrix.md#section-11). Карточки [AUDIT-005](33-risk-register.md#audit-005), [AUDIT-009](33-risk-register.md#audit-009), [AUDIT-010](33-risk-register.md#audit-010), [AUDIT-011](33-risk-register.md#audit-011), [AUDIT-012](33-risk-register.md#audit-012), [AUDIT-015](33-risk-register.md#audit-015), [AUDIT-026](33-risk-register.md#audit-026).
