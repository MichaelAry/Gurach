# Обновление схемы и минимальные роли MongoDB

Документ описывает интерфейс для стенда и эксплуатации, добавленный задачами PROD-11 и PROD-12. Рабочие данные и production-базы не изменяются автоматически: установщик обновляет только пустую базу, а заполненная база проходит явную процедуру на копии/цели с подтверждениями.

## Роли и подключения

На хосте или в задаче стенда один раз создаются четыре раздельных пользователя MongoDB:

```sh
cd server
MONGODB_ADMIN_URI='mongodb://<root>:<secret>@db1:27017,db2:27017,db3:27017/admin?replicaSet=rs0&authSource=admin' \
GURACH_ROLES_DATABASE=gurach \
GURACH_APP_USER=gurach_app GURACH_APP_PASSWORD='<32+ chars>' \
GURACH_MIGRATOR_USER=gurach_migrator GURACH_MIGRATOR_PASSWORD='<32+ chars>' \
GURACH_MONITOR_USER=gurach_monitor GURACH_MONITOR_PASSWORD='<32+ chars>' \
GURACH_BACKUP_USER=gurach_backup GURACH_BACKUP_PASSWORD='<32+ chars>' \
npm run mongo:roles
```

- `gurachRuntime` (`gurach_app`, `authSource=<база>`): только `find`, `insert`, `update`, `remove`, `killCursors`, `listCollections`, `listIndexes`, `collStats`, `dbStats` на коллекциях целевой базы. Роль не имеет `createIndex`, `createCollection`, `dropCollection`, `dropDatabase` и прав на другие базы. Она покрывает и служебные коллекции `_gurach_rate_limits` и `_gurach_upload_slots`.
- `gurach_migrator` (`authSource=<база>`): только `readWrite` + `dbAdmin` на целевой базе. Используется CLI миграций, установщиком (`MIGRATOR_MONGODB_URI`) и обновлением существующей базы. Не совпадает с runtime-пользователем.
- `gurach_monitor` (`authSource=admin`): `clusterMonitor`.
- `gurach_backup` (`authSource=admin`): `backup` (дампы; восстановление выполняет отдельный оператор с отдельными правами).

Пароли передаются только через окружение/приватные файлы, не через argv и не попадают в отчёты. Секреты должны быть не короче 24 символов; рабочие значения генерируются менеджером секретов.

Соединение приложения: `MONGODB_URI` (или legacy `MONGODB_HOST`/`PORT`/`DATABASE`/`USER`/`PASSWORD`), плюс параметры драйвера:

| Переменная | По умолчанию | Назначение |
|---|---:|---|
| `MONGODB_APP_NAME` | `gurach-api` | имя приложения драйвера в `currentOp`/мониторинге |
| `MONGODB_MAX_POOL_SIZE` | `20` | максимальный пул на процесс API |
| `MONGODB_MIN_POOL_SIZE` | `0` | минимальный пул на процесс |
| `MONGODB_SERVER_SELECTION_TIMEOUT_MS` | `10000` | ожидание writable primary при выборах |
| `MONGODB_CONNECT_TIMEOUT_MS` | `10000` | установка соединения |
| `MONGODB_SOCKET_TIMEOUT_MS` | `30000` | тайм-аут сокета |
| `MONGODB_W_TIMEOUT_MS` | `10000` | `wtimeoutMS` для majority-записи |
| `MONGODB_WRITE_CONCERN` | `majority` | `majority` или `1`; в production разрешено только `majority` |

Клиент включает `retryWrites/retryReads`, `j: true` и `w: majority` по умолчанию. Суммарный запас соединений для пула: `N_api × MONGODB_MAX_POOL_SIZE + N_migrator × 5 + backup + monitoring`; при изменении числа API-реплик пересчитайте лимиты MongoDB и потолок подключений. Runtime не создаёт коллекции и индексы при старте (`autoIndex: false`, `autoCreate: false`): DDL входит только в версионированные миграции.

## Явная инициализация пустой dev-базы

```sh
node scripts/dev-db.mjs init
```

Команда поднимает локальный `rs0`, убеждается в подключении app-пользователя и вызывает `db:initialize`. Повторный вызов идемпотентен: уже завершённые миграции проверяются и не переписываются. Если в базе есть доменные документы, но реестр миграций не завершён, инициализация отказывается работать и направляет к обновлению существующей базы. Отдельный вызов без Docker:

```sh
cd server
MONGODB_URI='...' npm run db:initialize -- --database gurach --apply
```

Установщик (`deploy/setup.mjs`) сохраняет прежний запрет: заполненная база с незавершёнными миграциями останавливает запуск с понятной ошибкой, а отсутствие `MIGRATOR_MONGODB_URI` отклоняется до создания staging-каталога и любых записей в БД. Схема инициализируется через `MIGRATOR_MONGODB_URI`, API получает отдельный `MONGODB_URI` с ролью `gurachRuntime`. Контейнер `roles` в `deploy/compose.yml` идемпотентно применяет `docker/mongo/ensure-users.js` на каждом запуске: создаёт/обновляет `gurach_migrator`, переводит `gurach_app` на `gurachRuntime` и тем самым поддерживает обновление старой установки с существующим томом MongoDB без изменения доменных данных. При обновлении старого `install.env` установщики атомарно через pending-файл добавляют отсутствующие `GURACH_FIELD_KEYRING_B64` и `GURACH_MONGO_MIGRATOR_PASSWORD`, сохраняя существующие keyring/migrator и остальные секреты; отказ по неверному digest/manifest/секрету происходит до замены `install.env`. Повторная установка той же версии не меняет данные.

## Обновление заполненной установленной или production-базы

Режим `--existing` работает только с явно указанной базой, не `gurach_test_*`/`gurach_staging_*`/системной, требует отдельного migrator-пользователя и не запускается автоматически из приложения или установщика. Сначала остановите всех писателей (API, worker'ы, загрузки, seed, обслуживание кеша), снимите согласованную копию MongoDB + `STATIC_DIR` + `MEDIA_STAGING_DIR` и зафиксируйте идентификатор копии.

Обязательные переменные окружения процесса CLI (не argv):

```sh
export MIGRATOR_MONGODB_URI='mongodb://gurach_migrator:<secret>@db1,db2,db3/gurach?replicaSet=rs0&authSource=gurach'
export MONGODB_URI='mongodb://gurach_app:<secret>@db1,db2,db3/gurach?replicaSet=rs0&authSource=gurach'
export GURACH_MIGRATOR_USER=gurach_migrator
export GURACH_EXISTING_DATABASE=gurach
export GURACH_EXISTING_WRITERS_STOPPED='<reviewed targetFingerprint>'
export GURACH_EXISTING_BACKUP_ID='<opaque backup id, [A-Za-z0-9._:-]{1,128}>'
```

Процедура по каждому определению реестра в порядке `migrationDefinitions`:

```sh
cd server
npm run db:audit -- --existing --database gurach --report .local/migration-private/release-audit.json
npm run db:migrate:preflight -- --existing --migration 001-track-lifecycle --database gurach --report .local/migration-private/release-001-preflight.json
npm run db:migrate:plan -- --existing --migration 001-track-lifecycle --database gurach --report .local/migration-private/release-001-plan.json
# Сверить план, targetFingerprint, отсутствие писателей и копию.
npm run db:migrate:apply -- --existing --migration 001-track-lifecycle --database gurach --apply --expected-fingerprint '<sha256>' --report .local/migration-private/release-001-apply.json
npm run db:migrate:verify -- --existing --migration 001-track-lifecycle --database gurach --report .local/migration-private/release-001-verify.json
# Повторить preflight/plan/apply/verify для следующего ID; report-файл каждый раз новый.
```

- `--existing` требует `--database` и `--report` внутри `.local/migration-private/`; отчёт создаётся с правами владельца и заменяется только этим же запуском после завершения. Оборванный `apply` оставляет отчёт `started` и журнал в `_gurach_migration_state`/`_gurach_migration_journal`; не удаляйте журнал и не переиспользуйте путь отчёта.
- `apply`/rollback требуют совпадения `--expected-fingerprint` с отпечатком цели, `GURACH_EXISTING_WRITERS_STOPPED` с тем же отпечатком и непустого `GURACH_EXISTING_BACKUP_ID`. Неверная цель, роль шире `readWrite`+`dbAdmin`, совпадение runtime/migrator пользователя, отсутствие данных, незавершённый предшественник или несовпадение отпечатка отклоняются до записи.
- Перед каждым `apply` перепроверяются завершённость и `verify` всех предшественников и полный остаточный план. `plan`/`preflight`/`audit`/`verify` ничего не записывают в доменные коллекции.
- Прерывание (kill/ошибка) оставляет аренду не более 60 секунд; повторный `apply` после истечения аренды возобновляет по журналу и checkpoints, уже применённые записи не дублируются. Повторный успешный `apply` — no-op.
- `012-controlled-registration` не стартует при незавершённых загрузках, отсутствующих/небезопасных медиафайлах, затем проверяет `quotaReady` и квоты. `008-track-identity` при дублях останавливается до изменений и не удаляет/не скрывает треки.
- Универсального rollback нет. Для отката релиза восстановите согласованную копию MongoDB и обоих медиа-каталогов в новую изолированную цель и проверьте предыдущую версию приложения. Узкий откат `001-track-lifecycle` с evidence gate остаётся доступен через `db:migrate:rollback` (dry-run по умолчанию, apply только по отпечатку из проверенного dry-run и с теми же подтверждениями режима `--existing`).

## Индексы и DDL

Реестр миграций содержит 14 определений: `001`, `002`, `003`, `004`, `006`, `007-social-relations`, `008-track-identity`, `009-audio-fingerprint-indexes`, `010-notification-indexes`, `011-playlist-indexes`, `012-controlled-registration`, `013-service-indexes`, `014-auth-mfa-indexes`, `015-activity-indexes`. `013-service-indexes` устанавливает индексы `accountfavorites`/`accountlistens` и TTL-индексы `rate_limit_expiry` (`_gurach_rate_limits`) и `upload_admission_expiry` (`_gurach_upload_slots`); `014-auth-mfa-indexes` — уникальные `mfa_challenge_token_unique`/`auth_confirmation_token_unique`, TTL `mfa_challenge_expiry`/`auth_confirmation_expiry`, индекс `mfa_challenge_user_expiry` и `admin_audit_recent`; `015-activity-indexes` — `comment_author_timeline` и `track_owner_timeline` для PROD-20. Приложение только читает/пишет документы и не выполняет `createIndexes`. `/health/ready` остаётся read-only: проверяет writable primary, завершённость/версию/отпечаток всех миграций и наличие индексов, включая `013`–`015` и TTL-контракты, иначе отдаёт 503. После явного восстановления индекса/применения миграции тот же процесс снова отдаёт 200 без рестарта.

## Проверено на изолированном стенде

В рабочем дереве выполнены проверки на локальной аутентифицированной MongoDB (одноразовые контейнеры, уникальные loopback-порты и данные, без рабочих баз):

- три узла `rs0`, роли и логины раздельных пользователей; приложение с ролью без `createIndex` стартует и отдаёт `/health/ready` 200; попытка DDL от runtime отклоняется;
- `db:initialize` на пустой базе дважды: первый запуск применяет 14 миграций, второй — no-op с проверкой 14;
- копия заполненной «старой» базы: ready 503 до миграций, отказ по неполному предшественнику/отсутствию подтверждения/чужой цели/неверному отпечатку, kill во время `apply` с запретом перехвата аренды, возобновление после истечения аренды, отказ `012` без медиа, затем все 14 определений `preflight/plan/apply/verify`, ready 200 без рестарта процесса, удаление индекса даёт 503 и восстанавливается повторным `apply`;
- смена primary через `replSetStepDown` во время записи очереди и фоновой активации трека: соединение восстанавливается без рестарта, повтор того же `mutationId`/`operationId` идемпотентен, создаётся один трек и одно событие кеша;
- отдельные Vitest-тесты на одноразовой MongoDB: все миграции на копии с legacy-комментариями/медиа/квотами, отказ дублей и отсутствующих медиа, готовность 503/200 и восстановление индекса, роли и запрет DDL приложению; штатные `npm test`, `lint`, `typecheck`, `build`, `tools:check-config`, `contracts:check` и `api:check` выполняются в CI.
