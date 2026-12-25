# MongoDB, схемы и планы запросов

| Данные | Запросы, гарантии и рост |
|---|---|
| Tracks | lifecycle + _id для страниц, уникальные partial для нормализованной идентичности и точных отпечатков, duration для кандидатов, имена файлов для доступа. Regex по тексту может проверять почти все активные записи. |
| Comments и связи | Курсор и ограничения, orphan cleanup и legacy-миграции. Фильтры ленты и join требуют explain отдельно. |
| Queue и playlists | Embedded элементы ограничены 100. Mongo-ревизия конкурирующей записи, отдельные уникальные ключи очереди. Без миграции объёма стоит держать лимит. |
| Liked и history | Отдельные коллекции, уникальные индексы пользователя/трек и пользователя/playbackId, seek-pagination. Статистика и запрос всех IDs избранного растут, история отсутствует в TTL-политике. |
| Sessions, jobs, события | TTL и явная проверка срока сессии, уникальные operationId/eventId, lease и outbox. Семантика TTL не должна определять момент прекращения доступа. |

## План изолированного измерения

На MongoDB 8.3.17 в изолированном аутентифицированном rs0 выполнен explain на синтетической коллекции из 10 000 документов, 9 000 активных. Индексы по (lifecycle,_id) и audio, три формы из TrackService и упрощённая активная медиа-проверка. Это функциональный план на конкретной статистике и порядке данных, ограничения API и реальные рабочие наборы отличаются. Профиль проверяет stage и счётчики, измерений p95 в нём нет.

| Запрос | nReturned | totalDocsExamined | totalKeysExamined | Стадии |
|---|---:|---:|---:|---|
| Курсор каталога, limit 21 | 21 | 21 | 21 | LIMIT, FETCH, IXSCAN |
| Подстрока с редкими совпадениями в хвосте | 21 | 8 976 | 8 976 | LIMIT, FETCH, IXSCAN |
| Подстрока без совпадений | 0 | 9 000 | 9 000 | LIMIT, FETCH, IXSCAN |
| Фильтр (audio, lifecycle), limit 1 | 1 | 1 | 1 | LIMIT, PROJECTION_SIMPLE, FETCH, IXSCAN |

IXSCAN может сопровождать почти полный просмотр. Для продолжения добавить форму moderation query, статистику, историю, ленту, выдачу jobs, session и churn индексов. Зафиксировать selectivity, memory/spills, p95, pool wait и write amplification. Предварительно описать pool и timeouts с реальным числом реплик, права мигратора и приложения, write concern и RPO, чтобы сверить ошибку перехода primary. [MongoDB explain](https://www.mongodb.com/docs/manual/reference/explain-results/) · [MongoDB ESR](https://www.mongodb.com/docs/manual/tutorial/equality-sort-range-guideline/) · [Mongoose Connections](https://mongoosejs.com/docs/connections.html).

## Доказательства и продолжение

[server/src/track/schemas/track.schema.ts:92](../../server/src/track/schemas/track.schema.ts#L92) · [server/src/account/listen.schema.ts:13](../../server/src/account/listen.schema.ts#L13) · [server/src/home/home.service.ts:89](../../server/src/home/home.service.ts#L89) · [server/src/track/track.service.ts:615](../../server/src/track/track.service.ts#L615) · [server/src/file/media-access.middleware.ts:19](../../server/src/file/media-access.middleware.ts#L19) · [server/src/scripts/migrations/registry.ts:1](../../server/src/scripts/migrations/registry.ts#L1)

Матрица требований [12](35-requirements-matrix.md#section-12). Карточки [AUDIT-004](33-risk-register.md#audit-004), [AUDIT-005](33-risk-register.md#audit-005), [AUDIT-015](33-risk-register.md#audit-015), [AUDIT-017](33-risk-register.md#audit-017), [AUDIT-018](33-risk-register.md#audit-018).
