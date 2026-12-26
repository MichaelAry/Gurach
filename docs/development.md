# Руководство разработчика Gurach

[Обзор проекта](../README.md) · [Очередь](improvement-backlog.md) · [Результаты проверок](execution/acceptance-report.md) · [Подготовка к эксплуатации](production-readiness.md)

Музыкальный плеер: **NestJS 12 + MongoDB** на бэкенде, **Next.js 16** на фронтенде.
Поддерживаемая среда: Node `24.21.0` (см. [.node-version](../.node-version)), npm `>=11.19.0 <12`; оба пакета требуют Node `>=24.21.0 <25`. Зависимости клиента и сервера устанавливаются отдельно, корневого npm-пакета нет.

## Стек

| Часть    | Технология                                   |
| -------- | -------------------------------------------- |
| БД       | MongoDB в Docker, локальный single-node `rs0` |
| Сервер   | NestJS + Mongoose, порт `5000`               |
| Клиент   | Next.js 16 (App Router, Cache Components), порт `3000` |

## Как запустить

Нужны Docker с Compose v2 и работающим daemon, а также системный пакет
FFmpeg (`ffprobe`, `ffmpeg`), Chromaprint (`fpcalc`, пакет `libchromaprint-tools`)
и Linux util-linux (`prlimit`). Они должны быть доступны в `PATH`; пути сервера
можно задать через `FFPROBE_PATH`, `FFMPEG_PATH`, `FPCALC_PATH`, `MEDIA_PRLIMIT_PATH`.

Команды ниже выполняются из корня клона в Bash.

```bash
npm ci --prefix client
npm ci --prefix server
ffmpeg -version
ffprobe -version
fpcalc -version
prlimit --version

# 1. Рекомендуемая локальная БД (приватные креды создаются один раз)
node scripts/dev-db.mjs up
# Явная идемпотентная инициализация пустой dev-базы всеми миграциями:
node scripts/dev-db.mjs init

# 2. Бэкенд (Nest) — отдельный терминал
cd server
set -a && source ../.local/mongo/app.env && set +a
PUBLIC_URL=http://localhost:5000 CORS_ORIGINS=http://localhost:3000 \
  npm run start:dev                # http://localhost:5000

# 3. Фронтенд (Next) — отдельный терминал
cd client
API_URL=http://localhost:5000 APP_ORIGIN=http://localhost:3000 \
  npm run dev                     # http://localhost:3000
```

Новая dev-база пуста: `up` не восстанавливает baseline и не применяет миграции.
Этот путь запускает процессы; перед использованием входа, очереди, друзей
и загрузки проверьте необходимые индексы в разделе «Миграции» ниже.

Проверяйте процесс и готовность отдельно. До установки схемы `live` может вернуть 200 при `ready` 503. Сервер проверяет доступность primary, состояние всего реестра миграций и индексы.

```bash
curl -i http://localhost:5000/health/live
curl -i http://localhost:5000/health/ready
curl http://localhost:5000/tracks
```

## Настройки

Все адреса и секреты — через переменные окружения. Для локальной разработки
env-файлы создавать не обязательно: shell-переменных из примера запуска достаточно.
Однако default Mongo URI ведёт в `localhost:27017/nest`, а dev-скрипт запускает
другую базу: для неё обязательно загрузите `MONGODB_URI` из `app.env`.

```bash
cp server/.env.example server/.env      # опционально: переопределить настройки Nest
cp client/.env.example client/.env.local # опционально: адрес Nest для Next
```

`node scripts/dev-db.mjs up` создаёт loopback-only Mongo replica set на
`127.0.0.1:27028`, с отдельным app user и персистентным volume. Его секреты
хранятся в игнорируемом `.local/mongo/`; bootstrap root credentials не следует
копировать в `server/.env`. Для подключения Nest возьмите `MONGODB_URI` из
`.local/mongo/app.env` и поместите его в `server/.env` или экспортируйте в shell.
Старый `docker-compose.yml` оставлен для доступа к исходному контейнеру/volume;
новая dev-база запускается только через `scripts/dev-db.mjs`.

Проверить состояние можно через `node scripts/dev-db.mjs status`, `curl http://localhost:5000/health/live` и `curl http://localhost:5000/health/ready`.
Обычный restart — `node scripts/dev-db.mjs down` и затем `up`. Не используйте
`docker compose down -v`: именованный volume содержит данные.

Конфиги читаются в одном месте: `server/src/common/env.ts` и `client/config/env.ts`.

### Сервер — `server/.env`

Файл читается по пути `server/.env` независимо от рабочего каталога процесса,
переменные из shell имеют приоритет над файлом.

| Переменная              | Назначение                                             | По умолчанию              |
| ----------------------- | ------------------------------------------------------ | ------------------------- |
| `NODE_ENV`              | `development` / `production` / `test`                  | `development`             |
| `HOST`                  | интерфейс, который слушает Nest                        | `localhost` (`0.0.0.0` в prod) |
| `PORT`                  | порт Nest                                              | `5000`                    |
| `PUBLIC_URL`            | публичный адрес API для ссылок на `static/...`         | `http://localhost:5000`   |
| `CORS_ORIGINS`          | точные HTTP(S)-origin браузерных запросов через запятую; без `*`, путей и credentials | `http://localhost:3000`   |
| `MONGODB_URI`           | полная строка подключения (приоритетная)               | для dev topology берётся из `.local/mongo/app.env` |
| `MONGODB_HOST`          | хост MongoDB (если нет `MONGODB_URI`)                   | `localhost`               |
| `MONGODB_PORT`          | порт MongoDB                                           | `27017`                   |
| `MONGODB_DATABASE`      | имя базы                                               | `nest`                    |
| `MONGODB_USER`, `MONGODB_PASSWORD`, `MONGODB_AUTH_SOURCE` | креды (опционально)     | —                         |
| `MONGODB_APP_NAME`      | имя приложения драйвера                                 | `gurach-api`              |
| `MONGODB_MAX_POOL_SIZE` / `MONGODB_MIN_POOL_SIZE` | пул соединений на процесс API              | `20` / `0`                |
| `MONGODB_SERVER_SELECTION_TIMEOUT_MS` | ожидание writable primary при выборах      | `10000`                   |
| `MONGODB_CONNECT_TIMEOUT_MS` / `MONGODB_SOCKET_TIMEOUT_MS` | тайм-ауты соединения и сокета  | `10000` / `30000`         |
| `MONGODB_W_TIMEOUT_MS` / `MONGODB_WRITE_CONCERN` | wtimeout и `majority`/`1` (в prod только majority) | `10000` / `majority` |
| `STATIC_DIR`            | каталог статики, относительно `server/`                 | `static`                  |
| `MEDIA_STAGING_DIR`     | закрытый каталог приема файлов, вне `STATIC_DIR`        | `.local/media-staging`    |
| `FFPROBE_PATH`          | путь к `ffprobe` из пакета FFmpeg                         | `ffprobe`                 |
| `FFMPEG_PATH`           | путь к декодеру FFmpeg                                   | `ffmpeg`                  |
| `FPCALC_PATH`           | путь к Chromaprint                                      | `fpcalc`                  |
| `MEDIA_PRLIMIT_PATH`    | Linux util-linux для лимитов процессов                   | `prlimit`                 |
| `UPLOAD_MAX_MB`         | максимальный размер одного загружаемого файла, МБ      | `50`                      |
| `MAINTENANCE_POLL_INTERVAL_MS` | интервал worker очистки медиа и доставки cache events, мс | `5000` |
| `CACHE_EVENT_URLS` | список фиксированных callback Next через запятую, по одному на каждую реплику; `CACHE_EVENT_URL` остаётся одиночным legacy-алиасом (задавать оба нельзя) | не задан; локально `http://localhost:3000/api/internal/cache-events` |
| `CACHE_EVENT_SECRET` | общий с Next секрет, 32–256 случайных URL-safe символов; `_PREVIOUS` — ограниченное окно ротации | не задан |
| `THROTTLE_TTL_MS`       | окно rate limit, мс                                    | `60000`                   |
| `THROTTLE_LIMIT`        | лимит запросов за окно по аккаунту или адресу                     | `100`                     |
| `THROTTLE_LISTEN_LIMIT` | лимит на `POST /tracks/:id/listen` за окно             | `10`                      |
| `THROTTLE_STORAGE`      | общий счётчик лимитов: `mongo` (по умолчанию, общий для реплик) или `memory` (локальный режим без общего хранилища) | `mongo`                   |

Дополнительные переменные для [регистрации и лимитов](implementation/controlled-registration.md) включают `PUBLIC_REGISTRATION_ENABLED` (по умолчанию `false` в обоих приложениях), `RECOVERY_DELIVERY_URL` и `RECOVERY_DELIVERY_SECRET`, `ACCOUNT_QUOTA_MB` (1024) и `ACCOUNT_QUOTA_TRACKS` (1000). При доверенном входном прокси настройте `BFF_PROXY_SECRET` на Nest и Next, а отдельный `EDGE_PROXY_SECRET` на Next и прокси.

Для шифрования личных полей (`users.recoveryEmail`, `recoverytokens.email`, `musicfindingentries.note`) задайте приватный keyring `FIELD_ENCRYPTION_KEYRING_FILE` (абсолютный обычный файл `0600`, без symlink; формат и ротация — в [матрице шифрования](implementation/data-encryption-matrix.md)); локальный установщик передаёт `FIELD_ENCRYPTION_KEYRING_BASE64`. В production один из этих параметров обязателен. Ключи и команда миграции описаны в [data-encryption-matrix.md](implementation/data-encryption-matrix.md).

Для [метаданных](design/track-metadata-autofill.md) Nest читает `MUSICBRAINZ_USER_AGENT` и опциональный `LASTFM_API_KEY`. Для дополнительных каталогов сервер поддерживает `THEAUDIODB_API_KEY` и `DISCOGS_TOKEN`. Ключи остаются на сервере.

### Клиент — `client/.env.local`

| Переменная | Назначение                                | По умолчанию            |
| ---------- | ----------------------------------------- | ----------------------- |
| `API_URL`  | внутренний адрес Nest (server components и прокси `/api/*`); в CSP браузера не попадает | `http://localhost:5000` |
| `APP_ORIGIN` | точный origin браузера без завершающего `/`, для проверки мутаций; его схема включает `upgrade-insecure-requests` только для HTTPS | `http://localhost:3000` в dev; в production обязателен |
| `MEDIA_PUBLIC_URL` | опциональный публичный origin медиа на отдельном браузерном домене; внутренние имена сервисов отклоняются; `PUBLIC_URL` принимается как алиас | нет; same-origin/loopback |
| `CSP_MODE` | `enforce` (по умолчанию) или `report-only` для поэтапного включения/отката CSP | `enforce` |
| `CSP_REPORT_ONLY` | `true` — временный алиас для `report-only` | не задан |
| `CACHE_EVENT_SECRET` | тот же приватный секрет, что у Nest; `_PREVIOUS` — ограниченное окно ротации | не задан |
| `DEPLOYMENT_ID` | необязательный идентификатор одного выпуска; одинаковый на всех репликах сборки для защиты от расхождения версий | не задан |

Для доставки cache events задайте в Nest `CACHE_EVENT_URLS` (или одиночный
`CACHE_EVENT_URL`) и `CACHE_EVENT_SECRET`, а в каждой реплике Next — тот же
секрет и публичный путь `/api/internal/cache-events` в списке Nest. Событие
доставляется каждой реплике отдельно; ошибка ответа одной реплики не помечает
событие доставленным. В production список обязателен. При нескольких репликах
перечислите все их внутренние адреса через запятую и перезапустите Nest при
изменении состава; удалённые из списка адреса больше не задерживают очередь.
Эти переменные используются на сервере Next, префикс `NEXT_PUBLIC_` не нужен.
Подробности, порядок ротации и ограничения — в [согласовании кешей](implementation/cache-consistency.md).

Общие секреты (`CACHE_EVENT_SECRET`, `BFF_PROXY_SECRET`,
`RECOVERY_DELIVERY_SECRET`, `EDGE_PROXY_SECRET`) можно задавать как переменной
`NAME`, так и приватным файлом `NAME_FILE` с правами `0600`, принадлежащим
пользователю сервиса (symlink и доступ group/other отклоняются). Для
ограниченного окна ротации используйте `NAME_PREVIOUS` или
`NAME_PREVIOUS_FILE`; текущий секрет обязателен, третьей версии нет. Порядок
ротации, роли читателей и экстренный отзыв описаны в
[секретах и ротации](implementation/secrets-rotation.md).

Клиентский прокси `client/proxy.ts` выставляет `Content-Security-Policy` с nonce, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options` и `Permissions-Policy`. CSP и `img-src`/`media-src`/`connect-src` строятся только по публичным медиа-адресам: `'self'` в TLS-режиме ingress, явному `MEDIA_PUBLIC_URL`/`PUBLIC_URL` или loopback-адресу/портам в direct-loopback режиме; внутренний `API_URL` вида `http://api:5000` в заголовок не попадает. `upgrade-insecure-requests` добавляется только при HTTPS `APP_ORIGIN`, поэтому HTTP localhost/fixture стенда не ломается. HSTS приложение не выставляет: его добавляет ingress только после явного включения и утверждения домена (`tls.hsts`, PROD-05). Для общей ссылки `/playlists/shared/:token` дополнительно действуют `Referrer-Policy: no-referrer`, `Cache-Control: no-store` (BFF — `private, no-store`) и `X-Robots-Tag: noindex, nofollow, noarchive`. Перед применением новой CSP можно временно включить `CSP_MODE=report-only`; матрица прав и политик описана в [access-control-matrix.md](implementation/access-control-matrix.md).

Изменения `client/.env.local` применяются только после перезапуска `next dev`.

### Legacy Docker Compose — `.env` в корне репозитория

| Переменная             | Назначение                    | По умолчанию       |
| ---------------------- | ----------------------------- | ------------------ |
| `MONGO_USER`           | bootstrap root MongoDB        | задаётся локально  |
| `MONGO_PASSWORD`       | bootstrap root пароль         | задаётся локально  |
| `MONGO_PORT`           | порт MongoDB на хосте         | `27017`            |
| `MONGO_CONTAINER_NAME` | имя контейнера                | `my-app-mongodb`   |

Для изолированных интеграционных тестов выполните `cd server && npm run
test:isolated`: команда поднимает одноразовый Mongo на случайном loopback-порту,
использует БД `gurach_test_<run>` и удаляет только собственный контейнер.
Прямой `test:integration` требует явный URI с этим префиксом. Staging должен
использовать отдельную БД `gurach_staging_<name>` и приватный URI; такая БД
недопустима для integration tests. Тесты удаляют только созданные ими документы
и не дропают БД. Не запускайте `seed.sh` против dev/staging без явного намерения.

Seed принимает явные локальные файлы и требует файл с заголовком Authorization для аккаунта администратора. Файл должен принадлежать текущему пользователю и быть недоступен группе и другим пользователям. Пример:

```bash
cd server
AUTH_HEADER_FILE=/path/to/private-auth-header \
  COVER_PATH=/path/to/cover.jpg AUDIO_PATH=/path/to/audio.mp3 COUNT=100 \
  API_URL=http://localhost:5000 REQUEST_DELAY_MS=700 ./seed.sh
```

Скрипт ограничивает batch 100 треками и держит интервал запросов выше общего
rate limit по умолчанию. Backup рекомендуемой базы: `node scripts/dev-db.mjs
backup`; архив сохраняется с правами пользователя в игнорируемом `.local/backups/`.
`restore-baseline` предназначен только для пустой `gurach` в новой dev-базе и
откажется импортировать данные, если там уже есть tracks/comments. Перед
восстановлением пользовательского backup сначала поднимайте отдельную базу и
проверяйте содержимое архива; исходный volume не переиспользуйте.

Для медиазагрузок нужны FFmpeg, Chromaprint и prlimit, перечисленные выше;
при нестандартном расположении задайте абсолютные пути к инструментам. `STATIC_DIR`
содержит публикуемые `audio/` и `picture/`, а `MEDIA_STAGING_DIR` содержит
временные загрузки и сохраняемые приватные оригиналы вне публичного mount с правами только владельца.
`scripts/dev-db.mjs backup` архивирует MongoDB, но не медиафайлы. Для полного
согласованного набора используйте `npm run backup:create --prefix server -- ...`
после остановки API/обработчиков и подтверждения `--writers-stopped`: он
сохраняет MongoDB, `STATIC_DIR`, `MEDIA_STAGING_DIR`, версию приложения, журнал
миграций, квоты, незавершённые операции и контрольные суммы; отдельно сохраняются
keyring и карантин. Восстановление `backup:restore` рассчитано на новую пустую
БД и новые каталоги, проверяет контрольные суммы, расшифровку полей (включая
`mfaSecret`/`mfaPendingSecret` будущей версии PROD-08), связи и журнал миграций,
не возвращает истёкшие/отозванные сессии, одноразовые токены, подтверждения и
устаревшие аренды, допускает легальное TTL-удаление уже истёкших документов и
не предназначен для восстановления в рабочую БД. Сроки хранения и сигнал просрочки — `backup:status` и
`backup:prune` (dry-run по умолчанию). Перед передачей архив запечатывается
`backup:seal` стандартным GnuPG/OpenPGP в `*.tar.gz.gpg` с отдельным публичным
ключом(ами); `backup:unseal` принимает только отдельный secret key и проверяет
sidecar-манифест, отпечатки и SHA-256. Подробности, ротация ключей, ограничения
и внешние блокеры: [резервирование и восстановление](implementation/backup-restore.md).
При восстановлении верните файлы в ту же структуру до запуска Nest и сверьте
ссылки треков. Карантин `.local/media-quarantine/` храните отдельно до завершения
ручной проверки: reconciliation не является backup-системой и не удаляет
карантин автоматически.

### Production

- `NODE_ENV=production` требует явных `PUBLIC_URL` и адреса БД
  (`MONGODB_URI` или `MONGODB_HOST`) — сервер упадёт с понятной ошибкой
  вместо молчаливых localhost-ссылок.
- На клиенте в production `API_URL` обязателен и для `next build`, и для
  `next start`: без него сборка/запуск падают с понятной ошибкой, чтобы
  пререндеренные страницы не «запекли» localhost-ссылки.
- В Nest обязательны также `CACHE_EVENT_URLS` (или одиночный `CACHE_EVENT_URL`)
  и `CACHE_EVENT_SECRET`; в Next задайте тот же секрет для приёма cache events.
  Для приватных browser-мутаций Next требует явный `APP_ORIGIN`, совпадающий с
  origin браузера; для нескольких реплик укажите `DEPLOYMENT_ID` одного выпуска.
- `CORS_ORIGINS` должен содержать домен фронтенда, а `HOST` — `0.0.0.0`,
  если сервер работает в контейнере/за reverse-proxy.

## Как связаны сервер и клиент

1. **Данные.** Next ходит в Nest по `API_URL` из серверных функций
   (`client/features/tracks/api/getTracksPage.ts`, `getTrack.ts`) и через
   route handlers-прокси `client/app/api/tracks/*`.
2. **Формат ответа.** Нормализация на стороне сервера
   (`server/src/common/api-json.util.ts`): `_id` (не `id`), `text` → `lyrics`,
   `picture`/`audio` → абсолютные URL вида `PUBLIC_URL/static/...`,
   у комментариев включены `timestamps` → есть `createdAt`.
3. **Запросы из браузера.** Счётчик прослушиваний шлётся на
   `POST /api/tracks/:id/listen` — это Next route handler, который проксирует
   запрос к Nest, поэтому браузеру не нужен CORS.
4. **Плеер.** `client/features/player/PlayerProvider.tsx` и `client/components/player/` — контекст с одним
   `<audio>` и нижний бар (`PlayerBar`), доступны на всех страницах `(main)`.
   Позиция сохраняется при уходе со страницы, воспроизведение восстанавливается
   на паузе. Service Worker в HTTPS (или localhost) сохраняет в Cache Storage
   окно аудио впереди текущей позиции с целевым запасом 5 секунд, заголовок
   и конец контейнера; остальные данные плеер получает обычными Range-запросами.
   Допускаются только публичные `GET Range` для пути `/static/audio/<name>`
   (медиа-origin может отличаться от origin Next в самостоятельном размещении),
   ответ проверяется как 206 с точным `Content-Range` и полной длиной. Сообщения
   принимаются только от клиента того же origin; API, обложки, приватные
   оригиналы и произвольные пути в кеш не попадают. Перед каждым попаданием
   выполняется `HEAD` с `cache: 'no-store'`; 404/ошибка доступа удаляет блоки
   этого URL и возвращает отказ, а без сети уже скачанные блоки остаются
   доступны. При активации удаляются все старые кеши `gurach-audio-*`, кроме
   текущего `gurach-audio-v2`; ответы воркера помечены `Cache-Control: no-store`.
   Для VBR соответствие времени байтам приблизительное, поэтому окно сохраняется
   с запасом. Общий лимит кэша — 64 блока по 256 КиБ, то есть 16 МиБ на профиль
   браузера; это публичные фрагменты без личных данных, поэтому они переживают
   выход и смену аккаунта. API должен поддерживать Range и открывать
   `Content-Range` через CORS; без хранилища или Service Worker работает обычная
   загрузка аудио. Уже полученные браузером байты нельзя гарантированно отозвать
   офлайн.

## Наполнение БД

Загруженные треки попадают в общий каталог: читать каталог и слушать музыку
могут все пользователи, включая гостей. Для загрузки требуется вход. Сервер
назначает владельцем текущий аккаунт; удалить трек может только этот владелец
или администратор. Старые треки без владельца может удалять только администратор.
Поля владельца и роли в запросе не дают дополнительных прав.

Приватный P0 baseline содержит 106 треков, но архив не входит в Git.
При наличии `.local/execution/p0/restart/mongodb.archive` команда
`node scripts/dev-db.mjs restore-baseline` отдельно восстанавливает его в пустую
базу `gurach`; обычный `up` этого не делает. Чтобы добавить seed-данные,
используйте явные файлы и параметры из примера выше; `seed.sh` не читает файлы из домашнего каталога.

## Текущие возможности

- Вход и выход работают через Next BFF и серверные сессии. Публичная регистрация
  по умолчанию отключена, см. [управление аккаунтами](implementation/controlled-registration.md).
  После входа `returnTo` возвращает на разрешённую внутреннюю страницу,
  сохраняя query и fragment; небезопасный адрес заменяется на `/`.
- Форма `/upload` отправляет аудио, обложку и метаданные в Nest и показывает
  ошибки. Дубликат активного трека по нормализованным названию и исполнителю
  отклоняется с `409 TRACK_DUPLICATE`; при наличии ID форма даёт ссылку на
  существующий трек. Дополнительно проверяются копии файла, декодированных
  сэмплов и lossy-перекодировки; ответ объясняет причину совпадения.
  Для загрузки необходимы индексы миграций `008` и `009`.
- Очередь интегрирована с плеером и вмещает до 100 вхождений: добавление,
  перестановка, удаление выбранных/первых/недоступных и очистка. Гостевая очередь
  хранится в браузере, очередь аккаунта — на сервере; после входа предлагается
  явный выбор переноса гостевой очереди. Первый GET сохраняет ревизию 1 и до 50
  случайных активных треков с аудио. Существующая пустая очередь повторно не
  заполняется. До первого GET запрос PUT с ожидаемой ревизией 0 может создать
  ревизию 1 с переданными записями. [Контракт очереди](execution/P7-queue.md#p72-revision-safe-service-and-api)
- Главная показывает продолжение прослушивания, рекомендации, новые треки
  и активность друзей. API «Популярное за 7 дней» сохранён, но отдельного блока
  на главной нет. Гостевые прослушивания не входят в расчёт популярности.

В [общей оболочке](implementation/home.md) работают панель очереди, [личные музыкальные находки и обитатель плеера](design/strange-music-lab.md).
Плейлисты приватны по умолчанию. Ссылка даёт просмотр, но не публикует плейлист в каталоге.
Отдельная история позиции воспроизведения не реализована.
Наличие реализации не означает завершение production-приёмки.

## Миграции

Приложение не применяет миграции автоматически; глобальный Mongoose `autoIndex`
отключён. Перед эксплуатацией проверьте схему и индексы целевой базы:

- `004-auth-indexes` — уникальные индексы аккаунтов/токенов и TTL сессий
  (SessionService также явно создаёт их при старте).
- `006-queue-indexes` — уникальная очередь на пользователя.
- `007-social-relations` — индексы отношений, заявок, блокировок и квот дружбы.
- `008-track-identity` — ключи активных треков и уникальный индекс
  `track_active_name_artist_unique` по названию и исполнителю. Нормализация:
  NFC, trim, схлопывание пробелов, нижний регистр; пустой и отсутствующий
  исполнитель совпадают. План останавливается при старых дублях, которые
  оператор должен разрешить вручную. До plan/apply/verify остановите writers;
  успешная проверка должна показать ноль проблем. Без совместимого индекса
  сервер останавливает загрузку с `503`.
- `009-audio-fingerprint-indexes` — частичные уникальные индексы SHA-256
  файла и канонического аудио для `lifecycle: active`, а также индекс длительности
  для кандидатов Chromaprint. Старые треки без отпечатков не входят в точные
  индексы; полное покрытие требует отдельного успешного backfill.

- `010-notification-indexes` — индексы приватных уведомлений, см. [уведомления](execution/notifications.md).
- `011-playlist-indexes` — индексы владельца плейлиста и токена ссылки.
- `012-controlled-registration` — квоты, восстановление и индексы модерации.
- `013-service-indexes` — индексы `accountfavorites`/`accountlistens` и TTL-индексы
  `rate_limit_expiry`/`upload_admission_expiry` служебных коллекций PROD-10.
- `014-auth-mfa-indexes` — уникальные и TTL-индексы MFA-вызовов/подтверждений и индекс
  `admin_audit_recent` журнала административных действий.
- `015-activity-indexes` — индексы `comment_author_timeline` и `track_owner_timeline`
  для ограниченной ленты активности PROD-20.
- `012-controlled-registration` — миграция для управляемой регистрации, см.
  [инструкцию для оператора](implementation/controlled-registration.md).

В [реестре](../server/src/scripts/migrations/registry.ts) 14 миграций в порядке 001, 002, 003, 004, 006–015. Номера 005 в реестре нет. Первые три готовят жизненный цикл треков, родителей комментариев и удаление старых обратных массивов. Runtime не создаёт коллекции и индексы при старте (`autoIndex: false`, `autoCreate: false`); DDL входит только в миграции. Проверка готовности в [HealthController](../server/src/health/health.controller.ts) читает состояние/индексы и не заменяет журнал миграций. Порядок ролей, инициализации и обновления существующей базы — в [schema-evolution](execution/schema-evolution.md).

| Окружение | Как подготовить базу |
|---|---|
| Dev `gurach` | `node scripts/dev-db.mjs up` запускает replica set; `node scripts/dev-db.mjs init` явно применяет все миграции и безопасен при повторе (откажется при доменных данных с неполным реестром). |
| Тестовая копия `gurach_test_*` | Обычный runner разрешает применение с `--apply` на отдельной копии. Для интеграционных тестов используйте `test:isolated`. |
| Стенд `gurach_staging_*` | Отдельный режим `--staging` с собственной ролью, приватным отчётом и подтверждением цели. Следуйте [регламенту](execution/migrations.md#staging-release-and-recovery). |
| Локальная установка с Docker | [setup.mjs](../deploy/setup.mjs) применяет и проверяет миграции на пустой базе перед запуском. Если нужны новые миграции и уже есть данные, установка останавливается. |
| Заполненная рабочая база | Требуется отдельная процедура с согласованным резервированием БД и медиа, проверкой восстановления и остановкой записи. Не обходите ограничения переименованием. |

После подготовки схемы оператор может создать аккаунт из каталога `server/`. Перед запуском проверьте, что загруженный `MONGODB_URI` и выбранное имя базы соответствуют нужному окружению. Пример для локальной базы `gurach` с ролью `user` использует Bash и передаёт пароль по stdin без записи в историю команд.

```bash
read -r -s -p 'Пароль нового пользователя: ' gurach_password
printf '\n'
printf '%s' "$gurach_password" | npm run auth:provision -- listener "Listener" user gurach
unset gurach_password
```

Ключ `--update` изменяет существующую запись, сбрасывает персональную MFA и отзывает сессии, токены восстановления и ожидающие подтверждения; операция пишется в `adminaudit`. После входа оператор включает TOTP MFA в разделе «Аккаунт → Безопасность» (секреты хранятся в AEAD-конверте PROD-07) и сохраняет одноразовые коды. Все операторские привилегии, включая чтение `/tracks/reports` и `/auth/admin/audit`, требуют включённой MFA; опасная модерация дополнительно подтверждается паролем и кодом через `POST /auth/confirm` и заголовок `X-Gurach-confirm`, в том числе из интерфейса карточки трека. Подробнее — [PROD-08](implementation/prod08-authentication.md).

### Проверка аудиодубликатов и backfill

Проверка пары из `008` сохранена. После валидации сервер вычисляет отпечатки
на приватном staged-файле **до публикации**:

- Потоковый SHA-256 исходных байтов (`file_sha256`).
- SHA-256 `pcm-f64le-native-v1`: декодированные FFmpeg сэмплы float64 little-endian,
  исходная частота, число и порядок каналов и layout; теги и контейнер не входят
  в хеш (`decoded_audio_sha256`). Ресэмплинга и сведения в моно нет. Одинаковые
  сэмплы в WAV/FLAC и после смены тегов совпадают. Изменение сэмплов, частоты или
  порядка каналов меняет отпечаток; новую версию нельзя смешивать со старой.
- Chromaprint algorithm 2 отдельно для каждого канала, на 11025 Hz PCM
  (`chromaprint`). Требуется минимум 30 секунд, разница длительностей не более
  2 секунд и 1%, единое смещение каналов до 16 кадров, покрытие не менее 95%
  обеих записей, средняя битовая ошибка не более 12% и минимум 90% кадров
  с расстоянием до 6 бит. Малоинформативные каналы исключают приблизительное
  совпадение. Короткий общий отрывок не служит доказательством дубля.

Точные частичные уникальные индексы защищают и параллельную запись; проигравшая
загрузка получает 409, а опубликованные ею файлы передаются существующему
durable cleanup. Предварительно найденный дубль не публикуется, staged-части
удаляет прежний interceptor. Chromaprint — консервативная эвристика: возможны
пропуски и ложные совпадения, **атомарной защиты от параллельных приблизительных
дублей нет**. До backfill непроиндексированные старые файлы по аудио не защищены.

Ответ остаётся `409 TRACK_DUPLICATE`, содержит `duplicateReason` (`identity`,
`file_sha256`, `decoded_audio_sha256`, `chromaprint`) и `existingTrackId`, когда
активный трек найден. Форма показывает объяснение и ссылку; если трек успели
удалить, ссылка может вернуть 404.

Входы — только открытый локальный regular file с `O_NOFOLLOW`, разрешённые
аудиодемультиплексоры и `file` protocol whitelist; fpcalc получает только raw PCM
на stdin. Все процессы запускаются массивом аргументов с `shell: false`.
Лимиты: 50 МиБ исходного файла, одна аудиодорожка, 1–8 каналов, 8–192 kHz,
час декодированного аудио; два задания на процесс приложения (очередь до восьми),
до двух дочерних процессов на задание, 1 GiB адресного пространства и 60 CPU/real
секунд на дочерний процесс, 120 секунд на задание, ограниченный JSON-вывод.
Лимиты независимы в нескольких экземплярах сервера. Недоступный инструмент
блокирует загрузку (503), некорректное аудио/превышение лимита — 400.
Описание параметров: [FFmpeg](https://ffmpeg.org/ffmpeg.html),
[protocol whitelist](https://ffmpeg.org/ffmpeg-protocols.html),
[fpcalc](https://github.com/acoustid/chromaprint/blob/master/src/cmd/fpcalc.cpp).

Backfill **не запускается автоматически**. Подготовлена команда ниже для
изолированной копии `gurach_test_*`; на рабочей БД её не запускать. Сначала
сделайте согласованную копию БД и `STATIC_DIR`, остановите writers, seed и
maintenance для копии, установите индексы `009`. Инструмент ничего не удаляет,
не скрывает старые треки и не меняет их название/владельца/медиа.

```bash
npm run db:migrate:apply --prefix server -- --migration 009-audio-fingerprint-indexes --database gurach_test_audio --apply
npm run audio:backfill --prefix server -- --database gurach_test_audio --report .local/migration-private/audio-plan.jsonl
# Изучите приватный отчёт; значение targetFingerprint берётся из dry-run.
npm run audio:backfill --prefix server -- --database gurach_test_audio --report .local/migration-private/audio-apply.jsonl --apply --expected-fingerprint <targetFingerprint>
```

URI должен указывать на изолированную копию, `STATIC_DIR` — на её медиа.
Dry-run не пишет в MongoDB. Отчёт JSONL и sidecar `.fingerprints.jsonl` создаются
эксклюзивно с правами 0600 в каталоге 0700; они содержат приватные ID и отпечатки.
Коллизии перечисляют пару ID и причины, отсутствующие/нечитаемые/изменившиеся
файлы — отдельные outcomes. Код выхода: 0 — завершено без проблем, 2 — есть
коллизии/пропуски/ошибки, 1 — выполнение прервано. Коллизии требуют ручного
разбора; точный конфликт оставляет проблемный трек без новых отпечатков.

Для возобновления повторите команду с **новым именем отчёта**. Успешные строки
сохраняются атомарно по треку и пропускаются при повторе; неудавшиеся вычисляются
снова. Файлы считаются неизменяемыми после публикации; для замены медиа вне API
нужен отдельный пересчёт. Каждый проход вновь проверяет наличие активных файлов
и коллизии, включая уже обработанные строки. Disk spool ограничивает память,
но попарный аудит имеет квадратичную стоимость; запускать офлайн. Частичный
или прерванный проход не означает полного покрытия каталога.

## Друзья

Раздел `/friends` содержит поиск пользователей, друзей, входящие и исходящие
заявки и блокировки. Профили доступны авторизованным пользователям по
`/users/[username]`. Перед использованием требуется отдельно применить
миграцию `007-social-relations`; автоматически она не запускается.
Подробности API, конкуренции, лимитов и установки:
[Система друзей](execution/friends.md).

## Архитектура и дальнейшие изменения

[Единая очередь](improvement-backlog.md) задаёт порядок работы. В [отчёте](execution/acceptance-report.md) приведены текущие ограничения. [Архитектурный разбор](architecture-review.md), [план P0–P8](implementation-plan.md), [инструкции](execution/START-HERE.md) и [журнал](execution/progress.json) сохраняют историю предыдущей программы.

Серверный транспорт Next централизован в `client/lib/server/backend.ts`; кешированием владеют функции чтения в `features/tracks/api`. Каталог загружает курсорные страницы по 20 элементов, API принимает до 100 на страницу. Счётчик в интерфейсе использует подтверждённый ответ `{ listens }` от Nest. Основная оболочка содержит `ListenCountsProvider` и `PlayerProvider`; провайдер темы отвечает за MUI.

## Проверки и CI

Локальные команды:

```bash
npm ci --prefix client && npm ci --prefix server
npm test --prefix client && npm run typecheck --prefix client && npm run lint --prefix client
npm test --prefix server && npm run typecheck --prefix server && npm run tools:check-config --prefix server && npm run lint --prefix server && npm run build --prefix server
npm run contracts:check --prefix server
API_URL=http://127.0.0.1:5000 npm run build --prefix client
npm run test:isolated --prefix server
node scripts/verify-ingress.mjs
npm run check:cache-replicas --prefix server
(cd client && npx playwright install --with-deps chromium)
env -u API_URL CI=1 npm run test:e2e --prefix client
env -u API_URL CI=1 npm run test:e2e:https --prefix client
env -u API_URL CI=1 npm run test:e2e:prod23 --prefix client
```

`test:e2e:prod23` последовательно запускает матрицу доступности и палитры
PROD-23 для доступных движков Playwright, выделяя каждому отдельные порты
Next и fixture API (по умолчанию 3270–3290 и 5370–5390). Обычный `test:e2e`
исключает `accessibility-acceptance.spec.ts` и не запускает эту дорогую
матрицу; отдельная конфигурация PROD-23 содержит `testMatch` только на неё.
Недоступный или незапускаемый движок пропускается с причиной в
`test-results-prod23/summary.json`; порты можно сдвинуть через
`PROD23_PORT_BASE` и `PROD23_API_PORT_BASE`.
Результаты и границы проверок — в [акте PROD-23](execution/prod23-accessibility-acceptance.md).

Дополнительно типы клиента сверяются командой `npm run api:check --prefix client`.
`check:cache-replicas` требует Docker и локально доступный образ Mongo из
`test:isolated`; скрипт копирует исходники (без `.env*`, `.local`, приватных
файлов и симлинков) и зависимости в изолированный временный каталог через
`mkdtemp`, собирает копию, не изменяя оригинальное рабочее дерево, выделяет
свободные loopback-порты, поднимает две production-реплики Next с разными
кешами, Nest, одноразовую Mongo и локальный прокси для обрыва ответа,
ограничивает сборку одним воркером и память процессов, а затем всё убирает,
кроме исходников. Подробности и список 57 проверок —
[согласование кешей](implementation/cache-consistency.md#воспроизводимая-проверка-реплик).
`test:isolated` требует Docker, media-тесты — FFmpeg/ffprobe. Для отдельной локальной проверки реального Nest/Mongo за фактическим HTTPS-прокси PROD-05 (`scripts/ingress`, после слияния или в overlay-копии по [регламенту](execution/media-delivery-verification.md)) используйте `node scripts/verify-media-delivery.mjs --require-browser` (нужны Docker, FFmpeg, собранный `server/dist` и Playwright/Chromium; синтетический прокси-конфиг, PKI и отдельные loopback-порты создаются сценарием автоматически, ручная настройка прокси не нужна). Playwright smoke
сам запускает fixture API на `5300` и Next на `3200`; это не проверка живой Mongo
или реального Nest. Не задавайте внешний `API_URL` при запуске этого smoke.
GitHub Actions workflow `.github/workflows/ci.yml` выполняет install/static/build,
authenticated Mongo replica-set integration, Playwright browser smoke и отдельную HTTPS-проверку production cookie. Последняя поднимает тестовый API на 5301, Next на 3201 и локальный HTTPS-прокси на 3443. Нужен OpenSSL. CI remote
результаты видны в GitHub Actions после push/PR; локальная проверка workflow не
подменяет удалённый запуск.

Изменения схемы и данных должны сопровождаться явной миграцией и rehearsal на
копии backup; не используйте production volume для экспериментов. P0 baseline
архив и текущие локальные backups находятся в игнорируемом `.local/` и не входят
в Git. Production-приёмка, применение миграций к рабочим данным, проверка
восстановления и реальные браузерные сценарии требуют отдельного подтверждения.
Это руководство не утверждает, что удалённый CI прошёл или все пункты roadmap готовы.

## Приватные плейлисты

`/playlists` показывает только плейлисты текущего владельца. Новый плейлист
приватный; название и упорядоченный список (до 100 ID, повторы допустимы)
сохраняются отдельно от очереди. Можно взять список из очереди, удалить позиции и переместить их кнопками вверх/вниз. Редактор поддерживает поиск по каталогу и предупреждает о потере несохранённого черновика. Редактирование не меняет
очередь. Удалённые треки остаются недоступными позициями.

«Воспроизвести» просит подтверждение замены очереди; «Добавить в очередь»
использует существующую команду добавления. Превышение лимита 100 отклоняется
целиком. Пропуск недоступных треков требует отдельного подтверждения.
Громкость, повтор и перемешивание остаются настройками существующего плеера.

Только владелец читает `/playlists/:id`, меняет название/порядок через PUT
и управляет `/playlists/:id/sharing`. Изменения требуют `expectedRevision`;
устаревшая версия получает 409. Режим `link` выдаёт новый случайный 256-битный
токен один раз, заменяя прежний; `private` отзывает его. Сервер хранит SHA-256
токена. `/playlists/shared/:token` даёт только чтение без авторизации; ссылка
не даёт права редактировать и не включает плейлист в общий каталог. Ссылку
следует передавать только предполагаемым читателям. Ответы не кэшируются,
страница ссылки запрещает индексацию и передачу Referer.

Миграция `011-playlist-indexes` устанавливает индексы владельца и хеша токена
в коллекции `playlists`, не меняя существующие данные. Используйте существующий
plan/apply/verify с этим ID и соблюдайте ограничения runner, описанные выше.

Управляемая регистрация, подтверждённое восстановление, квоты загрузки и модерация
описаны в [инструкции для оператора](implementation/controlled-registration.md).
Публичная регистрация по умолчанию отключена.

Фоновая обработка аудио, явный асинхронный контракт, лимиты и восстановление
описаны в [background-media.md](implementation/background-media.md).
`MEDIA_STAGING_DIR` содержит приватные оригиналы опубликованных фоновых загрузок
и входит в согласованную резервную копию вместе с MongoDB и `STATIC_DIR`.

Полная локализация EN/RU, сохранение языка в браузере и аккаунте, API и проверки:
[Локализация](implementation/localization.md).


## Изолированный стенд проверки

Для воспроизводимой staging-проверки без локальных `.env` и рабочей базы используйте `node scripts/stand.mjs up --name <id>`; команда создаёт отдельный Docker-проект с loopback-портами, своими томами, ключами и обязательным keyring PROD-07, затем доступны `verify`, `state`, `ready`, `stop`, `destroy` и `reset`. Для opt-in TLS-прокси PROD-05 используйте `--mode tls` (прямой loopback-режим остаётся по умолчанию); проверка прокси — `node scripts/verify-ingress.mjs`. Интерфейс, проверки и ограничения описаны в [execution/staging-stand.md](execution/staging-stand.md).
