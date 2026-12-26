# План реализации

Начать с согласованного снимка и работать совместимыми сериями. Отдельный P0 с поздней зависимостью сохраняет блокировку запуска до получения артефакта приёмки. Независимые задачи можно вести параллельно при соблюдении указанного графа. Существующие GUR, IMP и PROD использовать как источники истории и работ, сопоставленные в реестре. Здесь один ROAD на первопричину.

| Этап | Задачи в порядке допуска |
|---|---|
| Фиксация снимка, публичного допуска и доказательств | [ROAD-001](37-implementation-roadmap.md#road-001), [ROAD-002](37-implementation-roadmap.md#road-002), [ROAD-006](37-implementation-roadmap.md#road-006), [ROAD-011](37-implementation-roadmap.md#road-011) |
| Платформа, управление данными и защита входа | [ROAD-003](37-implementation-roadmap.md#road-003), [ROAD-005](37-implementation-roadmap.md#road-005), [ROAD-004](37-implementation-roadmap.md#road-004), [ROAD-007](37-implementation-roadmap.md#road-007), [ROAD-008](37-implementation-roadmap.md#road-008), [ROAD-009](37-implementation-roadmap.md#road-009), [ROAD-019](37-implementation-roadmap.md#road-019), [ROAD-025](37-implementation-roadmap.md#road-025) |
| Сходимость медиа и репетиции отказов | [ROAD-010](37-implementation-roadmap.md#road-010), [ROAD-012](37-implementation-roadmap.md#road-012), [ROAD-013](37-implementation-roadmap.md#road-013), [ROAD-014](37-implementation-roadmap.md#road-014), [ROAD-015](37-implementation-roadmap.md#road-015), [ROAD-016](37-implementation-roadmap.md#road-016) |
| Сквозная приёмка и оптимизация | [ROAD-020](37-implementation-roadmap.md#road-020), [ROAD-017](37-implementation-roadmap.md#road-017), [ROAD-018](37-implementation-roadmap.md#road-018), [ROAD-021](37-implementation-roadmap.md#road-021), [ROAD-022](37-implementation-roadmap.md#road-022), [ROAD-023](37-implementation-roadmap.md#road-023), [ROAD-024](37-implementation-roadmap.md#road-024), [ROAD-026](37-implementation-roadmap.md#road-026), [ROAD-028](37-implementation-roadmap.md#road-028), [ROAD-027](37-implementation-roadmap.md#road-027) |
| Продуктовые расширения | [ROAD-029](37-implementation-roadmap.md#road-029) |

## Фиксация снимка, публичного допуска и доказательств

<a id="road-001"></a>

### ROAD-001 — Единый проверенный снимок выпуска

**P0 · M · Сборка и релиз.** Причина и исходное состояние детализированы в [AUDIT-001](33-risk-register.md#audit-001).

- Зависимости и параллельность. Независимый старт. Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Свести обе линии, сохранить новые модули и тесты, повторно сгенерировать контракты. Зафиксировать семантику первичной очереди и расширить проверку гонки, дойти до конца сценария. Для главной отделить сборку от доступности API и проверить graceful degradation. [server/test/auth-permissions.e2e-spec.ts:80](../../server/test/auth-permissions.e2e-spec.ts#L80) · [server/src/queue/queue.service.ts:25](../../server/src/queue/queue.service.ts#L25) · [client/app/(main)/page.tsx:1](../../client/app/%28main%29/page.tsx#L1) · [.github/workflows/ci.yml:20](../../.github/workflows/ci.yml#L20) · [docs/execution/acceptance-report.md:26](../../docs/execution/acceptance-report.md#L26)
- Риск внедрения. Пропуск пользовательских изменений, нестабильные таймеры и смена контракта GET. Перенести все сценарии обеих линий и зафиксировать поведение до изменений.
- Ожидаемый результат и приёмка. На одном SHA зелёные статические проверки, сборки с отключённым API, Mongo, Playwright, HTTPS и сквозной smoke реального стека. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Сохранить обе исходные ссылки и артефакты. При дефекте исключить проблемную серию и заново собрать кандидата.

<a id="road-002"></a>

### ROAD-002 — Разобрать предупреждения зависимостей исполнения

**P0 · M · Цепочка поставки.** Причина и исходное состояние детализированы в [AUDIT-002](33-risk-register.md#audit-002).

- Зависимости и параллельность. Независимый старт. Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Разобрать результаты по графу прямых и транзитивных зависимостей и реальным точкам использования. Поднять до подходящих исправленных версий после сверки официальных advisory. Автоматизировать SCA, сканирование образов и контроль исключений с владельцем и сроком. [server/package-lock.json:1](../../server/package-lock.json#L1) · [client/package-lock.json:1](../../client/package-lock.json#L1) · [server/src/app.module.ts:36](../../server/src/app.module.ts#L36) · [server/src/track/upload-staging.interceptor.ts:1](../../server/src/track/upload-staging.interceptor.ts#L1) · [.github/workflows/ci.yml:1](../../.github/workflows/ci.yml#L1)
- Риск внедрения. Изменение тайм-аутов драйвера, транзакций, multipart и совместимости Node. Закрепить lock и тесты границ.
- Ожидаемый результат и приёмка. Ноль неразобранных записей critical/high в зависимостях и образах кандидата, Mongo и multipart smoke на точных версиях, SBOM и отчёт привязаны к digest. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Вернуть совместимую известную версию лишь при согласованном временном ограничении выпуска. При отсутствии безопасной версии оставить релиз закрытым.

<a id="road-006"></a>

### ROAD-006 — Подтверждение прав на публичный каталог

**P0 · M · Комплаенс.** Причина и исходное состояние детализированы в [AUDIT-006](33-risk-register.md#audit-006).

- Зависимости и параллельность. Независимый старт. Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Установить основания публикации для источников аудио, обложек и текстов, территории и сроки, договориться о жалобах, снятии и эскалации. Если источники ограничены, проверять право в процессе допуска. [server/src/track/track.controller.ts:1](../../server/src/track/track.controller.ts#L1) · [server/src/file/media-access.middleware.ts:12](../../server/src/file/media-access.middleware.ts#L12) · [server/src/track/track.service.ts:510](../../server/src/track/track.service.ts#L510) · [docs/production-readiness.md:212](../../docs/production-readiness.md#L212)
- Риск внедрения. Условия провайдеров метаданных неоднородны. Учитывать републикацию, доступ к скачиванию, срок и уже сохранённые копии.
- Ожидаемый результат и приёмка. Для всех допущенных источников есть ответственное решение и журнал прав, тест снятия блокирует онлайн-доставку в заданное окно. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Выключить публичное размещение или ограничить каталог подтверждённым набором, сохранив записи рассмотрения.

<a id="road-011"></a>

### ROAD-011 — Измеримость пользовательского сервиса

**P1 · M · Наблюдаемость.** Причина и исходное состояние детализированы в [AUDIT-011](33-risk-register.md#audit-011).

- Зависимости и параллельность. [ROAD-001](37-implementation-roadmap.md#road-001) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Задать SLI и безопасные атрибуты. Добавить метрики API, запросов Mongo, работы очереди медиа, browser Playback QoE, синтетические проверки, оповещения и регламент дежурства. [server/src/common/api-error.filter.ts:1](../../server/src/common/api-error.filter.ts#L1) · [server/src/common/request-id.middleware.ts:1](../../server/src/common/request-id.middleware.ts#L1) · [server/src/health/health.controller.ts:25](../../server/src/health/health.controller.ts#L25) · [client/features/player/PlayerProvider.tsx:345](../../client/features/player/PlayerProvider.tsx#L345) · [.github/workflows/ci.yml:1](../../.github/workflows/ci.yml#L1)
- Риск внедрения. Высокая кардинальность и попадание чувствительных данных. Лимиты тегов, выборка и проверка редактирования.
- Ожидаемый результат и приёмка. Измеримы все показатели metrics-документа, сигнал о просрочке копии и невозможности прослушивания доставляется ответственному. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Отключить дорогостоящие источники через настройку, сохранив базовый сигнал.

## Платформа, управление данными и защита входа

<a id="road-003"></a>

### ROAD-003 — Публичный контур TLS и доверенный вход

**P0 · L · Инфраструктура и HTTP.** Причина и исходное состояние детализированы в [AUDIT-003](33-risk-register.md#audit-003).

- Зависимости и параллельность. [ROAD-002](37-implementation-roadmap.md#road-002) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Определить ingress, один доверенный контракт заголовков, HTTPS/HSTS, сетевую изоляцию Mongo и Nest, публичный media path, CSP Report-Only и поэтапное применение. Открывать аудио через поддерживаемую проверку доступности. [deploy/compose.yml:32](../../deploy/compose.yml#L32) · [deploy/Dockerfile.api:1](../../deploy/Dockerfile.api#L1) · [deploy/Dockerfile.client:1](../../deploy/Dockerfile.client#L1) · [client/next.config.ts:3](../../client/next.config.ts#L3) · [client/lib/server/csrf.ts:4](../../client/lib/server/csrf.ts#L4) · [server/src/main.ts:20](../../server/src/main.ts#L20)
- Риск внедрения. CSP блокирует MUI/Next/worker, смена origin ломает cookie, Range и CORS. Проверить реальные маршруты на стенде.
- Ожидаемый результат и приёмка. Проверены редиректы HTTPS, secure cookie, заголовки всех классов маршрутов, TLS цепочка, закрытие внутренних портов, Origin, WSS только при появлении realtime и корректность Range. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Откатить конфигурацию ingress к проверенному варианту. CSP вернуть в режим отчётов на время исправления совместимости.

<a id="road-005"></a>

### ROAD-005 — Управляемое обновление непустой БД

**P0 · L · MongoDB и миграции.** Причина и исходное состояние детализированы в [AUDIT-005](33-risk-register.md#audit-005).

- Зависимости и параллельность. [ROAD-001](37-implementation-roadmap.md#road-001) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Консолидировать DDL в миграции, добавить отдельную роль и журнал выпуска, план для пустой и существующей БД. Репетировать expand/backfill/contract на восстановленной копии и сверить fingerprint и индексы. [deploy/setup.mjs:1](../../deploy/setup.mjs#L1) · [server/src/scripts/lib/migration-context.ts:1](../../server/src/scripts/lib/migration-context.ts#L1) · [server/src/scripts/migrations/registry.ts:1](../../server/src/scripts/migrations/registry.ts#L1) · [server/src/health/health.controller.ts:36](../../server/src/health/health.controller.ts#L36) · [server/src/account/account.service.ts:33](../../server/src/account/account.service.ts#L33)
- Риск внедрения. Рестарты и реплики одновременно запускают DDL. Неподготовленная БД не проходит readiness. Проверить старые документы и дубликаты.
- Ожидаемый результат и приёмка. Две установки и обновление заполненной копии проходят, повтор безопасен, неправильная цель отклоняется, readiness предсказуемо даёт 503 и затем 200. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Для добавочных миграций откат приложения, для несовместимых — проверенная операция или восстановление из согласованной точки.

<a id="road-004"></a>

### ROAD-004 — Совместимое резервирование и восстановление

**P0 · L · Данные и сопровождение.** Причина и исходное состояние детализированы в [AUDIT-004](33-risk-register.md#audit-004).

- Зависимости и параллельность. [ROAD-005](37-implementation-roadmap.md#road-005) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Версионировать manifest копии из Mongo, медиа, staging или журнала незавершённых операций, конфигурации и артефактов. Ввести зашифрованные внешние копии, ротацию, сверку и регулярное восстановление на отдельной площадке. [deploy/compose.yml:87](../../deploy/compose.yml#L87) · [scripts/dev-db.mjs:1](../../scripts/dev-db.mjs#L1) · [deploy/setup.mjs:1](../../deploy/setup.mjs#L1) · [server/src/scripts/media-reconcile.ts:1](../../server/src/scripts/media-reconcile.ts#L1) · [docs/production-readiness.md:147](../../docs/production-readiness.md#L147)
- Риск внедрения. Файлы и Mongo восстановлены до разных моментов, после восстановления старые ключи либо миграции неприменимы. Проверять ссылки и контрольные суммы.
- Ожидаемый результат и приёмка. Полный restore без доступа к исходной площадке, сверка прав, записей, оригиналов согласно утверждённой политике, успешное воспроизведение и загрузка. Измерить RPO/RTO. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Сохранять предыдущий подтверждённый manifest и процедуру. С переключения трафика вернуться после сверки новых записей.

<a id="road-007"></a>

### ROAD-007 — Операторский доступ и управление сессиями

**P1 · M · Аутентификация.** Причина и исходное состояние детализированы в [AUDIT-007](33-risk-register.md#audit-007).

- Зависимости и параллельность. [ROAD-003](37-implementation-roadmap.md#road-003), [ROAD-005](37-implementation-roadmap.md#road-005) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Оставить непрозрачные сессии. Ввести индивидуальные операции администрирования, MFA для привилегий, повторное подтверждение и отзыв всех сессий, проверить провайдера восстановления на стенде. [server/src/auth/session.service.ts:60](../../server/src/auth/session.service.ts#L60) · [server/src/auth/session.service.ts:131](../../server/src/auth/session.service.ts#L131) · [server/src/auth/auth.controller.ts:57](../../server/src/auth/auth.controller.ts#L57) · [client/lib/server/session.ts:5](../../client/lib/server/session.ts#L5) · [deploy/compose.yml:74](../../deploy/compose.yml#L74)
- Риск внедрения. Блокировка операторов и пользователей старых установок. Пилотная совместимость, чёткий recovery и проверка прав после смены роли.
- Ожидаемый результат и приёмка. Подтверждены сроки, флаги, отзыв текущей и всех сессий, одноразовость восстановления и аудит привилегий. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Отключить новые способы входа, сохранить уже выданные сессии с существующими правилами и аварийный контролируемый доступ.

<a id="road-008"></a>

### ROAD-008 — Единая проверка доступа и приватности ответов

**P1 · M · Авторизация и данные.** Причина и исходное состояние детализированы в [AUDIT-008](33-risk-register.md#audit-008).

- Зависимости и параллельность. [ROAD-003](37-implementation-roadmap.md#road-003), [ROAD-007](37-implementation-roadmap.md#road-007) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Зафиксировать матрицу полномочий прямого API, BFF и файлов. Сохранить owner-scoped запросы, правила ссылок и экранирование. Ограничить поля публичных DTO согласованным набором, защитить журналы и переходы по приватным ссылкам. [server/src/auth/permission.service.ts:1](../../server/src/auth/permission.service.ts#L1) · [server/src/playlists/playlists.service.ts:16](../../server/src/playlists/playlists.service.ts#L16) · [server/src/account/account.controller.ts:74](../../server/src/account/account.controller.ts#L74) · [client/lib/server/playlists-bff.ts:1](../../client/lib/server/playlists-bff.ts#L1) · [server/src/track/mappers/track.mapper.ts:1](../../server/src/track/mappers/track.mapper.ts#L1)
- Риск внедрения. Обрыв обратной совместимости общих ссылок и устаревшие кеши. Делать изменения совместимыми до отзыва старых ссылок.
- Ожидаемый результат и приёмка. Матрица гостя, владельца, другого аккаунта, блокировки, оператора и отозванной сессии подтверждена безопасными контрактными тестами. Ответы и журналы сверены. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Вернуть совместимый контракт с сохранением серверных запретов, затем обновить клиенты.

<a id="road-009"></a>

### ROAD-009 — Согласованные лимиты и тайм-ауты

**P1 · M · API и злоупотребления.** Причина и исходное состояние детализированы в [AUDIT-009](33-risk-register.md#audit-009).

- Зависимости и параллельность. [ROAD-003](37-implementation-roadmap.md#road-003), [ROAD-011](37-implementation-roadmap.md#road-011) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Согласовать бюджеты по входу, запросам, байтам, устройствам и задаче. Ввести общий лимит на границе и отдельные квоты приложения, задать deadline и счётчики отказов, проверить справедливость для NAT. [server/src/auth/boundary-throttler.guard.ts:12](../../server/src/auth/boundary-throttler.guard.ts#L12) · [server/src/app.module.ts:42](../../server/src/app.module.ts#L42) · [server/src/common/body-parsers.ts:1](../../server/src/common/body-parsers.ts#L1) · [client/lib/server/backend.ts:60](../../client/lib/server/backend.ts#L60) · [client/app/api/tracks/route.ts:9](../../client/app/api/tracks/route.ts#L9) · [server/src/file/upload-admission.service.ts:14](../../server/src/file/upload-admission.service.ts#L14)
- Риск внедрения. Побочные 429/413 на загрузке, polling, поиске и очередях. Проиграть нормальный трафик и смену узлов.
- Ожидаемый результат и приёмка. Единые лимиты выдерживаются между двумя копиями, Retry-After предсказуем, обрывы освобождают ресурсы, типовые клиенты работают. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Откатить пороги к последней рабочей конфигурации, сохранив минимальные ограничения.

<a id="road-019"></a>

### ROAD-019 — Регламент обработки и удаления аккаунта

**P1 · L · Приватность.** Причина и исходное состояние детализированы в [AUDIT-019](33-risk-register.md#audit-019).

- Зависимости и параллельность. [ROAD-006](37-implementation-roadmap.md#road-006), [ROAD-008](37-implementation-roadmap.md#road-008) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Классифицировать персональные данные, утвердить сроки, экспорт и удаление, включая связи, кеши, резервные копии и процесс инцидента. Публиковать политики после определения применимости. [server/src/account/account.controller.ts:1](../../server/src/account/account.controller.ts#L1) · [server/src/account/listen.schema.ts:13](../../server/src/account/listen.schema.ts#L13) · [server/src/account/music-finding.schema.ts:1](../../server/src/account/music-finding.schema.ts#L1) · [server/src/auth/schemas/user.schema.ts:1](../../server/src/auth/schemas/user.schema.ts#L1) · [client/lib/server/session.ts:1](../../client/lib/server/session.ts#L1)
- Риск внедрения. Удаление исторических ссылок и отзыв доступа, повтор при частичном отказе. Согласовать анонимизацию публичных ссылок.
- Ожидаемый результат и приёмка. Экспорт и удаление тестового аккаунта проходят от начала до конца, подтверждены сроки, резервное восстановление не возвращает доступ к удалённому аккаунту. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Остановить автоматический запуск, докатить корректный процесс с журналом. Для необратимого удаления требуется предварительная верификация.

<a id="road-025"></a>

### ROAD-025 — Управляемый жизненный цикл ключей и секретов

**P1 · M · Секреты и шифрование хранения.** Причина и исходное состояние детализированы в [AUDIT-025](33-risk-register.md#audit-025).

- Зависимости и параллельность. [ROAD-003](37-implementation-roadmap.md#road-003), [ROAD-005](37-implementation-roadmap.md#road-005) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Инвентаризировать назначение и хранение, разделить окружения, создать регламент ротации/отзыва и восстановления, защитить тома/резервные копии и удалить чувствительные значения из телеметрии. Шифрование полей только по модели угроз. [server/src/common/env.ts:107](../../server/src/common/env.ts#L107) · [server/src/common/env-validation.ts:1](../../server/src/common/env-validation.ts#L1) · [client/lib/server/backend.ts:83](../../client/lib/server/backend.ts#L83) · [deploy/compose.yml:13](../../deploy/compose.yml#L13) · [install.sh:1](../../install.sh#L1) · [install.ps1:1](../../install.ps1#L1)
- Риск внедрения. Несогласованная смена секрета приводит к 503, отказу webhook и лимитам NAT. Проверить старые резервные копии.
- Ожидаемый результат и приёмка. Смена каждого секрета на стенде, журналы доступа и доказательства encryption at rest, git/image/client scan, restore после ротации. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Ограниченный по времени возврат к предыдущей версии ключа при допустимости, иначе повторная выдача с удалением старого доступа.

## Сходимость медиа и репетиции отказов

<a id="road-010"></a>

### ROAD-010 — Изоляция тяжёлой обработки и провайдеров

**P1 · M · Загрузка и внешние сервисы.** Причина и исходное состояние детализированы в [AUDIT-010](33-risk-register.md#audit-010).

- Зависимости и параллельность. [ROAD-002](37-implementation-roadmap.md#road-002), [ROAD-009](37-implementation-roadmap.md#road-009) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Использовать существующие лимиты дочерних процессов и расширить их на общий ресурсный бюджет, стадии отказа и сетевую изоляцию. Согласовать срок staging, каналы доступа к провайдерам и предварительное изготовление thumbnails при измеренной нагрузке. [server/src/file/media-validator.service.ts:43](../../server/src/file/media-validator.service.ts#L43) · [server/src/file/audio-fingerprint.service.ts:176](../../server/src/file/audio-fingerprint.service.ts#L176) · [server/src/metadata/provider-http.ts:1](../../server/src/metadata/provider-http.ts#L1) · [server/src/metadata/artwork.provider.ts:1](../../server/src/metadata/artwork.provider.ts#L1) · [server/src/file/cover-thumbnail.ts:1](../../server/src/file/cover-thumbnail.ts#L1)
- Риск внедрения. Права доступа могут сломать ffprobe и совместимость файлов. Проверить известные форматы и ложные ошибки.
- Ожидаемый результат и приёмка. Испытать повреждённые фикстуры, предельные размеры, отмену, сбой провайдера и заполнение тестового диска. Обработка завершается, ручной сценарий доступен. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Уменьшить параллелизм или временно ограничить новые загрузки, сохранить обслуживание каталога.

<a id="road-012"></a>

### ROAD-012 — Сходимость публикации и повторов

**P1 · L · Медиа операции.** Причина и исходное состояние детализированы в [AUDIT-012](33-risk-register.md#audit-012).

- Зависимости и параллельность. [ROAD-005](37-implementation-roadmap.md#road-005), [ROAD-010](37-implementation-roadmap.md#road-010), [ROAD-011](37-implementation-roadmap.md#road-011) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Формализовать state/lease и повтор операции, проверить commit/ack и постобработку. Дать оператору запрос состояния и контроль исчерпания попыток. Для POST определить поведение повторного запроса после потерянного 202. [server/src/track/track.service.ts:66](../../server/src/track/track.service.ts#L66) · [server/src/track/track.service.ts:226](../../server/src/track/track.service.ts#L226) · [server/src/maintenance/maintenance.service.ts:148](../../server/src/maintenance/maintenance.service.ts#L148) · [server/src/maintenance/maintenance.service.ts:276](../../server/src/maintenance/maintenance.service.ts#L276) · [server/src/file/file.service.ts:85](../../server/src/file/file.service.ts#L85) · [server/src/file/account-quota.ts:17](../../server/src/file/account-quota.ts#L17)
- Риск внедрения. Файл может стать видимым в неподходящей стадии либо удалиться в гонке. Обеспечить инварианты idempotency и сверку ссылок.
- Ожидаемый результат и приёмка. На двух обработчиках прекращение процесса в каждой границе даёт одну публикацию, согласованные квоты и видимость, повтор не размножает записи. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Остановить потребителей новых задач, сохранить журнал и staging, возобновить совместимой версией.

<a id="road-013"></a>

### ROAD-013 — Определить политику оригиналов и производных

**P1 · L · DSP и данные.** Причина и исходное состояние детализированы в [AUDIT-013](33-risk-register.md#audit-013).

- Зависимости и параллельность. [ROAD-004](37-implementation-roadmap.md#road-004), [ROAD-006](37-implementation-roadmap.md#road-006), [ROAD-012](37-implementation-roadmap.md#road-012) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Если сохранение оригинала требуется продуктом, хранить проверенный исходник закрыто, фиксировать связь и контрольную сумму, публиковать производный объект с метаданными. Уже совместимый поток сохранять или ремультиплексировать после проверки. Старые записи явно помечать по фактическому формату. [server/src/file/media-validator.service.ts:44](../../server/src/file/media-validator.service.ts#L44) · [server/src/track/track.service.ts:156](../../server/src/track/track.service.ts#L156) · [server/src/track/track.service.ts:230](../../server/src/track/track.service.ts#L230) · [server/src/maintenance/maintenance.service.ts:276](../../server/src/maintenance/maintenance.service.ts#L276) · [client/features/player/PlayerProvider.tsx:435](../../client/features/player/PlayerProvider.tsx#L435)
- Риск внедрения. Рост хранения, удаления и областей резервирования. Оригиналы прежних загрузок могут отсутствовать, не восстанавливать их из производных.
- Ожидаемый результат и приёмка. Фикстуры MP3/FLAC/WAV имеют проверяемое происхождение. При политике сохранения контрольная сумма исходника совпадает, формат UI отражает реально выдаваемый файл. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Вернуть чтение MP3, сохранить прежние ссылки и архивные объекты по политике хранения.

<a id="road-014"></a>

### ROAD-014 — Проверить контракт медиа от входа до браузера

**P1 · M · Стриминг.** Причина и исходное состояние детализированы в [AUDIT-014](33-risk-register.md#audit-014).

- Зависимости и параллельность. [ROAD-003](37-implementation-roadmap.md#road-003), [ROAD-011](37-implementation-roadmap.md#road-011), [ROAD-012](37-implementation-roadmap.md#road-012) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Зафиксировать контракт GET/HEAD/Range, статусы и заголовки, остановку запросов и доступ после снятия. Сначала сохранить обычный поток, добавить edge-кеш только с управлением видимостью и доказанной экономией. [server/src/app.module.ts:37](../../server/src/app.module.ts#L37) · [server/src/file/media-access.middleware.ts:12](../../server/src/file/media-access.middleware.ts#L12) · [server/src/track/mappers/track.mapper.ts:1](../../server/src/track/mappers/track.mapper.ts#L1) · [client/config/url.ts:1](../../client/config/url.ts#L1) · [client/public/audio-cache-worker.js:28](../../client/public/audio-cache-worker.js#L28)
- Риск внедрения. Потеря seek, MIME, Content-Range, задержка отзыва, различия CORS и same origin.
- Ожидаемый результат и приёмка. Прямой origin и публичный прокси проходят 200/206/416 и HEAD на синтетических файлах, seek и закрытие потока освобождают соединения, удаление соблюдает онлайн-политику. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Отключить кеш/проксирование edge и вернуться к проверенной прямой выдаче через media guard.

<a id="road-015"></a>

### ROAD-015 — Топология отказоустойчивости и выпуск

**P1 · L · Надёжность.** Причина и исходное состояние детализированы в [AUDIT-015](33-risk-register.md#audit-015).

- Зависимости и параллельность. [ROAD-003](37-implementation-roadmap.md#road-003), [ROAD-004](37-implementation-roadmap.md#road-004), [ROAD-005](37-implementation-roadmap.md#road-005), [ROAD-011](37-implementation-roadmap.md#road-011), [ROAD-012](37-implementation-roadmap.md#road-012), [ROAD-014](37-implementation-roadmap.md#road-014) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Обосновать replica set и домены отказа, настройку пула, drain и остановку работ. Выпускать immutable digest через staging и проверять откат с действующей схемой. [deploy/compose.yml:2](../../deploy/compose.yml#L2) · [server/src/app.module.ts:36](../../server/src/app.module.ts#L36) · [server/src/main.ts:13](../../server/src/main.ts#L13) · [server/src/health/health.controller.ts:36](../../server/src/health/health.controller.ts#L36) · [server/src/maintenance/maintenance.service.ts:75](../../server/src/maintenance/maintenance.service.ts#L75) · [.github/workflows/install-release.yml:1](../../.github/workflows/install-release.yml#L1)
- Риск внедрения. Двойное потребление подключений, неподдерживаемые ФС операции, длительный drain. Репетировать переключение и поток чтения.
- Ожидаемый результат и приёмка. Mongo primary step-down, остановка API и повторный запуск партии обходятся в согласованные бюджеты ошибок и RTO. Измерены фактические тайм-ауты. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Переключить трафик на прежний здоровый экземпляр с совместимой БД, сохранить операции для безопасного продолжения.

<a id="road-016"></a>

### ROAD-016 — Изоляция браузерных данных и отзыв кешей

**P1 · M · Кеширование и приватность.** Причина и исходное состояние детализированы в [AUDIT-016](33-risk-register.md#audit-016).

- Зависимости и параллельность. [ROAD-008](37-implementation-roadmap.md#road-008), [ROAD-011](37-implementation-roadmap.md#road-011), [ROAD-014](37-implementation-roadmap.md#road-014) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Описать карту ключей и сроков локальных и общих данных, очистку и последствия offline. Проверить выход, переключение аккаунтов и отзыв на нескольких репликах. Сохранить согласованный публичный кеш фрагментов. [client/public/audio-cache-worker.js:5](../../client/public/audio-cache-worker.js#L5) · [client/features/player/PlayerProvider.tsx:87](../../client/features/player/PlayerProvider.tsx#L87) · [client/features/queue/guestAdapter.ts:77](../../client/features/queue/guestAdapter.ts#L77) · [client/features/music-findings/MusicFinding.tsx:1](../../client/features/music-findings/MusicFinding.tsx#L1) · [client/app/api/auth/logout/route.ts:1](../../client/app/api/auth/logout/route.ts#L1) · [client/app/api/internal/cache-events/route.ts:1](../../client/app/api/internal/cache-events/route.ts#L1)
- Риск внедрения. Сброс личных настроек, прерывание текущего плеера, лавина запросов после инвалидирования. Применить по типу данных и сохранить текущий транспорт.
- Ожидаемый результат и приёмка. Сценарии A/B, приватного режима, квоты, отзыва доступа, кеша двух узлов и обновления worker подтверждены. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Отключить прогрев, сохранить версионированный ключ и совместимый формат полезных записей.

## Сквозная приёмка и оптимизация

<a id="road-020"></a>

### ROAD-020 — Сквозной запуск и матрица устройств

**P1 · L · Тестирование.** Причина и исходное состояние детализированы в [AUDIT-020](33-risk-register.md#audit-020).

- Зависимости и параллельность. [ROAD-001](37-implementation-roadmap.md#road-001), [ROAD-003](37-implementation-roadmap.md#road-003), [ROAD-008](37-implementation-roadmap.md#road-008), [ROAD-012](37-implementation-roadmap.md#road-012), [ROAD-014](37-implementation-roadmap.md#road-014) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Сохранить быстрые фикстуры. Добавить отдельно production build + ingress + Next + Nest + isolated Mongo и синтетическое аудио. Ввести матрицу браузеров, устройств, offline, потерь сети и восстановления. [client/playwright.config.ts:1](../../client/playwright.config.ts#L1) · [client/playwright.https.config.ts:1](../../client/playwright.https.config.ts#L1) · [client/tests/e2e/api-fixture.mjs:1](../../client/tests/e2e/api-fixture.mjs#L1) · [scripts/test-db.mjs:120](../../scripts/test-db.mjs#L120) · [server/test/tracks.upload.integration.e2e-spec.ts:1](../../server/test/tracks.upload.integration.e2e-spec.ts#L1)
- Риск внедрения. Высокая стоимость CI и хрупкие задержки. Опираться на состояния и управляемое время.
- Ожидаемый результат и приёмка. Все критические сценарии проходят на одной ревизии, покрытие по платформам и ограничения публично зафиксированы, артефакты очищены от секретов. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Отдельно выключить нестабильный необязательный профиль, сохраняя блокирующий smoke в CI.

<a id="road-017"></a>

### ROAD-017 — Измерить и стабилизировать поиск и агрегаты

**P2 · L · Поиск и MongoDB.** Причина и исходное состояние детализированы в [AUDIT-017](33-risk-register.md#audit-017).

- Зависимости и параллельность. [ROAD-005](37-implementation-roadmap.md#road-005), [ROAD-011](37-implementation-roadmap.md#road-011) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Определить реальные формы запросов, explain на синтетических данных. Для поиска проверить нормализованные индексируемые префиксы либо инвертированный индекс при сохранении семантики. Популярность предагрегировать при пороге, ленту профилировать отдельно. [server/src/track/track.service.ts:615](../../server/src/track/track.service.ts#L615) · [server/src/track/schemas/track.schema.ts:93](../../server/src/track/schemas/track.schema.ts#L93) · [server/src/home/home.service.ts:89](../../server/src/home/home.service.ts#L89) · [server/src/home/home.service.ts:144](../../server/src/home/home.service.ts#L144) · [server/src/track/track-read.service.ts:9](../../server/src/track/track-read.service.ts#L9)
- Риск внедрения. Миграция текста меняет ranking, глубину и полноту. Параллельное чтение с сопоставлением старого результата.
- Ожидаемый результат и приёмка. Сохранены курсоры и доступность, p95 в заданном профиле, зафиксированы examined/returned и execution stages. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Переключатель старого поиска, новые индексы совместимы со старым запросом до успешной приёмки.

<a id="road-018"></a>

### ROAD-018 — Пределы плейлистов, избранного и истории

**P2 · M · Хранение и конкуренция.** Причина и исходное состояние детализированы в [AUDIT-018](33-risk-register.md#audit-018).

- Зависимости и параллельность. [ROAD-005](37-implementation-roadmap.md#road-005), [ROAD-011](37-implementation-roadmap.md#road-011), [ROAD-019](37-implementation-roadmap.md#road-019) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Оставить очередь/плейлист 100 до продуктового решения, добавить paging списков и точечные проверки избранного, срок истории и агрегаты по измерениям. При росте разделить элементы и применять ревизию/курсор. [server/src/playlists/playlists.contract.ts:6](../../server/src/playlists/playlists.contract.ts#L6) · [server/src/playlists/playlists.service.ts:26](../../server/src/playlists/playlists.service.ts#L26) · [server/src/account/account.service.ts:55](../../server/src/account/account.service.ts#L55) · [server/src/account/account.service.ts:93](../../server/src/account/account.service.ts#L93) · [server/src/account/listen.schema.ts:13](../../server/src/account/listen.schema.ts#L13) · [client/features/favorites/FavoritesProvider.tsx:1](../../client/features/favorites/FavoritesProvider.tsx#L1)
- Риск внедрения. Изменение IDs и порядка, инварианты истории и избранного, затраты двойного чтения.
- Ожидаемый результат и приёмка. Сценарии дублей, порядка и конфликта сохраняются. Ответы страниц ограничены, планы и рост при миллионах событий измерены. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Оставить старый read path до завершения backfill, совместимые курсоры или временный возврат на начало.

<a id="road-021"></a>

### ROAD-021 — Явная модель транспорта и подписок

**P2 · M · Аудиодвижок и React.** Причина и исходное состояние детализированы в [AUDIT-021](33-risk-register.md#audit-021).

- Зависимости и параллельность. [ROAD-001](37-implementation-roadmap.md#road-001), [ROAD-011](37-implementation-roadmap.md#road-011), [ROAD-020](37-implementation-roadmap.md#road-020) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Оставить единый HTMLAudioElement. Выделить чистую модель переходов и владение операцией, разделить transport/progress и профилировать подписки. Определить repeat/shuffle, недоступные и одинаковые записи. [client/app/(main)/layout.tsx:20](../../client/app/%28main%29/layout.tsx#L20) · [client/features/player/PlayerProvider.tsx:115](../../client/features/player/PlayerProvider.tsx#L115) · [client/features/player/PlayerProvider.tsx:172](../../client/features/player/PlayerProvider.tsx#L172) · [client/features/player/PlayerProvider.tsx:319](../../client/features/player/PlayerProvider.tsx#L319) · [client/features/player/PlayerProvider.tsx:432](../../client/features/player/PlayerProvider.tsx#L432)
- Риск внедрения. Асинхронный play после переключения, неожиданный autoplay и потеря Media Session. Сохранить инварианты и тест таймлайна.
- Ожидаемый результат и приёмка. Один слышимый источник, корректность повторов, одинаковых entryId по позициям, удаления, восстановления и блокировки экрана. Замер количества commits и времени. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Сохранить старый transport до сравнительной проверки, оставить контракт настроек и очереди.

<a id="road-022"></a>

### ROAD-022 — Пределы waveform и фоновой работы

**P2 · M · Память, энергия и трафик.** Причина и исходное состояние детализированы в [AUDIT-022](33-risk-register.md#audit-022).

- Зависимости и параллельность. [ROAD-011](37-implementation-roadmap.md#road-011), [ROAD-014](37-implementation-roadmap.md#road-014), [ROAD-021](37-implementation-roadmap.md#road-021) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Снять сеть, CPU/GPU, память и частоту обновлений для фонового и полноэкранного режима. При выявленном пике использовать компактные предрасчитанные пики или отключаемый анализ, управлять прогревом по видимости и сети. [client/features/player/waveform.ts:1](../../client/features/player/waveform.ts#L1) · [client/features/player/PlayerProvider.tsx:384](../../client/features/player/PlayerProvider.tsx#L384) · [client/public/audio-cache-worker.js:62](../../client/public/audio-cache-worker.js#L62) · [client/features/player/fullscreen-player.css:1](../../client/features/player/fullscreen-player.css#L1) · [client/features/interface-parasite/parasite.css:1](../../client/features/interface-parasite/parasite.css#L1)
- Риск внедрения. Увеличение фоновой нагрузки задач либо потеря визуального отображения в offline. Создать прогрессивный fallback.
- Ожидаемый результат и приёмка. 8 и 24 часа без дрейфа сверх бюджета, расходы против HTMLAudioElement, общий трафик на переходы и warm измерен. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Выключить waveform/прогрев/активные эффекты отдельными настройками, сохранить playback.

<a id="road-023"></a>

### ROAD-023 — Маршрутные бюджеты, границы рендера и ошибок

**P2 · M · Next.js и frontend.** Причина и исходное состояние детализированы в [AUDIT-023](33-risk-register.md#audit-023).

- Зависимости и параллельность. [ROAD-001](37-implementation-roadmap.md#road-001), [ROAD-011](37-implementation-roadmap.md#road-011) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Разобрать build routes, cold/warm и client chunks, сохранить один layout плеера. Отделить общие провайдеры от тяжёлых UI, добавить локальные error/loading boundaries на доказанные пути. Разобрать agentFeedback на кандидате. [client/next.config.ts:3](../../client/next.config.ts#L3) · [client/app/(main)/layout.tsx:13](../../client/app/%28main%29/layout.tsx#L13) · [client/app/(main)/tracks/page.tsx:1](../../client/app/%28main%29/tracks/page.tsx#L1) · [client/features/tracks/api/getTracksPage.ts:1](../../client/features/tracks/api/getTracksPage.ts#L1) · [client/app/layout.tsx:1](../../client/app/layout.tsx#L1) · [client/theme/AppThemeProvider.tsx:1](../../client/theme/AppThemeProvider.tsx#L1)
- Риск внедрения. Hydration mismatch при языке/теме и потеря аудио при смене layout. Проверить обе темы и EN/RU, прямой вход, навигацию и отказ API.
- Ожидаемый результат и приёмка. Числа из метрик, stable SSR с JS и без, отсутствие лишних client waterfalls и восстановление route boundary. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Вернуть совместимый layout/предыдущий чанк, сохранить теги и контракт плеера.

<a id="road-024"></a>

### ROAD-024 — Доказать WCAG 2.2 AA для основных сценариев

**P1 · M · Доступность.** Причина и исходное состояние детализированы в [AUDIT-024](33-risk-register.md#audit-024).

- Зависимости и параллельность. [ROAD-020](37-implementation-roadmap.md#road-020) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Пройти клавиатуру и экранные дикторы по регистрации, каталогу, загрузке, очереди, плееру и удалению. Проверить reflow 320 CSS px, увеличение, контраст обеих тем и динамических обложек, safe area и reduced motion. [client/app/globals.css:38](../../client/app/globals.css#L38) · [client/features/queue/components/QueuePanel.tsx:68](../../client/features/queue/components/QueuePanel.tsx#L68) · [client/features/player/FullscreenPlayer.tsx:31](../../client/features/player/FullscreenPlayer.tsx#L31) · [client/features/tracks/components/TrackRow.tsx:46](../../client/features/tracks/components/TrackRow.tsx#L46) · [client/tests/e2e/visual-hierarchy.spec.ts:1](../../client/tests/e2e/visual-hierarchy.spec.ts#L1)
- Риск внедрения. Изменение фокуса может мешать горячим клавишам. Проверять после закрытия диалогов и смены маршрута.
- Ожидаемый результат и приёмка. Нет нарушений WCAG AA по согласованному скоупу, клавиатурный аналог перемещения, диктор объявляет имя и состояние, контакты поддержки доступны. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Вернуть прежний визуальный стиль с сохранением обязательных исправлений доступности.

<a id="road-026"></a>

### ROAD-026 — Границы сервисов и типовые контракты

**P2 · M · Сопровождение и API.** Причина и исходное состояние детализированы в [AUDIT-026](33-risk-register.md#audit-026).

- Зависимости и параллельность. [ROAD-001](37-implementation-roadmap.md#road-001), [ROAD-012](37-implementation-roadmap.md#road-012) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Развести жизненный цикл файлов, поиск и публикацию вокруг текущих сервисов. Добавлять проверку внешних ответов на выделенных границах. Усиливать TS флаги на модулях и унифицировать формат ошибок после проверки старых клиентов. [server/src/track/track.service.ts:55](../../server/src/track/track.service.ts#L55) · [server/src/common/api-error.filter.ts:1](../../server/src/common/api-error.filter.ts#L1) · [server/src/main.ts:29](../../server/src/main.ts#L29) · [client/tsconfig.json:1](../../client/tsconfig.json#L1) · [server/tsconfig.json:1](../../server/tsconfig.json#L1) · [client/lib/server/session.ts:15](../../client/lib/server/session.ts#L15)
- Риск внедрения. Неверные преобразования DTO и изменение ошибок клиентов. Сверять OpenAPI и точечные негативные сценарии.
- Ожидаемый результат и приёмка. Самостоятельно проверяемые use cases, ноль новых type suppressions, успешный schema diff, lint и контракты. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Сохранить старые API и адаптеры до успешной проверки, откатить внутреннее разбиение совместимым изменением.

<a id="road-028"></a>

### ROAD-028 — Сократить повторные операции дедупликации

**P3 · M · Алгоритмы загрузки.** Причина и исходное состояние детализированы в [AUDIT-028](33-risk-register.md#audit-028).

- Зависимости и параллельность. [ROAD-012](37-implementation-roadmap.md#road-012), [ROAD-017](37-implementation-roadmap.md#road-017) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. После анализа разнести абсолютные и приближённые гарантии, подтвердить backfill ключей, исключить доказанно повторные проверки вне окна конкуренции. Измерить кандидатов и разнести обработку партий. [server/src/track/track.service.ts:141](../../server/src/track/track.service.ts#L141) · [server/src/track/track.service.ts:317](../../server/src/track/track.service.ts#L317) · [server/src/track/track.service.ts:335](../../server/src/track/track.service.ts#L335) · [server/src/file/audio-fingerprint.service.ts:1](../../server/src/file/audio-fingerprint.service.ts#L1) · [server/src/scripts/audio-backfill.ts:1](../../server/src/scripts/audio-backfill.ts#L1)
- Риск внедрения. Ложно отклонённые версии релиза и пропущенные дубли. Сравнить отобранные реальные классы на синтетических и разрешённых данных.
- Ожидаемый результат и приёмка. Фикстуры exact и near-duplicate совпадают с утверждённой политикой. Замерены число декодирований, кандидаты и p95 публикации. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Вернуть прежний поиск кандидатов, сохранив версию отпечатка и точные уникальные индексы.

<a id="road-027"></a>

### ROAD-027 — Расчёт ёмкости и бюджет выпуска

**P2 · L · Масштаб и расходы.** Причина и исходное состояние детализированы в [AUDIT-027](33-risk-register.md#audit-027).

- Зависимости и параллельность. [ROAD-011](37-implementation-roadmap.md#road-011), [ROAD-014](37-implementation-roadmap.md#road-014), [ROAD-015](37-implementation-roadmap.md#road-015), [ROAD-017](37-implementation-roadmap.md#road-017), [ROAD-018](37-implementation-roadmap.md#road-018), [ROAD-022](37-implementation-roadmap.md#road-022) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. Провести согласованный нагрузочный профиль с синтетическими данными. Сопоставить затраты за час, storage, cache hit и query latency, зафиксировать триггеры роста и бюджет. Измерить пиковую конкуренцию загрузки и прослушивания. [deploy/compose.yml:87](../../deploy/compose.yml#L87) · [server/src/maintenance/maintenance.service.ts:81](../../server/src/maintenance/maintenance.service.ts#L81) · [server/src/track/track.service.ts:1](../../server/src/track/track.service.ts#L1) · [client/public/audio-cache-worker.js:62](../../client/public/audio-cache-worker.js#L62) · [docs/production-readiness.md:198](../../docs/production-readiness.md#L198)
- Риск внедрения. Искажение теста слишком быстрым кешем или нехарактерным bitrate. Вести холодный/тёплый и смешанный профили.
- Ожидаемый результат и приёмка. Отчёт по всем масштабам, граница пропускной способности и цена слушатель-часа отслеживаются, SLO выбран обоснованно. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Вернуть базовую топологию, смену хранилища и доставки откатывать через dual-read и совместимые ссылки.

## Продуктовые расширения

<a id="road-029"></a>

### ROAD-029 — Выбрать продуктовую область offline и продвинутого аудио

**P4 · M · PWA и расширения.** Причина и исходное состояние детализированы в [AUDIT-029](33-risk-register.md#audit-029).

- Зависимости и параллельность. [ROAD-013](37-implementation-roadmap.md#road-013), [ROAD-014](37-implementation-roadmap.md#road-014), [ROAD-016](37-implementation-roadmap.md#road-016), [ROAD-027](37-implementation-roadmap.md#road-027) Работу по документации, фикстурам и оценке можно начать до интеграции, исходящие зависимости видны в [графе](36-dependency-graph.md).
- Изменения. После принятия требований выбрать offline manifest и установку, gapless/crossfade, выбор устройств, AAC/Opus или адаптивную доставку по измеренным причинам. Выбирать функции независимо. [client/public/audio-cache-worker.js:5](../../client/public/audio-cache-worker.js#L5) · [client/features/player/PlayerProvider.tsx:384](../../client/features/player/PlayerProvider.tsx#L384) · [client/next.config.ts:3](../../client/next.config.ts#L3) · [server/src/file/media-validator.service.ts:44](../../server/src/file/media-validator.service.ts#L44)
- Риск внедрения. Расходы на время разработки, транскодирование, хранение и браузерные различия. Начать с ограниченного флага.
- Ожидаемый результат и приёмка. У каждой выбранной функции утверждён сценарий, прирост качества или иная цель и тесты обратной совместимости. Доказательство сохранить вместе с SHA, версиями, результатом и ответственным в журнале выпуска.
- Откат. Выключить экспериментальные пути через настройки без прерывания текущего трека.

<a id="road-030"></a>

## Релизный шлюз ROAD-030

Владелец релиза проверяет все P0 и P1 по [чек-листу](38-production-checklist.md) и принимает достигнутость SLO для утверждённого профиля. Зависимости включают все обязательные задачи, а также способ получения измерений и их базовую линию из ROAD-027. Опциональную ROAD-029 выполняют только при утверждении функции. Для P2/P3 зафиксировать, какие результаты нужны на выбранном стартовом масштабе, срок остальных и ответственного. План проверки включает репетицию отката или перекрытия входящего трафика. Трудоёмкость самого шлюза S, риск выпуска высокий. Артефакт — решение владельца релиза и набор подписанных либо управляемо зафиксированных доказательств привязанных к версии.
