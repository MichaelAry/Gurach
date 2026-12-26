# Gurach. Проверка доставки медиа через HTTPS-прокси (PROD-16)

Срез от 26.12.2026. Сценарий проверяет реальный локальный процесс Nest в production-режиме и одноразовый MongoDB replica set за HTTPS-прокси. [Требования PROD-16](../production-readiness.md#prod-16) · [Требования PROD-05](../production-readiness.md#prod-05) · [Фоновая обработка медиа](../implementation/background-media.md).

Все данные, ключи, медиафайлы, сертификаты и секреты в сценарии синтетические и временные. Контейнер MongoDB создаётся с уникальным именем/меткой, публикуется только на `127.0.0.1`, использует закреплённый локально образ `mongo@sha256:0f64db83d5926400d1cbcbaf35fbf2b0dfa6a4eaa71e04a26481a38cd803b27b` и удаляется в `finally`. Внешние сети, реальные данные, рабочие тома, системный trust store и `/etc/hosts` не используются.

## Запуск

```sh
. /tmp/gurach-gur-01-checks.HZyREB/env.sh
node scripts/verify-media-delivery.mjs --require-browser
```

По умолчанию используются отдельные loopback-порты `5716` (Nest), `5717` (HTTPS-прокси) и `5718` (локальная страница-обёртка для service worker). Их можно переопределить `PROD16_API_PORT`, `PROD16_PROXY_PORT`, `PROD16_BROWSER_PORT`. Для полного отчёта: `--report <file>`; для сохранения временного каталога при разборе: `--keep`.

Сценарий требует локально установленные `ffmpeg`, `ffprobe`, `fpcalc`, `prlimit`, `openssl`, Docker с доступным закреплённым образом MongoDB, собранный `server/dist` (`npm run build --prefix server`) и установленный Playwright/Chromium в `client/node_modules`. При отсутствии Playwright/Chromium браузерный шаг честно помечается `SKIP` (если не указан `--require-browser`). `--no-browser` оставляет только HTTP-проверки.

## Что проверяется

1. **Реальный Nest и Mongo.** Временный MongoDB replica set с миграциями `001`–`012`, production-процесс `server/dist/main.js` с обязательными `PUBLIC_URL`, `CORS_ORIGINS`, `CACHE_EVENT_URL/SECRET`, `FIELD_ENCRYPTION_KEYRING_FILE`, `STATIC_DIR` и `MEDIA_STAGING_DIR`; синтетический администратор создаётся через `auth-provision`, вход идёт через `POST /auth/login`.
2. **Старый формат и обложка.** Синтетический трек с `audio.wav` и `picture.jpg`: `GET`/`HEAD`, `audio/wav`, `image/jpeg`, `206`, `Content-Range`, корректный `Content-Length`, `Accept-Ranges`, `416` с `bytes */<size>`, `Cache-Control: private, no-store`, CORS с разрешённым `Origin` и `Expose-Headers`, отсутствие разрешающего CORS для чужого `Origin`.
3. **Скачивание.** `?download=<id>` возвращает `Content-Disposition: attachment` с очищенным именем; неверный ID отклоняется; после снятия или удаления — `404`.
4. **Модерация во время воспроизведения.** Начатый потоковый `Range`-ответ приостанавливается клиентом, затем администратор вызывает `POST /tracks/:id/unpublish`. Файл ещё лежит на диске до запуска worker, но новые `HEAD`/`GET Range`/обложка/скачивание и карточка трека сразу получают `404` с `private, no-store`; уже начатый ответ доигрывает исходные байты. `maintenance:once` переводит трек в `deleted`, удаляет публичные медиа и комментарии, освобождает/завершает операцию и доставляет событие `track.deleted`.
5. **Фоновая загрузка и приватные оригиналы.** `POST /tracks/uploads` создаёт операцию `202`; каталог `MEDIA_STAGING_DIR/<operationId>` имеет режим `0700`, `audio.upload`/`picture.upload` — `0600`; оригинал сохраняется вне `STATIC_DIR`. После `maintenance:once` публикуются MP3 и обложка с режимом `0600`, временные `.pending-*.upload` и производный MP3 в staging удалены, оригиналы остаются в приватном каталоге. Через HTTPS-прокси проверяются `GET`/`HEAD`/`206`/`416`, хвостовой Range, CORS, скачивание, `image/png`, WebP-миниатюра `?size=96` и отказ на недопустимый размер. 11 проб на staging-пути, `..`/`%2f`-traversal, прямые пути к оригиналам и неверный ID не возвращают `200` и не отдают байты оригиналов.
6. **Удаление и offline.** `DELETE /tracks/:id` сразу закрывает публичные URL; `maintenance:once` удаляет публичные MP3/обложку, приватный каталог staging и запись квоты. В Chromium локальная loopback-страница-обёртка (тот же origin) подключает реальный `client/public/audio-cache-worker.js` и проксирует запросы к фактическому HTTPS-прокси: service worker сохраняет блок аудио, затем при `offline` отдаёт уже сохранённые байты; после удаления трека на сервере сохранённые байты **продолжают отдаваться offline** (их нельзя гарантированно отозвать), а первый следующий онлайн-запрос получает `404`, очищает Cache Storage и последующий запрос также не обслуживается.
7. **Файловые гарантии.** Проверяются фактические права staging/публичных файлов, отсутствие временных файлов после публикации, расположение staging вне `STATIC_DIR`, очистка публичных и приватных файлов, единый учёт квоты. Сценарий не заменяет проверку общей ФС нескольких узлов, блокировок и объектного адаптера (см. ограничения).

## Проверка с фактическим модулем прокси PROD-05

Модуль PROD-05 извлечён из `git archive 18d86da6` в приватную временную папку вне дерева (файлы не добавлены в коммит PROD-16): `scripts/ingress/*` и `deploy/ingress/stand.config.json`. Для запуска использовался настоящий `scripts/ingress/proxy.mjs` через `scripts/ingress/serve.mjs`, синтетический PKI из `scripts/ingress/stand-pki.mjs` (локальный CA, leaf для `app.gurach.test`, TLS 1.3) и временный конфиг `environment: local-stand`: HTTPS `127.0.0.1:5717`, upstream `nest` и `next` направлены на локальный Nest `127.0.0.1:5716` (Next в PROD-16 не участвует), маршруты `/static/audio/` и `/static/picture/` — на Nest с `GET/HEAD`, `/health`, `/metrics`, `/api/internal` и прочие `/static/` отклоняются, edge-секрет — приватный файл `0600`.

Команда прогона с фактическим прокси (пути к извлечённому модулю — временные):

```sh
PROD16_EXTERNAL_PROXY_URL='https://app.gurach.test:5717' \
PROD16_PROXY_CONNECT_HOST='127.0.0.1' \
PROD16_PROXY_HOST='app.gurach.test' \
PROD16_PROXY_CA='<extracted>/state/pki/public-ca/ca.crt' \
PROD16_PROXY_COMMAND='node <extracted>/scripts/ingress/serve.mjs --config <extracted>/state/config.json' \
PROD16_API_PORT=5716 PROD16_PROXY_PORT=5717 \
node scripts/verify-media-delivery.mjs --require-browser --report /tmp/opencode/prod16-actual-proxy-report.json
```

Результат прогона 26.12.2026: **10 passed, 0 skipped, 0 failed**, `proxy.mode=external`, `tlsVerified=true` (цепочка синтетического CA проверена), браузерный offline-сценарий пройден. Проверены все пункты 1–7 выше через фактический потоковый прокси PROD-05; извлечённые файлы PROD-05 в коммит не попали.

## Точка повторного запуска после интеграции PROD-05

После слияния PROD-05 (`scripts/ingress/` уже в дереве) повторять тот же сценарий с конфигурацией прокси из репозитория:

1. Запустить фактический `node scripts/ingress/serve.mjs --config <reviewed-config>` с `environment: local-stand`, `listeners.https.host=127.0.0.1`, `listeners.https.port=5717`, сертификатом для тестового имени (например `app.gurach.test`) и маршрутами `/static/audio/` и `/static/picture/` (`GET`/`HEAD`, streaming) на `upstreams.nest` = `127.0.0.1:5716`; `/health`, `/metrics`, `/api/internal` и прочие `/static/` должны оставаться запрещены. Не дублировать файлы PROD-05 в изменениях PROD-16.
2. Выполнить:

```sh
. /tmp/gurach-gur-01-checks.HZyREB/env.sh
PROD16_EXTERNAL_PROXY_URL='https://app.gurach.test:5717' \
PROD16_PROXY_CONNECT_HOST='127.0.0.1' PROD16_PROXY_HOST='app.gurach.test' \
PROD16_PROXY_CA='<reviewed-config-pki>/public-ca/ca.crt' \
PROD16_PROXY_COMMAND='node scripts/ingress/serve.mjs --config <reviewed-config>' \
PROD16_API_PORT=5716 PROD16_PROXY_PORT=5717 \
node scripts/verify-media-delivery.mjs --require-browser --report /tmp/opencode/prod16-after-integration.json
```

3. Убедиться, что отчёт содержит `status: pass`, `proxy.mode: external`, `tlsVerified: true`, 10 проверок включая `browser-offline-cache-during-deletion`, и что в `git status` нет файлов конфигурации/PKI/временных артефактов. Если порт или имя отличаются от примера, изменить `PROD16_API_PORT`/`PROD16_PROXY_PORT`/`PROD16_PROXY_HOST` и соответствующие поля конфига PROD-05; `PROD16_API_PORT` должен совпадать с `upstreams.nest.port`.

## Ограничения и что не доказано

- Проверка выполнена на одной локальной машине: совместимость общей файловой системы нескольких узлов (распределённые блокировки, fsync на сетевой ФС, атомарная публикация и очистка при нескольких API/worker) и объектный адаптер с проверкой контрольных сумм, безопасным переключением чтения и удалением неполных загрузок не реализованы и не проверены.
- Использованы синтетические `.test`-имена и локальный CA; реальные DNS, ACME/публичные сертификаты, CDN, firewall/security groups и закрытие прямых портов на хосте не проверялись.
- Полный публичный путь браузер → Next → Nest → Mongo → медиа и реальные пользовательские сессии/UI не входят в этот сценарий (это PROD-22/23); браузерная проверка offline использует Chromium, реальный service worker клиента и локальную same-origin обёртку над фактическим HTTPS-прокси, но не полную страницу Next.
- PROD-05 ещё не интегрирован в это дерево; фактический прокси проверен из приватного `git archive 18d86da6`. Точка повторного запуска описана выше.
- Уже полученные/сохранённые слушателем байты нельзя гарантированно отозвать: локальный offline-тест это демонстрирует; после возврата онлайн первый запрос получает `404` и очищает Cache Storage, но копии вне контролируемого хранилища браузера/ОС не отзываются.
- Docker-образ MongoDB должен присутствовать локально; сценарий намеренно не тянет внешние образы. В CI без образа/Playwright шаги будут пропущены или завершатся с понятной ошибкой доступа к локальному окружению.
