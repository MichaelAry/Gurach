# Синхронизация и конкурентность

| Домен | Механизм | Границы |
|---|---|---|
| Очередь аккаунта | Уникальный userId, revision compare-and-set, last mutation ID/hash, batch hydrate, BroadcastChannel + focus/online | Повтор старой мутации после новой ревизии и первая инициализация. Позиция транспорта локальна. |
| Гость | Web Locks, storage key, schema, BroadcastChannel и обработка повреждения | Браузеры без нужных APIs, гонка между вкладками, импорт и смена identity. |
| Плейлист | Compare-and-set по owner и expectedRevision и новый токен при выдаче ссылки | Проверить конкурирующий reorder, сохранение черновика и обновление доступности треков. |
| Прослушивания | Transaction с unique userId/playbackId, guest atomic increment | Проверить идемпотентность guest-сценария по продуктовой политике и повтор после обрыва. |
| Публикация | Аренда, временные файлы, транзакция, outbox | Дедупликация между воркерами, idempotency повтора upload, восстановление после потери writer. |

Новые WS/SSE нужны при доказанном разрыве с UX существующей схемы focus/online. Для конфликтов нужны два аккаунта и два устройства с контролируемой сменой реакции, повтором, reorder и активным треком.

## Доказательства и продолжение

[server/src/queue/queue.service.ts:25](../../server/src/queue/queue.service.ts#L25) · [server/src/playlists/playlists.service.ts:40](../../server/src/playlists/playlists.service.ts#L40) · [client/features/queue/adapters.ts:12](../../client/features/queue/adapters.ts#L12) · [client/features/queue/guestAdapter.ts:77](../../client/features/queue/guestAdapter.ts#L77) · [server/src/account/account.service.ts:170](../../server/src/account/account.service.ts#L170)

Матрица требований [24](35-requirements-matrix.md#section-24). Карточки [AUDIT-001](33-risk-register.md#audit-001), [AUDIT-012](33-risk-register.md#audit-012), [AUDIT-016](33-risk-register.md#audit-016), [AUDIT-018](33-risk-register.md#audit-018), [AUDIT-021](33-risk-register.md#audit-021).
