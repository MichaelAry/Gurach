# Наблюдаемость, SLI и реагирование

Request ID, частичный structured error log и health endpoints есть. Сквозная телеметрия и реагирование требуют договорённых источников и владельцев. Собирать на BFF/Nest latency/5xx/RPS, на Mongo pool, queries и repl lag, на jobs wait/run/retry/stalled, на playback start/seek/decode error/rebuffer/gap/useful prefetch, на ingress throughput, opened streams и cache hit. Для runtime CPU, RSS, heap/external, event loop lag, descriptors, temp disk и disk IOPS.

Correlation ID пропускать между компонентами в доверенной форме. По приватности исключить user ID, реальные IP, имена файлов и URL-токены из ключей метрик. Отдельные security audit события должны содержать минимальный нужный контекст, сроки и права чтения. Для синтетики — искусственный доступный звук, независимая проверка media/каталога, фикстурный след. Ввести бюджет сбора и трассировку по выборке. [OpenTelemetry concepts](https://opentelemetry.io/docs/concepts/).

## Доказательства и продолжение

[client/lib/server/backend.ts:74](../../client/lib/server/backend.ts#L74) · [server/src/common/request-id.middleware.ts:1](../../server/src/common/request-id.middleware.ts#L1) · [server/src/common/api-error.filter.ts:1](../../server/src/common/api-error.filter.ts#L1) · [server/src/health/health.controller.ts:25](../../server/src/health/health.controller.ts#L25) · [server/src/maintenance/cache-event-delivery.ts:9](../../server/src/maintenance/cache-event-delivery.ts#L9)

Матрица требований [28](35-requirements-matrix.md#section-28). Карточки [AUDIT-009](33-risk-register.md#audit-009), [AUDIT-011](33-risk-register.md#audit-011), [AUDIT-015](33-risk-register.md#audit-015), [AUDIT-025](33-risk-register.md#audit-025), [AUDIT-027](33-risk-register.md#audit-027).
