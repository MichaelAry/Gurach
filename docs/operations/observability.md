# Gurach. Наблюдаемость, метрики и оповещения (PROD-18)

Срез от 26.12.2026, база `bc1310dd`. Документ описывает локальную реализацию наблюдаемости и проверки на синтетических данных. Внешние системы сбора, дежурные каналы и владельцы не настроены и не выдумываются; ограничения перечислены в конце.

Формат сигналов соответствует контракту PROD-26 в текущем дереве:

- [docs/operations/alert-envelope.schema.json](alert-envelope.schema.json) — обязательные поля, перечисления и разрешённые метки;
- [docs/operations/incident-response.md](incident-response.md) — якоря runbook и роли `role-*`.

Локальная проверка читает актуальные файлы контракта и сверяет с ними каждый сгенерированный конверт, а также всегда проверяет обязательные поля, запрещённые данные, роли и якоря.

## 1. Сквозная корреляция

| Этап | Идентификатор | Где хранится и как передаётся |
|---|---|---|
| Вход в Next | `x-request-id` | `client/proxy.ts` (Next 16 Proxy) принимает допустимый `^[A-Za-z0-9._:-]{1,128}$` или создаёт UUID, кладёт его в заголовки запроса `NextResponse.next({ request: { headers } })`, возвращает в ответе и пишет `web.request` без query и ID |
| Next BFF → Nest | тот же `x-request-id` | `client/lib/server/backend.ts` берёт ID из явных заголовков или из `headers()` текущего запроса (включая серверные компоненты), передаёт в Nest и пишет `web.backend.request` с нормализованным шаблоном маршрута |
| Ошибки Next | `x-request-id` | `client/instrumentation.ts` (`onRequestError`) пишет `web.request.error`: ID, метод, шаблон маршрута, имя/digest ошибки; сообщение ошибки, cookie и заголовки не записываются |
| Вход в Nest | тот же `x-request-id` | `RequestIdMiddleware` валидирует/создаёт ID, возвращает его в ответе и в `AsyncLocalStorage` коррелирует весь запрос; пишет `http.request` и наблюдает метрики |
| Ошибки Nest | `x-request-id` | `ApiErrorFilter` пишет структурированный `http.unhandled_error` с ID и редакцией сообщения через существующий `redactSecrets` |
| Постановка фоновой операции | `requestId` + `operationId` | `MediaOperation.requestId` и `CacheEvent.requestId` (необязательные поля, не отдаются API) сохраняют ID запроса; `background.job.enqueued` содержит оба ID |
| Обработчик Nest | `requestId` + `operationId`/`eventId` | `MaintenanceService` запускает `process` и доставку события в `runWithCorrelation`, пишет `background.job.started/completed/retry/lease_lost` и `background.cache_event.started/completed/retry`; `deliverCacheEvent` передаёт `x-request-id` в Next |
| Next cache-events | тот же `x-request-id` | `client/app/api/internal/cache-events/route.ts` возвращает ID и пишет `web.cache_event` только со статусом и длительностью, без `trackId` и секрета |

Пример цепочки: один `x-request-id` виден в `web.request` Next, `web.backend.request` BFF, `http.request`/`background.job.enqueued` Nest, `background.job.started/completed` обработчика с тем же `requestId` и `operationId`, затем в `background.cache_event.*` и `web.cache_event` Next.

## 2. Структурированные логи

Общие правила:

- одна JSON-строка на событие, поля `ts`, `service` (`api`/`web`), `level`, `event`, корреляционные поля и только разрешённые безопасные поля;
- API использует `server/src/observability/logging.ts`: строки проходят через существующий `redactSecrets` (его расширение в PROD-06 применяется автоматически; отдельный `RedactingLogger`/редакция не дублируются), ограничены длина строки 512, массивы 20, ключи 32, глубина 3;
- web использует `client/lib/server/observability.ts`: записываются только шаблоны маршрутов, коды, числовые значения и фиксированные имена событий; сообщения ошибок, тела запросов, query, cookie, заголовки и сырые URL не передаются;
- маршруты нормализуются: query срезается, UUID/ObjectId/числа/токены заменяются на `:id`, неизвестные пути Nest группируются в `/<first>/*`, `routePattern` пригоден для меток алертов;
- объём ограничен на уровне приложения; срок хранения, централизованный сбор и круг читателей — предмет `DEC-08`/`DEC-12` и не считаются согласованными.

События: `http.request`, `http.request.aborted`, `http.unhandled_error`, `web.request`, `web.backend.request`, `web.request.error`, `web.cache_event`, `background.job.enqueued/started/completed/retry/lease_lost`, `background.cache_event.started/completed/retry`, `alert.firing`, `alert.resolved`.

## 3. Метрики

Эндпоинт `GET /internal/metrics` отдаёт Prometheus text format. Он не включён в OpenAPI и требует `METRICS_TOKEN` (32–256 URL-safe символов, только из секрет-хранилища площадки): без настроенного токена — 404, без совпадающего `Authorization: Bearer ...` — 401. Входной прокси должен закрыть `/internal/*` (PROD-05); сервис токен не логирует. `Cache-Control: no-store`, `nosniff`.

| Метрика | Тип | Метки | Назначение |
|---|---|---|---|
| `gurach_http_requests_total` | counter | `method`, `route`, `status` | число запросов, ошибки 429/5xx, маршруты только шаблонные |
| `gurach_http_request_duration_seconds` | histogram | `method`, `route` | p50/p95/p99 через гистограмму, бюджет задержки |
| `gurach_background_jobs_total` | counter | `kind`, `outcome` (`completed`/`failed`/`lost_lease`) | публикация/удаление/события кеша |
| `gurach_background_job_duration_seconds` | histogram | `kind` | длительность фоновых попыток |
| `gurach_background_errors_total` | counter | `kind`, `code` | безопасный код ошибки (без сообщений и ID) |
| `gurach_background_worker_busy` | gauge | `worker` | занятость обработчика |
| `gurach_maintenance_queue_jobs` | gauge | `queue`, `state` | размер ожидающей очереди `mediaoperations`/`cacheevents` |
| `gurach_maintenance_queue_oldest_due_age_seconds` | gauge | `queue` | возраст самой ранней просроченной задачи |
| `gurach_process_resident_memory_bytes`, `gurach_process_heap_used_bytes`, `gurach_process_heap_total_bytes` | gauge | — | память процесса |
| `gurach_process_cpu_seconds` | gauge | `mode` (`user`/`system`) | CPU процесса |
| `gurach_process_open_fds` | gauge | — | дескрипторы (Linux) |
| `gurach_disk_available_bytes`, `gurach_disk_available_inodes` | gauge | `volume` (`static`/`staging`) | свободное место/inode доступных томов |
| `gurach_nodejs_eventloop_lag_seconds` | gauge | — | задержка event loop по дрейфу интервала |

Запрещено использовать как метки ID треков/пользователей/операций, текст поиска, email, cookie/session, URL с токенами и значения секретов. В коде это обеспечивается набором меток и нормализацией маршрутов; число серий на метрику ограничено 512. Значения алертов не вычисляются из пользовательских меток.

## 4. Оповещения, дубли и восстановление

Код: `server/src/observability/alert-rules.ts`, `alerts.ts`, `observability.service.ts`.
Фоновый цикл `ObservabilityService` (интервал `OBSERVABILITY_ALERT_INTERVAL_MS`, 1–3600 с, по умолчанию 30 с) собирает runtime/queue метрики, обновляет event loop lag и сравнивает снимки метрик. Первый снимок — базовый. Условие срабатывания использует дельту счётчиков/гистограмм за интервал или текущий gauge.

Правила и соответствие контракту и runbook:

| ID (`alertId`) | `rule` | `service` | severity | Условие | ownerRole / communicationRole | runbook |
|---|---|---|---|---|---|---|
| `http-5xx-burst` | `gurach.http.5xx-rate` | `api` | critical | ≥5% 5xx при ≥20 запросах | `role-infrastructure` / `role-support` | `docs/operations/incident-response.md#mongo-unavailable` |
| `http-429-saturation` | `gurach.auth.throttle` | `api` | high | ≥25% 429 при ≥20 запросах | `role-access` / `role-support` | `docs/operations/incident-response.md#mass-login-failures` |
| `http-p95-latency` | `gurach.http.p95-latency` | `api` | high | p95 ≥1 с при ≥20 запросах | `role-infrastructure` / `role-support` | `docs/operations/incident-response.md#mongo-unavailable` |
| `background-job-failures` | `gurach.worker.stuck` | `media-worker` | high | ≥3 failed/lost_lease за интервал | `role-infrastructure` / `role-support` | `docs/operations/incident-response.md#stuck-processing` |
| `media-queue-stalled` | `gurach.queue.age` | `media-worker` | medium | просрочка `mediaoperations` ≥300 с | `role-media` / `role-support` | `docs/operations/incident-response.md#stuck-processing` |
| `cache-event-backlog` | `gurach.queue.age` | `media-worker` | medium | просрочка `cacheevents` ≥300 с | `role-infrastructure` / `role-support` | `docs/operations/incident-response.md#stuck-processing` |
| `event-loop-lag` | `gurach.api.event-loop-lag` | `api` | high | lag ≥0,5 с | `role-infrastructure` / `role-support` | `docs/operations/incident-response.md#mongo-unavailable` |

Каждый конверт содержит `schemaVersion: 1`, `status` (`firing`/`resolved`), `rule`, `detectedAt`, `environment` (`local-synthetic`, `staging` или `production` из `OBSERVABILITY_ENVIRONMENT`; иначе `production` при `NODE_ENV=production`, иначе `local-synthetic`), `impact`, `ownerRole`, `communicationRole`, `escalationRole` (где предусмотрен), `runbook`, `closingCondition`, разрешённые `labels` (`scenario`/`component`/`statusClass`/`errorCode`) и `annotations` (`summary`, `description`, `runbookUrl`; в description только числовые значения и время восстановления). Персональные данные, ID, email, cookie, токены и `key=value` секретов запрещены и проверяются тестом.

Поведение:

- при переходе «норма → сбой» отправляется один `firing`; повторные оценки при активном условии не создают дубль;
- пустой интервал без достаточного числа HTTP-запросов не считается восстановлением и не закрывает активный HTTP-алерт;
- при возврате условия в норму отправляется `resolved` с исходным `detectedAt`, временем восстановления в `annotations.description` и тем же `closingCondition`;
- `acknowledged` зарезервирован контрактом для внешнего канала подтверждения; локальный код его не выставляет, потому что реального дежурного канала и подтверждения получения нет;
- доставка: `StructuredLogAlertSink` пишет конверт в структурированный лог; `FileAlertSink` (при абсолютном `ALERT_SINK_FILE`) дописывает JSONL-строку в файл с режимом `0600`. Внешние HTTP/webhook/почтовые уведомления не отправляются.

Контрольная локальная приёмка: тест `server/src/observability/observability.spec.ts` создаёт временный каталог `0700`, файл приёма и лог, вызывает сбой (20 ответов 500), проверяет получение `firing`, подавление дубля на пустом интервале, затем восстановление (40 ответов 200) и получение `resolved`; проверяет соответствие конвертов контракту из `docs/operations/alert-envelope.schema.json` и `docs/operations/incident-response.md`, отсутствие секретов, режим файла `0600` и запись событий `alert.firing`/`alert.resolved` в лог. Отдельный тест проверяет срабатывание правил фоновых ошибок и возраста очередей. Это локальная синтетическая приёмка, а не подтверждение дежурным.

<a id="local-observability-profile"></a>
## 5. Опциональный локальный профиль OTel Collector + Prometheus

Добавлен отдельный изолированный профиль `observability`; без него `deploy/compose.yml` работает как раньше. Файлы:

- `deploy/compose.observability.yml` — override Compose с профилем `observability`;
- `deploy/observability/otel-collector.yaml` — приём метрик и remote write;
- `deploy/observability/prometheus.yml` и `deploy/observability/rules/gurach-alerts.yml` — TSDB и безопасные правила;
- `scripts/verify-observability-profile.mjs` — воспроизводимая локальная проверка.

Версии закреплены тегом и digest (не `latest`):

| Компонент | Образ | Назначение |
|---|---|---|
| OpenTelemetry Collector Contrib | `otel/opentelemetry-collector-contrib:0.167.0@sha256:f563e1c93442c64c14b6922c9ec92ef611b74af509987e17014e685d64f2b8d0` | `prometheus` receiver забирает `/internal/metrics` с `Authorization: Bearer` из `GURACH_METRICS_TOKEN`, `memory_limiter`/`batch`, `prometheusremotewrite` → `http://prometheus:9090/api/v1/write` |
| Prometheus | `prom/prometheus:v3.17.0@sha256:a6f2ddb4d32d78318cb4b13444db5bc15121785be19b74599ae1067a9a20761c` | remote-write receiver, TSDB, вычисление правил и локальные `ALERTS`; Alertmanager/внешние получатели не подключены |
| Node (только синтетический fixture проверки) | `node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20` | временный контейнер `verify-observability-profile.mjs`, не входит в профиль и не публикует порты |

Изоляция и ограничения: сеть `observability` имеет `internal: true`; у collector, Prometheus и fixture **нет опубликованных портов**; collector и Prometheus работают с `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges`, отдельными `tmpfs` для `/tmp` и лимитами `mem_limit`/`cpus`/`pids_limit`. `api` при включённом override подключается к внутренней сети и получает `METRICS_TOKEN`; публичный контракт API и OpenAPI не меняются. Collector и Prometheus не имеют внешнего сетевого выхода, поэтому вебхуки/внешние уведомления невозможны по построению.

### Запуск локального стенда

Токен создаётся локально в ignored-каталоге `.local/observability/` (права `0600`, каталог `0700`) и не коммитится; рядом можно хранить существующие параметры `deploy` (Mongo/сессии), полученные установщиком/стендом:

```sh
mkdir -p .local/observability
chmod 700 .local/observability
umask 077
node -e "process.stdout.write('GURACH_METRICS_TOKEN=' + require('node:crypto').randomBytes(32).toString('base64url') + '\n')" \
  > .local/observability/observability.env
chmod 600 .local/observability/observability.env

# <existing-env> — уже используемый env-файл стенда с MONGODB/секретами (не коммитится)
docker compose \
  --env-file <existing-env> \
  --env-file .local/observability/observability.env \
  -f deploy/compose.yml \
  -f deploy/compose.observability.yml \
  --profile observability \
  up -d
```

Остановить только наблюдаемость, не трогая Mongo/API: `docker compose ... --profile observability stop otel-collector prometheus`. Удалить только локальный TSDB после остановки: удалить контейнеры профиля и volume `guarach_prometheus-data`; не использовать `down -v` на стенде с данными. Для production `METRICS_TOKEN` должен выдаваться менеджером секретов PROD-06 и быть добавлен в его инвентарь/ротацию при слиянии веток; локальный профиль использует только синтетический токен. Переменные профиля: `GURACH_METRICS_TOKEN` (обязателен), `GURACH_PROMETHEUS_RETENTION` (по умолчанию `24h`), `GURACH_PROMETHEUS_RETENTION_SIZE` (по умолчанию `256MB`), `GURACH_OBSERVABILITY_TARGET` (`api:5000`), интервалы scrape.

Доступ и сроки хранения:

- **Доступ:** только локальный оператор с доступом к Docker. Публичных портов и loopback-публикации нет; Prometheus API/UI читается через `docker compose ... --profile observability exec -T prometheus /bin/wget -qO- http://127.0.0.1:9090/-/ready` (аналогично `/api/v1/alerts`, `/api/v1/rules`, `/api/v1/query?query=...`); интерактивно — `exec prometheus /bin/sh`. Логи — `docker compose ... logs otel-collector prometheus`. Токен не печатается в конфигах/логах и не передаётся Prometheus.
- **Хранение метрик:** Prometheus TSDB в локальном volume `guarach_prometheus-data`, лимит **24 часа или 256 MiB** (что наступит раньше; проверяется в `/api/v1/status/flags` как `1d`/`256MiB`). Долговременного архива и репликации нет; volume переживает перезапуск и удаляется только вручную. Для production сроки/читатели остаются предложением до `DEC-08`/`DEC-12`.
- **Логи профиля:** Docker `json-file` с `max-size: 10m` и `max-file: 2` (не более ~20 МБ на сервис), только stdout/stderr контейнеров; централизованного хранилища и долговременного поиска нет. Логи приложения/API и их сроки этим профилем не меняются.
- **Правила:** Prometheus загружает 7 правил из `gurach-alerts.yml`: `gurach_http_5xx_rate`, `gurach_http_429_rate`, `gurach_http_p95_latency`, `gurach_worker_stuck`, `gurach_queue_age_media`, `gurach_cache_event_backlog`, `gurach_event_loop_lag`. Запросы агрегируют метрики без ID пользователей/треков/поиска; метки только `severity`, `service` и разрешённые контрактом технические (`scenario`, `component`, `statusClass`, `errorCode`, ...); `impact`, `ownerRole`, `communicationRole`, `escalationRole`, `runbook`, `closingCondition`, `rule`, `alertId` и `summary/description` лежат в аннотациях и проверяются на соответствие PROD-26. Внешних получателей и `acknowledged` нет: видны только переходы Prometheus `pending` → `firing` → `inactive` (через API/`ALERTS`).

### Проверка профиля

```sh
npm run build --prefix server
node scripts/verify-observability-profile.mjs
```

Скрипт создаёт временный Compose-проект `gurach-obs-verify-*` с синтетическим токеном и fixture на основе скомпилированного `server/dist/observability/metrics.js`, поднимает закреплённые образы collector/Prometheus/fixture только во внутренней сети и проверяет: отсутствие опубликованных портов и `internal: true`, реальный scrape `prometheusreceiver` → remote write → Prometheus, runtime-метрики процесса (RSS/CPU/fds/event loop/диск), безопасные метки, флаги хранения, загрузку и соответствие 7 правил контракту PROD-26 из `docs/operations/alert-envelope.schema.json` и `docs/operations/incident-response.md`, переход `gurach_http_5xx_rate` из `inactive` в `firing` и обратно в `inactive`, затем удаляет контейнеры, volume и временный каталог. Внешние уведомления, реальные данные и секреты не используются; нужен Docker и доступ к закреплённым образам (при отсутствии в кэше — pull по digest).

Результат контрольного прогона 26.12.2026: 12 проверок пройдено; collector доставил RSS ≈ 60 MiB, CPU, 21 fd, event loop, histogram и диск; Prometheus подтвердил `1d`/`256MiB`, 7 правил; `gurach_http_5xx_rate` перешёл в `firing` примерно за 9–11 с и вернулся в `inactive` примерно за 30 с. Отчёт скрипта не содержит токена.

### Совместимость

- **PROD-06:** файлы `redacting-logger.ts`, `env-validation.ts`, `secrets.ts` и инвентарь секретов не изменяются и не дублируются; токен локального профиля — синтетический, в конфигах collector/Prometheus отсутствует, в логи не пишется. При слиянии PROD-06 `METRICS_TOKEN` следует включить в управляемый инвентарь/ротацию.
- **PROD-26:** правила используют существующие якоря `incident-response.md` и поля `alert-envelope.schema.json` из текущего дерева; сами файлы принадлежат PROD-26 и проверяются на диске. Реальная доставка дежурному, `acknowledged` и эскалация остаются внешним условием.

## 6. Проверка

```sh
source /tmp/gurach-gur-01-checks.HZyREB/env.sh
NODE_OPTIONS=--max-old-space-size=1024 npm test --prefix server -- src/observability/observability.spec.ts src/maintenance/cache-event-delivery.spec.ts
NODE_OPTIONS=--max-old-space-size=1024 npm test --prefix client -- lib/server/observability.test.ts proxy.test.ts instrumentation.test.ts lib/server/backend.test.ts app/api/internal/cache-events/route.test.ts
npm run typecheck --prefix server
npm run typecheck --prefix client
npm run lint --prefix server
npm run lint --prefix client
node scripts/verify-observability-profile.mjs
```

Полный набор статических проверок выполняется в CI после слияния; тесты PROD-18 входят в `npm test` обоих пакетов. Контрактные файлы принадлежат PROD-26 и проверяются из текущего дерева.

## 7. Ограничения и внешние условия

- Локальный OTel Collector/Prometheus профиль и реальный приём/переход сигнала проверены только на изолированном синтетическом fixture; production-бэкенд телеметрии, дашборды, трассы/логи через OTel, долговременное хранение, резервное копирование метрик и согласованные сроки/читатели (`DEC-08`/`DEC-12`) не настроены.
- Нет внешнего канала уведомлений, подтверждения получения (`acknowledged`) и эскалации дежурному; роли не назначены (`DEC-02`), каналы/график не утверждены (`DEC-12`). Реальный приём сигналов дежурным не проверен; Prometheus локально показывает только состояния правил.
- Нет сигналов браузерного времени до звука/буферизации (RUM), Mongo pool/replication, backup/certificate/expiry и лимитов провайдеров: для них нужны согласованный стенд и внешние пробы (PROD-11/13/19/22/26). В приложении нет алертов на эти источники, кроме доступных HTTP/очередей/процесса.
- Нет внешней проверки дисковых проб на реальном томе, сетевой изоляции `/internal/metrics` на входном прокси и реальных секретов; локальные проверки используют синтетические токены, временные файлы и контейнеры.
- `ALERT_SINK_FILE` — локальный файл для стенда/приёмки, не замена менеджеру секретов и не внешняя доставка; ограничение размера/ротации этого файла не реализовано (для Prometheus/collector ограничены только Docker-логи).
- Статус задачи остаётся `blocked` до появления владельцев, утверждённых каналов/сроков, реального production-стенда и подтверждённого получения/восстановления сигнала дежурным.
