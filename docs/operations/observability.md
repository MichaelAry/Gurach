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

## 5. Проверка

```sh
source /tmp/gurach-gur-01-checks.HZyREB/env.sh
NODE_OPTIONS=--max-old-space-size=1024 npm test --prefix server -- src/observability/observability.spec.ts src/maintenance/cache-event-delivery.spec.ts
NODE_OPTIONS=--max-old-space-size=1024 npm test --prefix client -- lib/server/observability.test.ts proxy.test.ts instrumentation.test.ts lib/server/backend.test.ts app/api/internal/cache-events/route.test.ts
npm run typecheck --prefix server
npm run typecheck --prefix client
npm run lint --prefix server
npm run lint --prefix client
```

Полный набор статических проверок выполняется в CI после слияния; тесты PROD-18 входят в `npm test` обоих пакетов. Контрактные файлы принадлежат PROD-26 и проверяются из текущего дерева.

## 6. Ограничения и внешние условия

- Нет реального OpenTelemetry collector/backend, распределённых трасс, дашбордов, долговременного хранения, ротации и контроля доступа к логам/метрикам; предложенные сроки и читатели требуют `DEC-08`/`DEC-12`.
- Нет внешнего канала уведомлений, подтверждения получения (`acknowledged`) и эскалации дежурному; роли не назначены (`DEC-02`), каналы/график не утверждены (`DEC-12`). Реальный приём сигналов дежурным не проверен.
- Нет сигналов браузерного времени до звука/буферизации (RUM), Mongo pool/replication, backup/certificate/expiry и лимитов провайдеров: для них нужны согласованный стенд и внешние пробы (PROD-11/13/19/22/26). В приложении нет алертов на эти источники, кроме доступных HTTP/очередей/процесса.
- Нет внешней проверки дисковых проб, сетевой изоляции `/internal/metrics` на входном прокси и реальных секретов; локальные проверки используют синтетические токены и временные файлы.
- `ALERT_SINK_FILE` — локальный файл для стенда/приёмки, не замена менеджеру секретов и не внешняя доставка. Ограничение размера/ротации файла не реализовано.
- Статус задачи остаётся `blocked` до появления владельцев, утверждённых каналов/сроков, реального стенда и подтверждённого получения/восстановления сигнала дежурным.
