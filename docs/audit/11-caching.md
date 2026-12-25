# Кеширование и согласованность

| Слой | Фактическая политика | Проверка |
|---|---|---|
| Next | Публичный track/список/главная через use cache и теги. Сессия читается отдельно, часть BFF выставляет no-store. | Холодный и тёплый узел, 2 реплики, версия деплоя и подпись outbox, изменение lifecycle. |
| HTTP | Медиа middleware ставит private,no-store. Статический adapter отключает ETag и Last-Modified, отдельные download/thumbnail отличаются. | Через origin и прокси, HEAD/GET/Range, отзыв и отсутствие user data в shared cache. |
| Worker | 256 КиБ блок, до 64 записей, проверка доступности и versioned cache. Online/offline ветки имеют разную достоверность отзыва. | Logout, очистка cache version, исключение персональных аудио, quota, coalescing и одновременные вкладки. |
| Метаданные | Ограниченный in-memory lookup cache и pending, TTL зависит от результата. | Число повторов, отмена потребителей, stale/negative policy, ограничение stampede. |
| React и localStorage | Локальные состояния и store, настройки и позиция с identity. | Смена A/B, гостевой режим, invalid legacy и очистка по согласованному списку. |

Использовать существующие outbox и cache tags. Необходимость общего cache handler зависит от нескольких реплик и допустимой задержки отзыва. Правила межпользовательской изоляции и определения ключа приоритетнее политики TTL. [RFC 9111](https://www.rfc-editor.org/rfc/rfc9111.html) · [Next self-hosting](https://nextjs.org/docs/app/guides/self-hosting).

## Доказательства и продолжение

[client/lib/server/home-public.ts:10](../../client/lib/server/home-public.ts#L10) · [client/features/tracks/api/getTracksPage.ts:1](../../client/features/tracks/api/getTracksPage.ts#L1) · [client/app/api/internal/cache-events/route.ts:1](../../client/app/api/internal/cache-events/route.ts#L1) · [server/src/metadata/lookup-cache.ts:1](../../server/src/metadata/lookup-cache.ts#L1) · [client/public/audio-cache-worker.js:5](../../client/public/audio-cache-worker.js#L5)

Матрица требований [14](35-requirements-matrix.md#section-14). Карточки [AUDIT-011](33-risk-register.md#audit-011), [AUDIT-014](33-risk-register.md#audit-014), [AUDIT-016](33-risk-register.md#audit-016), [AUDIT-023](33-risk-register.md#audit-023).
