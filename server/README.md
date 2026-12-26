# Gurach · API

NestJS 12, Mongoose и MongoDB replica set. Сервер отвечает за сессии, каталог, операции с медиа, очереди, коллекции, социальные связи и фоновые задания. [OpenAPI](openapi.json) описывает контракт. Конфигурация читается в [env.ts](src/common/env.ts).

[Единая очередь](../docs/improvement-backlog.md) · [Отчёт проверки](../docs/execution/acceptance-report.md) · [Требования к эксплуатации](../docs/production-readiness.md)

## Локальный запуск

Из корня репозитория в Bash с Node из [.node-version](../.node-version), npm 11.19+ в пределах 11.x и Docker Compose v2 выполните команды ниже. Для медиа нужны ffmpeg, ffprobe, fpcalc и prlimit.

```bash
npm ci --prefix server
node scripts/dev-db.mjs up
cd server
set -a && source ../.local/mongo/app.env && set +a
PUBLIC_URL=http://localhost:5000 CORS_ORIGINS=http://localhost:3000 npm run start:dev
```

`/health/live` проверяет процесс. `/health/ready` требует writable primary, версии миграций и индексы. На новой dev-базе без инициализации ожидается 503. См. [подготовку БД](../docs/development.md#миграции) и [порядок репетиции](../docs/execution/migrations.md). Отдельный [установщик](../docs/installation.md) инициализирует пустую базу автоматически.

## Проверки

Из корня репозитория выполните следующие команды. Для сверки типов также установите зависимости клиента.

```bash
npm ci --prefix client
npm test --prefix server
npm run typecheck --prefix server
npm run tools:check-config --prefix server
npm run lint --prefix server
npm run build --prefix server
npm run contracts:check --prefix server
npm run test:isolated --prefix server
```

`test:isolated` создаёт одноразовый Mongo replica set. Прямой `test:integration` требует отдельной тестовой базы. После намеренного изменения DTO обновите `openapi.json` через `npm run openapi:generate --prefix server`, затем типы через `npm run api:generate --prefix client` и повторите сверку.

## Эксплуатация

- [Регистрация, восстановление, квоты и модерация](../docs/implementation/controlled-registration.md)
- [Фоновая обработка и восстановление файлов](../docs/implementation/background-media.md)
- [Согласованное резервирование и восстановление](../docs/implementation/backup-restore.md)
- [Редактирование метаданных](../docs/implementation/track-metadata.md) и [выбор каталогов](../docs/design/track-metadata-autofill.md)
- [Друзья](../docs/execution/friends.md), [уведомления](../docs/execution/notifications.md) и [плейлисты](../docs/development.md#приватные-плейлисты)
