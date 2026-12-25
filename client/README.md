# Gurach · клиент

Next.js 16 App Router, React 19, MUI и TypeScript. Страницы в `app/(main)` используют общий плеер. Серверные компоненты и обработчики `app/api` обращаются к Nest через `lib/server`. Типы `lib/api/schema.d.ts` генерируются из [OpenAPI](../server/openapi.json).

[Единая очередь](../docs/improvement-backlog.md) · [Результаты проверки](../docs/execution/acceptance-report.md) · [Подготовка к эксплуатации](../docs/production-readiness.md)

## Запуск

Команды выполняются из корня репозитория. Сначала запустите [API и MongoDB](../docs/development.md#как-запустить). Версия Node указана в [.node-version](../.node-version).

```bash
npm ci --prefix client
API_URL=http://localhost:5000 APP_ORIGIN=http://localhost:3000 npm run dev --prefix client
```

Откройте [localhost:3000](http://localhost:3000). `API_URL` нужен серверу Next. `APP_ORIGIN` должен совпадать с адресом браузера. Адреса медиа приходят от Nest. Переменные описаны в [руководстве](../docs/development.md#настройки).

## Проверки

```bash
npm test --prefix client
npm run typecheck --prefix client
npm run lint --prefix client
npm run api:check --prefix client
API_URL=http://127.0.0.1:5000 npm run build --prefix client
(cd client && npx playwright install --with-deps chromium)
env -u API_URL CI=1 npm run test:e2e --prefix client
env -u API_URL CI=1 npm run test:e2e:https --prefix client
```

Последние две команды используют Chromium и тестовый API. HTTPS-сценарий также требует OpenSSL. После согласованного изменения серверного контракта обновите типы через `npm run api:generate --prefix client`. Проверяйте дрейф до перегенерации.

## Интерфейс

- [Языки EN/RU](../docs/implementation/localization.md) и [локальный Onest Variable](app/fonts/README.md). Латиница и кириллица загружаются через `next/font/local` из одного WOFF2 с весами 100–900.
- [Тема и приёмка](../docs/design/warm-analog-editorial-acceptance.md), [палитра обложки](../docs/design/fullscreen-artwork-theme.md) и [эксперименты](../docs/design/strange-music-lab.md).
- [Главная](../docs/implementation/home.md), [загрузка](../docs/implementation/background-media.md) и [подбор метаданных](../docs/design/track-metadata-autofill.md).
