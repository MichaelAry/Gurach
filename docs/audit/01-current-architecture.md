# Фактическая архитектура

# Собственные приложения и границы

Два самостоятельных npm-пакета, два lock-файла, отдельные сборки. Клиент — Next.js App Router, React, MUI/Emotion и локальный шрифт, Tailwind/Turbopack. Сервер — NestJS с Express, Mongoose и native MongoDB driver. Mongo replica set поддерживает транзакции. FFmpeg/ffprobe, Chromaprint и Sharp выполняют медиаоперации. Официальное поведение версий сверялось по [Next.js v16.4.5](https://github.com/vercel/next.js/releases/tag/v16.4.5), [NestJS](https://docs.nestjs.com/), [Mongoose 9](https://mongoosejs.com/docs/guide.html) и [Node v24](https://nodejs.org/docs/latest-v24.x/api/).

```mermaid
flowchart LR
   U[Браузер и HTMLAudioElement]
   W[Service Worker]
   N[Next App Router и BFF]
   A[NestJS и Express]
   B[(MongoDB rs0)]
   M[Обработчик медиа и outbox внутри Nest]
   S[(STATIC_DIR и MEDIA_STAGING_DIR)]
   P[MusicBrainz, Cover Art Archive, опциональный Last.fm]
   U --> N
   U -->|GET HEAD Range| A
   U --> W
   W -->|HEAD Range| A
   N -->|Внутренний HTTP, Bearer| A
   A --> B
   A --> S
   A --> M
   A --> P
   M --> B
   M --> S
   M -->|callback тегов| N
```

| Слой | Зафиксированные версии |
|---|---|
| Runtime | Node 24.21.0, npm 11.19.0 |
| Клиент | Next 16.4.5, React 19.3.0, MUI 9.5.0, TypeScript 5.9.3 |
| API | Nest core/common 12.1.0, platform-express 12.4.0, Mongoose 9.10.2, MongoDB driver 7.6.0, Multer 2.0.2, Sharp 0.35.5, TypeScript 6.0.3 |
| Тесты | Vitest 4.1.12, Playwright 1.65.0. В изолированной Mongo проверен сервер 8.3.17 по buildInfo. |

| Запрос или действие | Цепочка выполнения и инвариант |
|---|---|
| Каталог | `/tracks` → `getTracksPage` → Nest `getPage` → активный lifecycle, проекция, курсор по _id → mapper → React. Поиск через BFF переключает scoped курсор при смене фильтров. |
| Вход | Login route проверяет Origin → Nest аутентифицирует пароль → сессия хранит хеш токена → BFF выставляет HttpOnly cookie и отправляет токен в Nest как Bearer → guard пересчитывает контекст пользователя. |
| Очередь | Layout монтирует PlayerProvider и store. Гость использует версионную локальную запись, Locks и BroadcastChannel. Аккаунт использует BFF/QueueService, ревизию, mutation ID, транзакционные гарантии на уровне атомарной записи и пакетный resolve. Первый GET аккаунта может записать очередь. |
| Социальные функции | BFF → session/role guard → Friends, Users, Notifications, Playlists, Account, Comment и Home. Локализованные DTO и versioned cursors защищают границы выборки. Ленту построят accepted и unblocked связи. |
| Загрузка | Форма → потоковый multipart Next → guard и admission Nest → закрытый staging → валидация контейнера и обложки, fingerprint, FFmpeg → ФС → транзакция / outbox → Next cache events → карточка и аудио через media guard. |
| Прослушивание | Browser audio читает публичную ссылку, worker может подогреть фрагмент, PlayerProvider отслеживает прослушивание. У аккаунта запись и increment связаны Mongo-транзакцией и уникальным playbackId. |
| Миграции и выпуск | Скрипты .tools скрипты, журнал preflight/apply/verify, readiness требует writable primary, схему и индексы. Compose содержит setup, api, client и Mongo на томах. Закреплённый digest Mongo использован в тестах. |

Области самостоятельны на уровне функциональных модулей. TrackService объединяет домен и инфраструктуру публикации, а состояние плеера объединяет транспорт и UI. Наиболее узкие границы отказа — Mongo для авторизации, метаданных выдачи и транзакций, локальные тома для медиа, один процесс обработки на экземпляр API. Рекомендации сохраняют модульный монолит.

## Доказательства и продолжение

[server/src/app.module.ts:23](../../server/src/app.module.ts#L23) · [server/src/main.ts:11](../../server/src/main.ts#L11) · [client/app/(main)/layout.tsx:15](../../client/app/%28main%29/layout.tsx#L15) · [client/lib/server/backend.ts:60](../../client/lib/server/backend.ts#L60) · [server/src/track/track.service.ts:66](../../server/src/track/track.service.ts#L66) · [server/src/maintenance/maintenance.service.ts:148](../../server/src/maintenance/maintenance.service.ts#L148) · [deploy/compose.yml:2](../../deploy/compose.yml#L2) · [client/package-lock.json:1](../../client/package-lock.json#L1) · [server/package-lock.json:1](../../server/package-lock.json#L1)

Матрица требований [02](35-requirements-matrix.md#section-02). Карточки [AUDIT-001](33-risk-register.md#audit-001), [AUDIT-003](33-risk-register.md#audit-003), [AUDIT-005](33-risk-register.md#audit-005), [AUDIT-012](33-risk-register.md#audit-012), [AUDIT-015](33-risk-register.md#audit-015), [AUDIT-026](33-risk-register.md#audit-026).
