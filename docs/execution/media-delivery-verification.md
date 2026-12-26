# Gurach. Проверка доставки медиа через HTTPS-прокси (PROD-16)

Срез от 26.12.2026. Follow-up к `f9ee27c6`: сценарий больше не содержит собственной копии HTTPS-прокси. По умолчанию он использует настоящий модуль PROD-05 из `scripts/ingress/` (`18d86da6`) и совместим с обновлённым service worker PROD-17 (`cacb5324`). [Требования PROD-16](../production-readiness.md#prod-16) · [Требования PROD-05](../production-readiness.md#prod-05) · [Фоновая обработка медиа](../implementation/background-media.md).

Все данные, ключи, медиафайлы, сертификаты и секреты синтетические и временные. MongoDB создаётся как одноразовый контейнер с уникальным именем/меткой, публикуется только на `127.0.0.1`, использует закреплённый локальный образ `mongo@sha256:0f64db83d5926400d1cbcbaf35fbf2b0dfa6a4eaa71e04a26481a38cd803b27b` и удаляется в `finally`. Внешние сети, реальные данные, рабочие тома, системный trust store и `/etc/hosts` не используются.

## Запуск в совместной версии

После слияния PROD-05 (`scripts/ingress/*`) и PROD-17 (`client/public/audio-cache-worker.js`) команда не требует ручной настройки прокси, сертификатов, CA, конфига или переменных окружения прокси:

```sh
. /tmp/gurach-gur-01-checks.HZyREB/env.sh
node scripts/verify-media-delivery.mjs --require-browser
```

Сценарий сам вызывает настоящие модули `scripts/ingress/stand-pki.mjs`, `config.mjs` и `serve.mjs` из корня репозитория: генерирует синтетический CA и сертификат `app.gurach.test`, временный `local-stand`-конфиг с TLS 1.3, `edge.secret` (`0600`) и маршрутами `/static/audio/`, `/static/picture/` на Nest, затем запускает `serve.mjs`. Порт Nest по умолчанию `5716`, прокси — `5717`, локальная loopback-обёртка для service worker — `5718` (переопределяются `PROD16_API_PORT`, `PROD16_PROXY_PORT`, `PROD16_BROWSER_PORT`). Предварительно должны быть установлены зависимости и собран `server/dist/main.js` (`npm ci --prefix server && npm run build --prefix server`) и `client/node_modules` с Playwright/Chromium; инструменты медиа берутся из `env.sh`.

Если `scripts/ingress/config.mjs`, `proxy.mjs`, `serve.mjs` или `stand-pki.mjs` отсутствуют, сценарий завершается с явной ошибкой и не подменяет их локальной копией. `--no-browser` отключает Chromium-шаг, `--keep` сохраняет песочницу, `--report <file>` пишет отчёт.

## Проверка в отдельной временной копии без фиксации модулей

В текущей ветке до слияния PROD-05/PROD-17 оригинальные файлы подкладываются только в отдельную приватную временную копию дерева и **не попадают в коммит**. Использованные оригиналы:

- `git archive 18d86da6 scripts/ingress` — неизменённые файлы PROD-05;
- `git show cacb5324:client/public/audio-cache-worker.js` — service worker PROD-17.

Воспроизводимая подготовка overlay-копии (после наличия follow-up коммита в `HEAD`; зависимости можно установить обычным `npm ci`, ниже показано переиспользование локальных `node_modules` и собранного `server/dist`):

```sh
umask 077
. /tmp/gurach-gur-01-checks.HZyREB/env.sh
tmp=$(mktemp -d /tmp/opencode/prod16-overlay-XXXXXX)
chmod 700 "$tmp"
git archive HEAD | tar -x -C "$tmp"
git archive 18d86da6 scripts/ingress | tar -x -C "$tmp"
git show cacb5324:client/public/audio-cache-worker.js > "$tmp/client/public/audio-cache-worker.js"
ln -s "$PWD/server/node_modules" "$tmp/server/node_modules"
ln -s "$PWD/client/node_modules" "$tmp/client/node_modules"
cp -a server/dist "$tmp/server/dist"
(cd "$tmp" && node scripts/verify-media-delivery.mjs --require-browser --report /tmp/opencode/prod16-overlay-report.json)
```

Сценарий сам копирует `docker/mongo/*` во временную песочницу с режимом `0644` для монтирования в контейнер, поэтому ручной `chmod` файлов overlay-копии не требуется.

### Результат follow-up прогона 26.12.2026

- Overlay-копия: `/tmp/opencode/prod16-overlay-9avPxn` (вне Git, `0700`).
- SHA-256 подложенных оригиналов совпали с коммитами: `scripts/ingress/proxy.mjs` — `369fe77376fb5f2e0c6df5607c0f81047852e1da6e272609d38250e886623c23`, `config.mjs` — `e197c330e968fde2e39408862a6acac751057cdfb0ac8dd34cc008fac071908d`, `serve.mjs` — `7e3a33cfffe666c920009aef6ba4cb993d50adbf7c2e3524ccd971df18e32110`; worker PROD-17 — `e61c2111fcacd5acc8003b196c3e2e2eb393c34575f63c28e12ff729a03df461`.
- Команда: `node scripts/verify-media-delivery.mjs --require-browser --report /tmp/opencode/prod16-overlay-report.json`.
- Результат: **10 passed, 0 skipped, 0 failed**, `status: pass`, `proxy.mode: repo-prod05-ingress`, `tlsVerified: true`. Отчёт вне коммита: `/tmp/opencode/prod16-overlay-report.json`.
- В браузерном шаге подтверждено поведение SW PROD-17: старые кэши `gurach-audio-v0/v1` удалены при активации, приватные пути `/api/private` и `/static/picture/private.png` не попали в Cache Storage, сохранённый Range-блок отдан offline с `Cache-Control: no-store` даже после удаления трека на сервере, первый онлайн-запрос получил `404` и очистил Cache Storage.

## Что проверяется

1. **Реальный Nest и Mongo.** Одноразовый MongoDB replica set с миграциями `001`–`012`, production-процесс `server/dist/main.js` с обязательными `PUBLIC_URL`, `CORS_ORIGINS`, `CACHE_EVENT_URL/SECRET`, `FIELD_ENCRYPTION_KEYRING_FILE`, `STATIC_DIR`, `MEDIA_STAGING_DIR`; синтетический администратор создаётся через `auth-provision`, вход — `POST /auth/login`.
2. **Старый формат и обложка.** Синтетический `audio.wav` + `picture.jpg`: `GET`/`HEAD`, `audio/wav`, `image/jpeg`, `206`, `Content-Range`, `Content-Length`, `Accept-Ranges`, `416` с `bytes */<size>`, `Cache-Control: private, no-store`, CORS с разрешённым `Origin` и `Expose-Headers`, отказ чужому `Origin`.
3. **Скачивание.** `?download=<id>` даёт `Content-Disposition: attachment` с очищенным именем; неверный ID отклоняется; после снятия/удаления — `404`.
4. **Модерация во время воспроизведения.** Начатый потоковый `Range`-ответ приостановлен; `POST /tracks/:id/unpublish` переводит трек в `deleting`/помечает модерацию. Файл ещё лежит на диске до worker, но новые `HEAD`/`GET Range`/обложка/скачивание/карточка сразу `404` с `private, no-store`; уже начатый ответ доигрывает исходные байты. `maintenance:once` переводит трек в `deleted`, удаляет публичные медиа и комментарии, завершает операцию и доставляет `track.deleted`.
5. **Фоновая загрузка и приватные оригиналы.** `POST /tracks/uploads` создаёт `202`; `MEDIA_STAGING_DIR/<operationId>` — `0700`, `audio.upload`/`picture.upload` — `0600`; оригинал вне `STATIC_DIR`. После `maintenance:once` публикуются MP3/обложка `0600`, временные `.pending-*` и производный MP3 в staging удалены, оригиналы сохранены в приватном каталоге. Через HTTPS-прокси проверяются `GET`/`HEAD`/`206`/`416`, хвостовой Range, CORS, скачивание, `image/png`, WebP-миниатюра `?size=96`, отказ недопустимого размера. 11 проб на staging-пути, `..`/`%2f`-traversal, прямые пути к оригиналам и неверный ID не возвращают `200` и байты оригиналов.
6. **Удаление и offline.** `DELETE /tracks/:id` сразу закрывает публичные URL; `maintenance:once` удаляет публичные MP3/обложку, приватный каталог staging и запись квоты. Chromium с реальным service worker сохраняет блок аудио, offline отдаёт сохранённые байты (в том числе после удаления на сервере — уже сохранённые байты нельзя гарантированно отозвать), первый следующий онлайн-запрос получает `404` и очищает Cache Storage.
7. **Файловые гарантии.** Проверяются фактические права staging/публичных файлов, отсутствие временных `.pending-*`, расположение staging вне `STATIC_DIR`, очистка публичных и приватных файлов, единый учёт квоты.

## Граница применимости и ограничения

- Выбранная схема — **одноузловая локальная файловая система**. Условные для перехода на несколько узлов требования карточки (совместимость общей ФС с распределёнными блокировками, fsync/атомарной публикацией/очисткой; объектный адаптер с контрольными суммами, безопасным переключением чтения и удалением неполных загрузок) в эту применимость не входят и не проверялись.
- Использованы синтетические `.test`-имена и локальный CA; реальные DNS, ACME/публичные сертификаты, CDN, firewall/security groups и закрытие прямых портов на хосте не проверялись.
- Полный публичный путь браузер → Next → Nest → Mongo → медиа, реальные пользовательские сессии/UI и другие браузеры не входят в этот сценарий (PROD-22/23). Браузерная проверка использует Chromium, реальный service worker и локальную same-origin HTTP-обёртку, которая проксирует запросы к фактическому HTTPS-прокси PROD-05.
- PROD-05 и PROD-17 в этой ветке ещё не слиты; проверка выполнена в overlay-копии с оригинальными файлами из `18d86da6` и `cacb5324`. После слияния точка повторного запуска — команда из раздела «Запуск в совместной версии» без ручных переменных/конфигов; сверить, что отчёт снова `status: pass`, `proxy.mode: repo-prod05-ingress`, `tlsVerified: true`, 10 проверок, а SHA модулей совпадают с указанными выше (при изменении модулей ожидаемо перепроверить сценарий).
- Уже полученные/сохранённые слушателем байты нельзя гарантированно отозвать: offline-тест это демонстрирует; после возврата онлайн первый запрос получает `404` и очищает Cache Storage, но копии вне контролируемого хранилища браузера/ОС не отзываются.
- Docker-образ MongoDB должен присутствовать локально; сценарий не тянет внешние образы. При отсутствии Playwright/Chromium браузерный шаг помечается `SKIP`, если не указан `--require-browser`.
