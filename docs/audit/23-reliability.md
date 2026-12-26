# Отказоустойчивость и деградация

| Отказ | Что видно сейчас | Репетиция |
|---|---|---|
| Mongo primary/сеть | Readiness 503, media guard зависит от Mongo даже при доступной ФС. Контур включает транзакции. | Step-down реплик, временные ошибки, восстановление без оператора, подтверждённая запись сохраняется. |
| Диск/процесс в публикации | Фикстуры simulated disk full и failure inside transaction, journal и финализация. | Остановка в нескольких фазах, orphan reconcile, staging expiry, квоты и backlog. |
| Next или внешний provider | BFF оборачивает timeout/отказ. | Нестабильная сеть, retry/jitter для допустимых операций, деградация второстепенного UI при сохранении звука. |
| Развёртывание | Shutdown hooks, restart, локальные тома и отдельная проверка health. | SIGTERM, drain, незавершённый Range, два узла, версия схемы и безопасный rollback. |
| Потеря площадки | Отдельный backup скрипт dev без общего production drill. | Восстановление независимого набора данных, подтверждение SLO RPO/RTO. |

Успешная liveness отвечает за процесс, readiness за способность принять новый трафик. Проверять, что readiness не перегружает базу повторной тяжёлой проверкой в аварийном состоянии. [Nest lifecycle](https://docs.nestjs.com/fundamentals/lifecycle-events) · [MongoDB elections](https://www.mongodb.com/docs/manual/core/replica-set-elections/).

## Доказательства и продолжение

[server/src/health/health.controller.ts:25](../../server/src/health/health.controller.ts#L25) · [server/src/main.ts:13](../../server/src/main.ts#L13) · [server/src/maintenance/maintenance.service.ts:75](../../server/src/maintenance/maintenance.service.ts#L75) · [server/src/file/media-access.middleware.ts:19](../../server/src/file/media-access.middleware.ts#L19) · [deploy/compose.yml:2](../../deploy/compose.yml#L2)

Матрица требований [26](35-requirements-matrix.md#section-26). Карточки [AUDIT-004](33-risk-register.md#audit-004), [AUDIT-009](33-risk-register.md#audit-009), [AUDIT-011](33-risk-register.md#audit-011), [AUDIT-012](33-risk-register.md#audit-012), [AUDIT-014](33-risk-register.md#audit-014), [AUDIT-015](33-risk-register.md#audit-015), [AUDIT-020](33-risk-register.md#audit-020).
