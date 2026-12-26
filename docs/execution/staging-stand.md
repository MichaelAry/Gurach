# Изолированный стенд проверки (PROD-04)

Стенд поднимает отдельные Next.js, NestJS и MongoDB replica set `rs0` из версионируемой конфигурации `deploy/stand/`. Он нужен для воспроизводимых проверок на синтетических данных: у стенда свои имя Docker-проекта, сеть, тома, локальные образы, loopback-порты и сгенерированные ключи. Локальные `.env`, `.local/mongo/` и рабочие базы не читаются.

## Интерфейс

Все команды выполняются из корня репозитория:

```bash
node scripts/stand.mjs up [--name <id>] [--mode direct|tls] [--ingress-allow-host <name>]... [--build] [--rebuild]
node scripts/stand.mjs status --name <id> [--json]
node scripts/stand.mjs state --name <id> [--json]
node scripts/stand.mjs ready --name <id>
node scripts/stand.mjs verify --name <id> [--json]
node scripts/stand.mjs stop --name <id>
node scripts/stand.mjs down --name <id>
node scripts/stand.mjs destroy --name <id>
node scripts/stand.mjs reset --name <id>
node scripts/stand.mjs logs --name <id> [service] [--tail N]
node scripts/stand.mjs config:check --name <id>
node scripts/stand.mjs config:check --env-file <path>
```

- Имя стенда — `[a-z0-9][a-z0-9-]{1,22}[a-z0-9]`; без `--name` генерируется `staging-xxxxxxxx`. Имена, порты и ключи существующих стендов не переиспользуются.
- `up` создаёт состояние в `.local/stand/<id>/` (`stand.env` и `state.json`, права `0600`), выбирает свободные loopback-порты, генерирует уникальный `GURACH_STAND_ID` и независимые секреты, включая обязательный для production keyring личных полей `GURACH_FIELD_KEYRING_B64` и отдельный `GURACH_MONGO_MIGRATOR_PASSWORD`, собирает уникальные локальные образы `gurach-stand-<id>-{api,client}:local` из закреплённых `GURACH_NODE_IMAGE`/`GURACH_MONGO_IMAGE` (`deploy/base-images.env`) и ревизии `GURACH_SOURCE_REVISION` с ownership- и OCI-метками, поднимает compose-проект `gurach-stand-<id>` (включая read-only `roles` и `setup`) и ждёт liveness/readiness и healthy-состояния. По умолчанию режим `direct` (прямые loopback-порты API/web); `--mode tls` включает opt-in TLS-прокси. В TLS-режиме повторяемый `--ingress-allow-host <name>` заранее добавляет разрешённый сервисный хост в стартовую `internalPolicy` ingress; hot reload не может менять эту сетевую политику.
- `state --json` печатает только несекретные сведения: `id`, `mode`, имя проекта/сети, порты, URL, имена образов/томов, пути к `stand.env` и `state.json`, а в TLS-режиме — `ingress` с публичным `.test`-хостом, loopback-портами, каталогом конфигурации/секрета/CA и сертификатами. Секреты не выводятся; для операций другого инструмента их можно прочитать из `stand.env` (владелец `0600`).
- `stop` последовательно останавливает `ingress` (в TLS-режиме), `client`, `api`, `setup`, `roles`, `mongodb` с graceful-таймаутом, сохраняя тома и ключи. `down` дополнительно удаляет контейнеры и сеть. `destroy` сначала проверяет точные метки `gurach.stand.name`, `gurach.stand.id`, `gurach.stand.managed`, `gurach.stand.role` и compose-проект у контейнеров, сети, томов и образов, и только затем удаляет контейнеры/сеть, а тома и образы — поштучно после повторной проверки владения. Чужие или переиспользовавшие имя/проект ресурсы не удаляются: операция завершается ошибкой до первого изменения. `reset --name <id>` делает `destroy` и новый `up` с новыми ключами и данными.
- `verify` проверяет конфигурацию, владение Docker-ресурсами (включая `id` и роли), закреплённые образы/ревизию и метки сборки, sha256-digest MongoDB, read-only `roles` и его фактические гранты, ресурсные лимиты, права, readiness, обязательный keyring только у API/setup, отсутствие root/migrator-секретов и Mongo-key в API/client, ролевую раскладку секретов PROD-06, CSP/HSTS/nonce, вход/MFA, выбор активного ключа keyring, точный набор миграций из runtime registry, отсутствие пересечений с dev-состоянием и другими стендами. Ненулевой код возврата означает провал любой проверки.

## Воспроизводимый запуск с нуля

```bash
node scripts/stand.mjs up --name check01
node scripts/stand.mjs verify --name check01
curl http://127.0.0.1:<webPort>/health/live    # из state.json
curl http://127.0.0.1:<webPort>/health/ready
node scripts/stand.mjs stop --name check01
node scripts/stand.mjs up --name check01       # те же ключи, тома и данные
node scripts/stand.mjs destroy --name check01  # чистое удаление только своих ресурсов
```

Установочный `install.sh` и `deploy/compose.yml` не меняются. Начальный администратор стенда — `gurach`, пароль генерируется в `stand.env` как `GURACH_INITIAL_PASSWORD` (в лог не выводится).

## Границы окружений и изоляция

| Окружение | Проект/имена | Данные | Ключи и порты |
| --- | --- | --- | --- |
| Dev Mongo | `scripts/dev-db.mjs`, `.local/mongo/` | `.local/mongo/app.env`, том `gurach-devdb` | фиксированный loopback `27028` |
| CI integration | `scripts/test-db.mjs`, одноразовый `gurach-test-*` | одноразовая БД `gurach_test_*` | случайный loopback-порт, случайный keyfile, очистка контейнера |
| Стенд PROD-04 | `scripts/stand.mjs`, `gurach-stand-<id>`, сеть `<project>_stand`, тома `<project>_{database,media}` | том (`database`) + том (`media`, включая `/data/staging`), тома не разделяются с dev/CI | свободные loopback-порты `127.0.0.1:<port>`, генерируемые независимые пароли/секреты/keyfile, уникальные образы |
| Production/install | `deploy/compose.yml` и установочный `install.env` | собственные тома установки | собственные адреса, ключи и домены; изменения стенда их не затрагивают |

Проверки конфигурации до запуска (`scripts/lib/stand-config.mjs`, тесты `scripts/stand-config.test.mjs`):

- обязательные переменные и форматы секретов (длины/алфавит, 3 независимых пароля БД — `GURACH_MONGO_ROOT_PASSWORD`, `GURACH_MONGO_APP_PASSWORD`, `GURACH_MONGO_MIGRATOR_PASSWORD`, начальный пароль, `CACHE_EVENT_SECRET`, `BFF_PROXY_SECRET`, `EDGE_PROXY_SECRET`, `GURACH_MONGO_KEY`, `GURACH_STAND_ID` и обязательный `GURACH_FIELD_KEYRING_B64` формата `{"active":"v1","keys":{"v1":"<32 bytes>"}}`);
- `GURACH_NODE_IMAGE`/`GURACH_MONGO_IMAGE` обязаны быть неизменяемыми ссылками с `@sha256:<64 hex>`, `GURACH_SOURCE_REVISION` — 40-символьной git-ревизией; `up`/`verify` сверяют их с `deploy/base-images.env`, фактическими digest/ID образов и OCI-метками;
- все секреты, включая keyring и пароль migrator, попарно различны и не совпадают с dev-секретами `.local/mongo/`;
- `GURACH_API_PUBLIC_URL` совпадает с loopback-портом API, `GURACH_WEB_ORIGIN` — с портом web, `CORS_ORIGINS` совпадает с origin web, внутренние `API_URL`/`CACHE_EVENT_URL` направлены на сервисы compose, порты не совпадают и не заняты зарезервированными dev/CI-портами;
- `PUBLIC_REGISTRATION_ENABLED=false`; внешние ключи и каналы уведомлений (`LASTFM_API_KEY`, `THEAUDIODB_API_KEY`, `DISCOGS_TOKEN`, `RECOVERY_DELIVERY_URL`, `RECOVERY_DELIVERY_SECRET`) на синтетическом стенде запрещены;
- лимиты CPU/RAM/pids проверяются по диапазонам до старта; при запуске также проверяется занятость портов и коллизии Docker-имён/меток.

Сервер дополнительно проверяет `CORS_ORIGINS` как список точных origin без путей/учётных данных, а Next-проверка готовности валидирует `API_URL`, точный `APP_ORIGIN`, загрузку ролевых секретов через PROD-06 (включая `*_FILE` и окно `*_PREVIOUS`) и парность proxy-секретов. Секреты `CACHE_EVENT_SECRET` (api+web), `BFF_PROXY_SECRET` (api+web) и `EDGE_PROXY_SECRET` (только web) передаются раздельно; обязательный `FIELD_ENCRYPTION_KEYRING_BASE64` получают только API и setup, остальные роли его не видят.

## Роли MongoDB, миграции и проверки безопасности

- `mongodb` запускается на закреплённом `GURACH_MONGO_IMAGE` под непривилегированным `mongodb`, хранит данные в томе `database`, а `MONGO_INITDB_ROOT_*` и `MONGO_MIGRATOR_*` передаются только ему и сервису `roles`. Объявленные в mongo-образе `VOLUME` (`/data/configdb` и `/data/db`) перекрыты ограниченными tmpfs, чтобы стенд не оставлял anonymous-тома.
- `roles` — одноразовый read-only сервис на том же mongo-образе под UID 999 с `cap_drop: [ALL]`, без портов, media/db-томов и секретов приложения; единственное монтирование — read-only `docker/mongo/ensure-users.js` в `/opt/ensure-users.js`. Он ждёт healthy `mongodb` и идемпотентно создаёт роль `gurachRuntime` (минимальные CRUD/чтение метаданных), пользователя приложения `gurach_app` с этой ролью и `gurach_migrator` с `readWrite`/`dbAdmin` только на `gurach`; в логах нет секретов, а `verify` сверяет фактические гранты через `usersInfo`/`rolesInfo`.
- `setup` зависит от успешного завершения `roles` и получает отдельный `MIGRATOR_MONGODB_URI`; `api` использует только `MONGODB_URI` пользователя `gurach_app`; `client` не получает ни одного DB/keyring-секрета. `verify` проверяет отсутствие root/migrator-паролей, `GURACH_MONGO_KEY` и пользовательского keyring в `api`/`client` и раздельную раскладку секретов.
- `verify` импортирует `migrationDefinitions` из собранного runtime API (`dist/scripts/migrations/registry.js`), сверяет точные `id`/`version`/`status: completed` со всеми документами `_gurach_migration_state` и печатает `migrations: completed=N/N`. Число миграций не захардкожено: проверка проходит и на базе с текущим registry, и на тестовой копии с финальными Mongo-коммитами (`013`–`015`, всего 14 записей).
- В обоих режимах `verify` проверяет production CSP без внутренних upstream-имён и `unsafe-eval`, совпадение nonce в CSP и HTML, ограничительную CSP API, заголовки безопасности; direct-режим ожидает loopback media-origins без `upgrade-insecure-requests`/HSTS, TLS — `upgrade-insecure-requests` и HSTS только от ingress. Также проверяются вход `gurach` с cookie сессии, `/api/auth/me`, `403` при подтверждении оператора без MFA, `401` для `mfa/setup` без сессии и выбор активного ключа keyring для шифрования полей.

## Режимы прямого loopback и opt-in TLS

```bash
# Прямой режим по умолчанию: только 127.0.0.1:<api>/<web>.
node scripts/stand.mjs up --name direct01
node scripts/stand.mjs verify --name direct01

# Opt-in TLS: синтетический локальный CA, HTTPS на app.<id>.gurach.test:<port>.
node scripts/stand.mjs up --name tls01 --mode tls
node scripts/stand.mjs verify --name tls01
curl --resolve app.tls01.gurach.test:<httpsPort>:127.0.0.1 \
  --cacert .local/ingress/tls01/pki/ca/ca.crt \
  https://app.tls01.gurach.test:<httpsPort>/
```

- В обычном режиме `compose.override.yml` не подключается: API и web доступны только на своих loopback-портах, `verify` проверяет их liveness/readiness и каталог, а контейнера `ingress` нет в проекте.
- В TLS-режиме `up` генерирует синтетический CA и leaf-сертификат для `app.<id>.gurach.test` через `openssl` в `.local/ingress/<id>/pki` (без системного trust store и без реального DNS), пишет приватные `ingress.config.json` и `edge.secret` (`0600`, каталоги `0700`) и передаёт `role=ingress` контейнеру с закреплённым образом web-сервиса (`docker image ID` проверяется `verify`). Образ `ingress` запускается не-root UID/GID текущего пользователя (`GURACH_INGRESS_UID`/`GID`), с read-only корнем, `cap_drop ALL`, `no-new-privileges`, лимитами CPU/RAM/pids/tmpfs, только read-only bind `scripts/ingress` → `/opt/ingress` и `.local/ingress/<id>` → `/run/ingress`; секреты приложения ему не передаются через env.
- В TLS-режиме прямые host-публикации `api`/`client` закрыты; наружу на loopback опубликованы только `ingress` HTTPS/HTTP порты. `/health*`, `/metrics*`, `/api/internal*` и посторонние `/static/*` через ingress возвращают `404`; `verify` проверяет health внутри контейнеров, а публично — главную, `/api/tracks`, вход `gurach` через `/api/auth/login`, cookie `__Host-gurach_session`, `/api/auth/me`, CSP/HSTS/nonce, запрет подтверждения без MFA и key selection.

## Ресурсы, права и readiness

- Все контейнеры работают с `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges:true`; у MongoDB оставлены только минимальные capabilities для запуска `mongod` под непривилегированным пользователем. Долгоживущие процессы API/Next работают под `node`, PID 1 MongoDB — под `mongodb`, `roles` — под UID 999, `ingress` в TLS-режиме — под непревилегированным UID/GID хоста (проверяется `verify`).
- Для каждого сервиса заданы `cpus`, `mem_limit`, равный `memswap_limit` и `pids_limit`; `/tmp` (и `/app/.next/cache` у Next) — ограниченные tmpfs с `size=`, `nosuid`, `nodev`, `noexec`. `roles` получает 0.5 CPU/256 MiB/128 pids и tmpfs для `/data/db`/`/data/configdb`, поэтому `mongosh` не убивается OOM и не создаёт тома; JSON-логи ограничены размером и числом файлов.
- API и setup монтируют только том `media` в `/data`; MongoDB — только `database` в `/data/db`; bind-монты скриптов только read-only. Docker socket и dev-каталоги не монтируются. `verify` проверяет запись `node` в `/data/static` и `/data/staging`, режим `/data/staging` `700` и read-only корень приложения.
- Liveness и readiness разделены: API — `/health/live` и `/health/ready` (проверка writable primary, миграций и индексов), Next — `/health/live` и `/health/ready` (проверка конфигурации и доступности readiness API). Оба отдают `Cache-Control: no-store`.
- При `SIGTERM`/`SIGINT` Nest переводит `/health/ready` в `503`, сохраняет `/health/live` `200`, отклоняет новые запросы `503` с `Retry-After`, ждёт активные запросы (`SHUTDOWN_DRAIN_MS`/`SHUTDOWN_DRAIN_DELAY_MS`), затем закрывает приложение (включая ожидание текущего прохода обслуживания). Next штатно ждёт активные запросы при закрытии; `stop` сначала останавливает web, затем API, затем MongoDB.

## Фундамент для PROD-05 и PROD-22

- **PROD-05:** реализован opt-in режим `--mode tls`: тот же `state --json`/`stand.env` дополняется `mode`/`ingress`, версионируемый `deploy/stand/compose.override.yml` подключается только в TLS-режиме, закрывает прямые публикации API/web и добавляет `ingress` на том же уникальном образе web с read-only монтированием `scripts/ingress` и приватного каталога `.local/ingress/<id>/`. Прямой loopback-режим остаётся по умолчанию и не загружает override. Адаптер `scripts/ingress/stand-adapter.mjs` принимает state версии 2; публичные HTTPS-маршруты, сертификаты, HSTS, закрытие `/health`, `/metrics`, `/api/internal` и потоковая выдача проверяются `verify` и `scripts/verify-ingress.mjs`. Локальные DNS/ACME и firewall остаются внешними условиями.
- **PROD-22:** стенд запускает настоящие Next production, Nest, MongoDB replica set и медиаинструменты (`ffmpeg`, `ffprobe`, `fpcalc`, `prlimit`) в API-образе, с отдельными томами `/data/static` и `/data/staging`. `state --json` + `stand.env` дают URL и учётные данные начального администратора для синтетического сценария; `destroy`/`reset` дают чистый повтор. Для реальной загрузки через API `ACCOUNT_QUOTA_MB` стенда поднят с 64 до 256 МиБ: одна загрузка резервирует `3*50 + 2*10 = 170` МиБ, поэтому прежний лимит отклонял её с `429` до записи медиа. Внешние провайдеры и доставка писем не настроены; синтетические пользователи, каталог >100 записей и браузерный сценарий остаются объёмом PROD-22. Реальная загрузка WAV/PNG, выдача `Range` и переключение трафика между двумя локальными образами проверены в `node scripts/release-rehearsal.mjs` (см. [release-verification.md](release-verification.md)).

## Выполненные проверки (26.12.2026)

- `node --test scripts/stand-config.test.mjs` — 5/5 (включая opt-in TLS-конфигурацию, порты, origin и отказ слабому ingress uid); `node scripts/verify-ingress.mjs` — 10/10; `node scripts/verify-installers.mjs` и `node scripts/verify-release.mjs` не затронуты (в CI остаются отдельными шагами).
- 26.12.2026 follow-up: старт TLS ingress заранее разрешает дополнительные сервисные хосты через `--ingress-allow-host`; `reloadConfig`/`SIGHUP` запрещают менять `internalPolicy`, listeners, TLS, edge-секрет и limits и сохраняют прежнюю политику/маршруты при отказе. `verify-ingress.mjs` проверяет отказ смены политики и в API, и в CLI SIGHUP.
- 26.12.2026, обновление стенда на базе `0b2df1ea`: в изолированной копии временно применены финальные Mongo-коммиты `ee6c237b`, `5a432aca`, `573c30a6` (их код не включён в коммит стенда). С инструментами `/tmp/gurach-gur-01-checks.HZyREB/env.sh`: прямой стенд `final-direct-03 --build` — `up`/`verify` 144/144, `migrations: completed=14/14`, `ready` 200/200; TLS-стенд `final-tls-01 --mode tls --build` — `up`/`verify` 175/175, `migrations: completed=14/14`, `stop` → `up` сохранил `stand.env` и снова прошёл 175/175, `ready` 200/200; `destroy` обоих стендов удалил только свои контейнеры, сеть, тома, образы и `.local/ingress/<id>`; новых anonymous-томов не осталось. Проверены реальные pinned Dockerfile-образы (OCI-метки `NODE_IMAGE`/`SOURCE_REVISION`), `roles` на pinned mongo, отсутствие root/migrator-учётных данных и Mongo-key в api/client, loopback/закрытые порты, CSP/HSTS/nonce, MFA и key selection.
- Защита destroy (исторический прогон на базе `40f1ccc6`): заранее созданные «чужие» контейнер с ожидаемым именем и unlabeled-том с ожидаемым именем привели к отказу `destroy` до удаления; оба ресурса и state сохранились. После теста синтетические чужие ресурсы удалены вручную.
- На финальном дереве стенда (`0b2df1ea` + изменения стенда, без кода Mongo-коммитов): `node --test scripts/stand-config.test.mjs` — 5/5; `node scripts/verify-ingress.mjs` — 10/10; `npm test --prefix server` — 207/207, typecheck/lint/build/`tools:check-config`/`contracts:check` успешны; `npm test --prefix client` — 238/238, typecheck успешен. На тестовой копии с применёнными Mongo-коммитами те же проверки стенда и `npm test --prefix server` (210/210), `npm test --prefix client` (238/238) проходили; `git diff --check` — успешно.
- В `verify` TLS проверяются: закреплённый image ID ingress, read-only монтирования и отсутствие media/db томов, не-root UID, отсутствие секретов в env/config/логах, права `0600`/`0700`, валидация `ingress.config.json`, закрытие внутренних маршрутов, HTTPS-вход и защищённый API.

### Замечание для PROD-12

На чистом стенде `deploy/setup.mjs` применил все миграции, зарегистрированные в runtime registry (на тестовой копии с применёнными финальными Mongo-коммитами — `completed=14/14`, включая `013`–`015`), и повторный запуск не потребовал изменений; проверка стенда больше не хардкодит число миграций. Обновление заполненной установленной/рабочей базы по-прежнему не входит в стенд: `setup.mjs` отказывается применять ожидающие миграции к непустой БД, а отдельный регламент для существующих данных остаётся задачей PROD-12.

## Ограничения PROD-04

- Стенд — одиночный локальный staging-контур, не отказоустойчивый production: в прямом loopback-режиме нет TLS-прокси/DNS; в TLS-режиме используются локальные `.test`-имена и синтетический CA, но нет реального DNS/ACME, системного firewall/security group, внешнего менеджера секретов/KMS, резервного копирования, наблюдаемости, egress-фильтра Docker и управления обновлениями/часами хоста. Внешние ключи и каналы уведомлений запрещены конфигурацией.
- Браузерные сценарии, реальная загрузка медиа, модерация, восстановление из копии и нагрузочный профиль не проверялись в этой задаче; их закрывают PROD-05/12/13/14/22.
- Секреты и состояние лежат только в игнорируемом `.local/stand/<id>/` с правами `0600`; keyring передаётся контейнерам API/setup как base64 (путь локального установщика PROD-07), а не через KMS. Это локальный стенд, не менеджер секретов. Локальные образы теперь собираются из закреплённых base-digest образов `deploy/base-images.env` и ревизии источника с уникальными тегами и OCI-метками; подписи/attestations релиза остаются за PROD-02.
