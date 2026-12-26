# Обновление схемы и минимальные роли MongoDB

Документ описывает интерфейс для стенда и эксплуатации, добавленный задачей PROD-11. Рабочие данные и production-базы не изменяются автоматически: установщик обновляет только пустую базу, а заполненная база проходит явную процедуру на копии/цели с подтверждениями.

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

## Индексы и DDL

Реестр миграций содержит 12 определений: `001`, `002`, `003`, `004`, `006`, `007-social-relations`, `008-track-identity`, `009-audio-fingerprint-indexes`, `010-notification-indexes`, `011-playlist-indexes`, `012-controlled-registration`, `013-service-indexes`. `013-service-indexes` устанавливает индексы `accountfavorites`/`accountlistens` и TTL-индексы `rate_limit_expiry` (`_gurach_rate_limits`) и `upload_admission_expiry` (`_gurach_upload_slots`); приложение только читает/пишет документы и не выполняет `createIndexes`. `/health/ready` остаётся read-only: проверяет writable primary, завершённость/версию/отпечаток всех миграций и наличие индексов, включая `013` и TTL-контракты, иначе отдаёт 503. После явного восстановления индекса/применения миграции тот же процесс снова отдаёт 200 без рестарта.

## Проверено на изолированном стенде

На локальной аутентифицированной MongoDB (одноразовые контейнеры, уникальные loopback-порты и данные, без рабочих баз) проверены раздельные роли и логины, отсутствие DDL при старте приложения с `gurachRuntime`, TTL-индексы служебных коллекций через миграцию `013-service-indexes`, готовность 503 при отсутствующем индексе и восстановление 200, а также смена primary при записи очереди и фоновой активации трека с идемпотентным повтором без рестарта процесса.
