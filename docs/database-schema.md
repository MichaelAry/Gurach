# Схема данных Gurach

Срез на 26.12.2026. Описание сверено с Mongoose-схемами в `server/src/**/*.schema.ts`, кодом обслуживания и миграциями `server/src/scripts/migrations/001`–`014` (без 005). Приложение работает с MongoDB в режиме replica set: транзакции используются для сессий, прослушиваний, дружбы, комментариев, публикации треков и учёта квот.

Первоначальная картинка [DBScheme.png](../DBScheme.png) относится к первой версии из трёх коллекций `album`, `track` и `coment` и оставлена только как архив. Актуальное устройство описано ниже.

## Общие правила

- `_id` по умолчанию имеет тип `ObjectId`, если в описании коллекции не указано иное. Поле `versionKey` (`__v`) отключено.
- MongoDB не проверяет внешние ключи. Связи задаются полями `*Id`/`track_id` и поддерживаются сервисами, транзакциями и фильтрами чтения. После удаления трека или отключения пользователя исторические личные документы могут сохраняться, но недоступные сущности скрываются или возвращаются как отсутствующие.
- Трек удаляется мягко: `lifecycle` проходит `active → deleting → deleted`. Публичные чтения и раздача медиа требуют `lifecycle: 'active'`; для фонового удаления и очистки медиа создаётся задание в `mediaoperations`.
- Все пользовательские и служебные коллекции находятся в одной базе, указанной в `MONGODB_URI` (в dev-топологии — база из `.local/mongo/app.env`, в `deploy/compose.yml` — `guarach`).
- Доступ к личным данным проверяется по сессии Nest; ответы с личными данными отдаются с `Cache-Control: private, no-store` и не должны попадать в общий кеш Next или браузера.

## Коллекции

### Учётные записи и доступ

| Коллекция | Назначение | Основные поля и индексы |
|---|---|---|
| `users` | Аккаунты, роли, настройки и квоты загрузок | `username` (нормализованный lowercase, уникальный индекс `user_username_unique`), `displayName`, `preferredLocale` (`en`/`ru`), `role` (`user`/`admin`), `disabled`, `mfaEnabled`, `mfaEnabledAt`, `mfaLastStep`, закрытые `mfaSecret`/`mfaPendingSecret` (AEAD `users.mfaSecret`/`users.mfaPendingSecret`), `mfaRecoveryHashes` (SHA-256), `sessionWriteRevision`, `recoveryEmail`, `recoveryVerifiedAt`, служебный `recoveryNextAt`, `quotaReady`, `quotaEntries[]`, `passwordHash`, `createdAt`/`updatedAt`. Индексы `user_username_page`, `account_quota_expiry`. |
| `sessions` | Серверные сессии входа | `userId → users`, `tokenHash` (SHA-256, `select: false`), `role` (роль на момент входа), `expiresAt`, `revokedAt`, `createdAt`/`updatedAt`. Уникальный `session_token_hash_unique`, TTL-индекс `session_expiry_ttl` по `expiresAt`. |
| `recoverytokens` | Одноразовые токены подтверждения почты и сброса пароля | `userId`, `purpose` (`verify`/`reset`), `email`, `tokenHash`, `expiresAt`. Коллекция создаётся кодом без Mongoose-схемы; индексы `recovery_token_unique`, `recovery_user_purpose_unique`, TTL `recovery_expiry`. |
| `mfa_challenges` | Одноразовые вызовы TOTP при входе | `tokenHash` SHA-256, `userId`, `role`, `expectedRevision`, `expiresAt`, `attempts`, `createdAt`. Уникальный `mfa_challenge_token_unique`, TTL `mfa_challenge_expiry`, индекс очистки `mfa_challenge_user_expiry` по `(userId, expiresAt)` устанавливает миграция `014-auth-mfa-indexes`. |
| `auth_confirmations` | Одноразовые подтверждения опасных операторских действий | `tokenHash` SHA-256, `userId`, `sessionTokenHash`, `role`, `expiresAt`. Уникальный `auth_confirmation_token_unique`, TTL `auth_confirmation_expiry` устанавливает миграция `014-auth-mfa-indexes`; расходуется в транзакции действия. |
| `adminaudit` | Журнал администрирования и изменений входа | `at`, `action`, `actorId`, `actorUsername`, `actorRole`, `targetType`, `targetId`, `reason`, `requestId`, `metadata`. Индекс `admin_audit_recent` по `(at, _id)` устанавливает миграция `014-auth-mfa-indexes`. Только метаданные без секретов; читается только оператором с включённой MFA; не входит в `privacy:export`; сохраняется как журнал безопасности. |

`quotaEntries[]` в `users` — внутренний учёт занятого места: элементы `{ operationId, bytes, state: 'reserved' | 'committed', expiresAt?, trackId? }`. Резерв создаётся при приёме загрузки, переводится в `committed` в транзакции публикации и освобождается при ошибке или после очистки удаления. Поля квоты, хеш пароля и данные восстановления не попадают в обычные проекции пользователя.

### Каталог, комментарии и медиа

| Коллекция | Назначение | Основные поля и индексы |
|---|---|---|
| `tracks` | Публичный каталог и метаданные треков | `lifecycle` (`active`/`deleting`/`deleted`), `name`, `artist`, `nameKey`/`artistKey` (нормализованные ключи), `album`, `genres[]`, `externalIds`, `provenance`, `text`, `duration`, `listens`, `ownerId → users` (у старых треков может отсутствовать), `publishedAt`, `commentWriteRevision`, `audio`, `picture`, `fileSha256`/`pcmSha256`, `audioFingerprint`, `moderationRemovedAt`, `moderationActorId`, `moderationReason`. Индексы: `track_lifecycle_id`, `track_owner_activity`, `track_owner_timeline`, частичные уникальные `track_active_name_artist_unique`, `track_active_file_sha256_unique`, `track_active_pcm_sha256_unique`, `track_audio_duration_candidates`, `track_audio_access`, `track_picture_access`. |
| `comments` | Комментарии к трекам | `_id`, `username` (снимок отображаемого имени на момент создания), `text`, `track_id → tracks` (единственный источник связи), `authorId → users` (необязателен для старых записей), `rating` (1–10), `migrationQuarantineId`, `migrationQuarantineReason`, `createdAt`/`updatedAt`. Индексы `comment_track_id_id`, `comment_author_activity`, `comment_author_timeline`. |
| `comment_quarantine` | Приватная копия неразрешённых старых комментариев миграции 002 | `migrationId`, `originalId → comments._id`, `reason`, `beforeImage` (полный исходный документ), `checksum`. Уникальный индекс `(migrationId, originalId)`. Обычные чтения комментариев исключают помеченные строки; записи не удаляются автоматически. |
| `mediaoperations` | Долговечные задания загрузки и удаления медиа | `operationId` (уникальный), `kind` (`upload`/`delete`), `trackId`, `ownerId → users`, `audioKey`, `pictureKey`, `stageDirectory`, `metadata`, `upload` (снимок названия, исполнителя, текста, `catalogMetadata`, имён и размеров исходных файлов), `result` (`published`/`failed`), `existingTrackId`, `duplicateReason`, `derivedCleaned`, `state` (`queued`/`processing`/`uploading`/`publishing`/`cleanup`/`done`), аренда `leaseOwner`/`leaseToken`/`leaseUntil`, `attempts`, `nextAttemptAt`, `lastErrorCode`, `createdAt`/`updatedAt`. Уникальные индексы `media_operation_id_unique` и `(kind, trackId)`, индексы `media_operation_claim`, `media_operation_track_state`. |
| `cacheevents` | Outbox инвалидация кеша Next | `eventId` (уникальный), `type` (`track.activated`/`track.deleted`/`track.updated`), `trackId`, `state` (`pending`/`delivered`), `attempts`, `nextAttemptAt`, `deliveredAt`, `leaseOwner`, `leaseToken`, `leaseUntil`, `lastErrorCode`, `createdAt`/`updatedAt`. Индексы `cache_event_id_unique`, `cache_event_claim`, `cache_event_track_created`. |
| `metadata_provider_slots` | Координация паузы между процессами при запросах к внешним каталогам метаданных | `_id` (ключ источника), `next` (время следующего слота), `token` (UUID владельца). Создаётся кодом без Mongoose-схемы; отдельный индекс не нужен, документ обновляется атомарно с `$$NOW`. |

Связь комментария с треком хранится только в `comments.track_id`; массив `comments` в `tracks` удалён миграцией `003-remove-track-comment-arrays`. Поля модерации в `tracks` и служебные маркеры карантина в `comments` исключены из обычных проекций (`select: false`), а причины модерации и карантина не сериализуются в API.

### Личные коллекции пользователя

| Коллекция | Назначение | Основные поля и индексы |
|---|---|---|
| `playlists` | Приватные плейлисты и доступ по ссылке | `ownerId → users`, `name`, `trackIds[]` (до 100 строковых ObjectId), `visibility` (`private`/`link`), `tokenHash` (SHA-256 токена ссылки или `null`), `revision`, `createdAt`/`updatedAt`. Индексы `playlist_owner`, `playlist_token`. |
| `accountfavorites` | Избранные треки | `userId → users`, `trackId → tracks`. Уникальный индекс `account_favorite_unique` по паре, индекс `account_favorite_order` по `userId` и `_id`. |
| `accountlistens` | Личная история и идемпотентный учёт прослушиваний | `userId → users`, `trackId → tracks`, `playbackId` (UUID), `listenedAt`, `resultingListens`. Уникальный `account_listen_playback_unique` по `(userId, playbackId)`; индексы `account_listen_history`, `account_listen_tracks`, `listen_week_tracks`, `home_listen_signal`. |
| `queues` | Серверная очередь воспроизведения аккаунта | `userId → users` (уникальный индекс `queue_user_unique`), `revision`, `entries[]` (до 100 элементов `{ source: 'automatic' \| 'manual', entryId: UUID, trackId, display: { name, artist } }`), `lastMutationId` (UUID), `lastMutationHash` (SHA-256 для идемпотентности повтора), `createdAt`/`updatedAt`. Гостевая очередь хранится только в браузере и в MongoDB не создаётся. |
| `artworkwearresets` | Момент сброса персонального износа обложки | `_id` — строка `<userId>:<trackId>`, `resetAt`. Личное состояние изображения; отдельного индекса кроме `_id` нет. Удаляется вместе с треком в `TrackDeletionService` и при удалении аккаунта закрытой операцией `privacy:delete`. |
| `musicfindingentries` | Личная заметка и штампы музыкальной находки | `_id` — строка `<userId>:<trackId>`, `note`, `stamps[]`. Доступ только владельцу; отдельного индекса кроме `_id` нет. Удаляется вместе с треком в `TrackDeletionService` и при удалении аккаунта; старые осиротевшие строки недоступны через API и требуют отдельного аудита. |

### Друзья, уведомления и модерация

| Коллекция | Назначение | Основные поля и индексы |
|---|---|---|
| `social_relations` | Каноническая пара пользователей и состояние дружбы/блокировки | `userLowId`, `userHighId` (ObjectId в отсортированном порядке пары), `status` (`none`/`pending`/`accepted`), `requestId` (UUID активной заявки), `requesterId`, `recipientId`, `requestedAt`, `acceptedAt`, `blockedByLow`, `blockedByHigh`, `nextRequestAllowedAt`, `revision`, `createdAt`/`updatedAt`. Индексы: `relation_pair_unique`, частичный уникальный `relation_request_unique`, `relation_incoming`, `relation_outgoing`, `relation_friends_low`, `relation_friends_high`, `relation_blocks_low`, `relation_blocks_high`. |
| `friend_request_counters` | Квоты отправки заявок | `userId → users`, `day` (UTC-дата `YYYY-MM-DD` или `*` как постоянный ограничитель одного отправителя), `count`. Уникальный индекс `friend_request_counter_unique` по `(userId, day)`. |
| `notifications` | Личная лента уведомлений | `eventKey` (уникальный ключ идемпотентности события), `kind` (`friend.requested`/`friend.accepted`/`track.commented`), `recipientId → users`, `actorId → users`, `requestId?`, `trackId?`, `commentId?`, `createdAt`, `readAt` (`null` для непрочитанного). Индексы `notification_event_unique`, `notification_inbox`, `notification_unread`. Видимость дополнительно пересчитывается по текущим блокировкам, активности трека, авторству комментария и статусу заявки. |
| `trackreports` | Жалобы пользователей на треки для администраторов | `trackId → tracks`, `reporterId → users`, `reason`, `state` (`open`/`removed`), `createdAt`, `resolvedAt`, `moderatorId`. Коллекция создаётся кодом; индексы `track_report_actor_unique` по `(trackId, reporterId)` и `track_report_review` по `(state, _id)`. |

### Служебные коллекции миграций

| Коллекция | Назначение | Основные поля и индексы |
|---|---|---|
| `_gurach_migration_state` | Состояние, версия и блокировка каждой миграции | `_id` (ID миграции), `migrationVersion`, `targetFingerprint`, `lastCheckpoint`, `status` (`running`/`completed`/`rolledBack`), `lockOwner`, `lockUntil`, `startedAt`, `updatedAt`, `completedAt?`. Используется также проверкой готовности `/health/ready`. |
| `_gurach_migration_journal` | Журнал плана/применения/отката миграций | `migrationId`, `migrationVersion`, `targetFingerprint`, `rowId`, `collection`, `sourceId`, `checkpoint`, `expectedOld`, `beforeImage` (полная копия исходного документа), `set`, `unset`, `outcome` (`planned`/`applied`/`conflict`/`rolledBack`), `createdAt`/`updatedAt`. Индексы `migration_checkpoint`, `migration_outcome`. |

### Служебные коллекции координации

| Коллекция | Назначение | Основные поля и индексы |
|---|---|---|
| `_gurach_rate_limits` | Общие для реплик счётчики частоты запросов и попыток входа | `_id` — SHA-256 от имени throttler и ключа трекера (сырые IP/аккаунт не хранятся), `hits`, `windowEndsAt`, `blockedUntil`, `expireAt`, `isBlocked`, `timeToExpire`, `timeToBlockExpire`. Атомарное обновление pipeline по времени MongoDB; TTL-индекс `rate_limit_expiry` по `expireAt` устанавливает миграция `013-service-indexes`, runtime DDL не выполняет. При недоступности коллекции действует локальный резерв процесса. |
| `_gurach_upload_slots` | Общий предел 2 одновременных загрузок и аренда на время запроса | `_id: 'global'`, `leases[]` (`token`, `ownerId`, `expiresAt`), `expireAt`. Аренда 60 с, heartbeat 20 с; освобождение при завершении, просроченные аренды удаляются при следующем захвате и TTL-индексом `upload_admission_expiry` из миграции `013-service-indexes`. |

## Связи и правила целостности

| Связь | Поля | Поведение |
|---|---|---|
| Пользователь → сессии | `sessions.userId → users._id` | Один ко многим; отзыв и истечение слота не удаляют пользователя. TTL удаляет истёкшие сессии, явный `revokedAt` закрывает доступ сразу. |
| Пользователь → токены восстановления | `recoverytokens.userId → users._id` | Один ко многим по целям; при подтверждении/сбросе и смене пароля старые токены удаляются, активные сессии отзываются. |
| Пользователь → треки | `tracks.ownerId → users._id` | Один ко многим; `null`/отсутствие означает старый трек под управлением администратора. Удаление трека меняет `lifecycle`, а не удаляет документ. |
| Трек → комментарии | `comments.track_id → tracks._id` | Один ко многим. Комментарий создаётся в транзакции с резервированием `tracks.commentWriteRevision`; при финализации удаления трека его комментарии удаляются. `comments.username` хранит снимок имени, `authorId` может быть пустым у старых строк. |
| Пользователь ↔ трек: избранное/прослушивания | `accountfavorites.(userId, trackId)`, `accountlistens.(userId, trackId, playbackId)` | Уникальные пары защищают от повторов. Записи не каскадируются при удалении трека; чтение отфильтровывает недоступные треки, а история сохраняет `trackId` с `track: null`. |
| Пользователь → очередь | `queues.userId → users._id` | Не более одного документа на аккаунт (`queue_user_unique`). `entries[].trackId` — ссылки на треки с сохранённым снимком отображаемых полей; повторы различаются `entryId`. |
| Пользователь → плейлисты | `playlists.ownerId → users._id` | Один ко многим; `trackIds` хранят строковые ObjectId без внешнего ключа. Приватные плейлисты доступны только владельцу; публичная ссылка ищет документ по `tokenHash` и `visibility: 'link'`. |
| Пользователь ↔ пользователь | `social_relations.(userLowId, userHighId)` | Одна каноническая запись на пару (`relation_pair_unique`). Заявка идентифицируется `requestId`; действия требуют совпадения ревизии. Записи не удаляются при отмене, отмене дружбы или блокировке. |
| Пользователь → счётчики заявок | `friend_request_counters.(userId, day)` | Один документ на пользователя и день; `day: '*'` сериализует допуск заявок через границу UTC-суток. |
| Пользователь → уведомления | `notifications.recipientId → users._id`, `actorId → users._id` | Уведомление создаётся в транзакции исходного действия; `eventKey` обеспечивает идемпотентность повтора. Ссылки `requestId`/`trackId`/`commentId` необязательны и проверяются при чтении. |
| Пользователь → жалобы | `trackreports.reporterId → users._id`, `trackId → tracks._id` | Уникальная пара трек/заявитель. Модерация переводит открытые жалобы в `removed` и заполняет `moderatorId`/`resolvedAt`. |
| Пользователь ↔ трек: личные артефакты | `_id = <userId>:<trackId>` в `artworkwearresets` и `musicfindingentries` | Один документ на пару; ключи формируются приложением. При удалении/снятии трека сервис удаления трека удаляет артефакты этого трека; при удалении аккаунта закрытая операция удаляет все артефакты пользователя. |
| Трек → операции и события | `mediaoperations.trackId → tracks._id`, `cacheevents.trackId → tracks._id` | У трека не более одной операции каждого вида (`kind` + `trackId`); задания переживают перезапуск и содержат аренду/повторы. События кеша ссылаются на трек и доставляются внутренним callback с секретом. |
| Комментарий → карантин | `comment_quarantine.originalId → comments._id` | Логическая копия до исправления; уникальность по `(migrationId, originalId)`. Карантинные строки не участвуют в обычных чтениях и не дают уведомлений. |

## Приватные данные и разграничение доступа

| Данные | Где хранятся | Доступ и защита |
|---|---|---|
| Пароли и сессии | `users.passwordHash`, `sessions.tokenHash` | Пароль хранится только как scrypt-хеш с солью и параметрами; сырой пароль не сохраняется. В сессиях хранится только SHA-256 токена, сам bearer-токен выдаётся один раз. Поля исключены из обычных проекций (`select: false`). |
| Восстановление доступа | `users.recoveryEmail`, `recoveryVerifiedAt`, `recoveryNextAt`, `recoverytokens` | Почта и токены доступны только серверному коду и не сериализуются в публичных профилях. Сырой токен уходит только во внешний адаптер доставки; в БД остаётся SHA-256, срок жизни 15 минут. |
| MFA операторов | `users.mfaSecret`/`mfaPendingSecret` (AEAD `users.mfaSecret`/`users.mfaPendingSecret`), `users.mfaRecoveryHashes` (SHA-256), `mfa_challenges`, `auth_confirmations` | TOTP-секреты хранятся только в AEAD-конверте, перешифровываются `security:migrate-fields`; сырые коды восстановления и challenge/confirmation-токены не сохраняются. Поля исключены из публичных профилей и `privacy:export`; challenges/confirmations удаляются `privacy:delete`. |
| Административный аудит | `adminaudit` | Служебный журнал действий администраторов, модерации и входов; содержит ID аккаунтов/треков, причину и request ID, но не пароли, TOTP-секреты, коды или токены. Доступен только через `GET /auth/admin/audit` оператору с включённой MFA; не входит в `privacy:export`; срок хранения — отдельное решение `DEC-08`. |
| Личные коллекции | `accountfavorites`, `accountlistens`, `queues`, `playlists`, `artworkwearresets`, `musicfindingentries` | Чтение и запись только владельцем по результату аутентификации. Ответы не кешируются (`private, no-store`). Гостевая очередь вообще не попадает на сервер. |
| Приватность плейлиста по ссылке | `playlists.visibility`, `playlists.tokenHash` | По умолчанию `private`. При переключении в `link` создаётся новый сырой токен (возвращается один раз), в БД пишется только его SHA-256; отзыв/переключение в `private` удаляет `tokenHash`. Ответы владельца и общего просмотра имеют явные DTO без служебных полей. |
| Дружба, блокировки и заявки | `social_relations`, `friend_request_counters` | Записи читаются только для участников пары или в рамках допустимых профильных/поисковых проекций; блокировка скрывает профиль и взаимодействие. Счётчики квот внутренние. |
| Уведомления и жалобы | `notifications`, `trackreports` | Лента уведомлений принадлежит только `recipientId`; запись обновляет только получатель. Список открытых жалоб и их причины доступны только роли `admin`; обычный ответ API не раскрывает `migrationQuarantineReason`, `moderationReason`, `moderationActorId`. |
| Карантин и журнал миграций | `comment_quarantine`, `_gurach_migration_journal`, `_gurach_migration_state` | Служебные данные оператора содержат полные `beforeImage` (в том числе старые тексты, имена, хеши паролей и другие поля исходных документов) и не должны попадать в публичные выгрузки, логи или общий кеш. Доступ к ним должен быть таким же строгим, как к рабочей БД. Закрытый регламент выгрузки/удаления на синтетическом стенде их не изменяет; очистка исторических копий требует отдельного решения ([privacy-moderation.md](implementation/privacy-moderation.md)). |
| Счётчики лимитов и аренды загрузок | `_gurach_rate_limits`, `_gurach_upload_slots` | Ключи лимитов хранятся как SHA-256; аренда загрузки содержит `ownerId` владельца и случайный токен. Только серверный код лимитера и загрузки, в API и общий кеш не попадают. |
| Задания загрузки | `mediaoperations` | Содержат `ownerId`, имена исходных файлов, текст, метаданные и служебные ключи. Наружу через статус `GET /tracks/uploads/:operationId` отдаётся только ограниченный набор (`operationId`, `trackId`, `status`, безопасный `errorCode`, `existingTrackId`, `duplicateReason`) и только владельцу. |
| События кеша и слоты провайдеров | `cacheevents`, `metadata_provider_slots` | Не содержат личных данных, кроме идентификатора трека у события. Callback к Next защищён `CACHE_EVENT_SECRET`; слоты провайдеров — только служебные токены аренды и время. |

Публично доступные данные ограничены активным каталогом (метаданные, ссылки на медиа, счётчик `listens`), профилями (`username`, `displayName`, публичные действия) и опубликованными комментариями/плейлистами по явной ссылке. Владелец трека (`ownerId`) и метаданные из `CatalogMetadata` являются частью контракта `TrackDetail`; служебные и модерационные поля в него не входят.

## Медиахранилища и файлы

В MongoDB хранятся только ключи файлов (`tracks.audio`, `tracks.picture`, а также ключи в `mediaoperations`), а не содержимое медиа и не абсолютные пути. Публичные URL строятся приложением как `<PUBLIC_URL>/static/audio/<key>` и `<PUBLIC_URL>/static/picture/<key>`.

| Расположение | Содержимое | Доступ и особенности |
|---|---|---|
| `STATIC_DIR/audio/<uuid>.mp3` (по умолчанию `server/static`, в контейнере `/data/static/audio`) | Опубликованные аудиофайлы. Новые загрузки публикуют совместимый MP3 (192 кбит/с, 44,1 кГц, стерео); старые совместимые ключи и форматы сохраняются. | Раздаётся Nest по `/static/audio/...` только при наличии активного трека (`lifecycle: 'active'`) и отсутствии `moderationRemovedAt`. Поддерживаются GET/HEAD/Range, `Cache-Control: private, no-store`. Скачивание через `?download=<trackId>` доступно только для активного трека и проверяет допустимый формат ключа. |
| `STATIC_DIR/picture/<uuid>.<ext>` (`/data/static/picture`) | Публичные обложки (JPG/PNG/WebP/AVIF/GIF). | Раздаётся Nest по `/static/picture/...` с той же проверкой активного трека и модерации. При `?size=48\|96\|144` на лету строится квадратная WebP-миниатюра Sharp без увеличения маленьких исходников; готовые миниатюры не сохраняются, ответ имеет `private, no-store`. Оригинал обложки не изменяется. |
| `MEDIA_STAGING_DIR/<operationId>/` (по умолчанию `server/.local/media-staging`, в контейнере `/data/staging`, вне `STATIC_DIR`) | Закрытые входные файлы и манифест `operation.json`: `audio.upload`, `picture.upload`, временные `<leaseToken>.mp3`. | Каталог операции создаётся с правами `0700`, файлы — `0600`, не обслуживается веб-сервером. Содержит исходные загрузки, включая опубликованные фоновые (они нужны для учёта квоты и восстановления), и удаляется очисткой/удалением трека. Временные кодированные копии удаляются после публикации, ошибки и при восстановлении (`derivedCleaned`). |
| `deploy/compose.yml`, том `media` → `/data` | В контейнере API `/data/static` и `/data/staging` смонтированы из одного тома `media`. | Резервная копия должна включать MongoDB, `STATIC_DIR` и `MEDIA_STAGING_DIR` согласованно; восстановление — все три части вместе. `MEDIA_STAGING_DIR` обязан находиться вне `STATIC_DIR`; символические ссылки и небезопасные имена отклоняются. |

Пути и ограничения размеров задаются `STATIC_DIR`, `MEDIA_STAGING_DIR`, `PUBLIC_URL`, `UPLOAD_MAX_MB` и `FILE_POLICY`. Новые файлы получают UUID-имена и проверяются по расширению/сигнатуре; `MediaAccessMiddleware` отдаёт файл только при наличии активного трека с этим ключом и отсутствии пометки модерации. Для раздачи медиа нельзя обходить Nest напрямую через прокси/CDN. Подробности фоновой обработки и резервного копирования — в [описании медиа](implementation/background-media.md) и [руководстве по разработке](development.md).

## Проверка описания

Документ составлен по исходникам схем `server/src`, миграциям `server/src/scripts/migrations` и `docs/execution/migrations.md`; при расхождении с кодом приоритет имеют код и миграции. Снимки интерфейса для README находятся в [docs/screenshots](screenshots/README.md).
