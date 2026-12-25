# Качество исходного кода

Оба проекта в strict. У Nest отключена strictPropertyInitialization для полей со схемами и DTO. noUncheckedIndexedAccess и exactOptionalPropertyTypes не включены. Контракты генерируются из OpenAPI, проверка воспроизводится. На границах есть отличия между DTO, полями, типизированными только в TypeScript, и ручной валидацией. Например, AccountService обрабатывает MusicFinding вручную. BFF по заголовкам ограничивает поток и отвечает единым envelope на транспортные ошибки, а некоторые вызовы читают JSON без runtime схемы.

ESLint и oxlint проходят, серверный линтер сообщил восемь предупреждений по регулярным выражениям, spread экземпляров и строки в тесте. TrackService 688 строк, PlayerProvider 487, MaintenanceService 446 и migration-runner 451. Размер здесь указывает на области проверки границ. Уместно разделить use case публикации и read, транспорт и подписки, сохранив существующие контракты. При разборе TODO отличать intentionally opt-in функции от операций, которые пользователь может вызвать сегодня. Пакеты, мёртвые ветки и сложность проверять отдельно от количества строк.

## Доказательства и продолжение

[client/tsconfig.json:1](../../client/tsconfig.json#L1) · [server/tsconfig.json:1](../../server/tsconfig.json#L1) · [server/src/account/account.service.ts:135](../../server/src/account/account.service.ts#L135) · [client/lib/server/backend.ts:103](../../client/lib/server/backend.ts#L103) · [server/src/track/track.service.ts:55](../../server/src/track/track.service.ts#L55) · [server/src/maintenance/maintenance.service.ts:47](../../server/src/maintenance/maintenance.service.ts#L47) · [server/scripts/check-contracts.mjs:1](../../server/scripts/check-contracts.mjs#L1)

Матрица требований [03](35-requirements-matrix.md#section-03). Карточки [AUDIT-001](33-risk-register.md#audit-001), [AUDIT-026](33-risk-register.md#audit-026).
