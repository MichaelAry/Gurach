# Выполненные проверки и следующий тестовый план

Изолированная копия рабочих файлов создана из Git списка с неигнорируемыми новыми файлами. Локальные env, media, пользовательская Mongo и кэш Next не переносились. Использованы Node 24.21.0/npm 11.19.0, lock с offline-кешем, локальные инструменты ffmpeg, ffprobe, fpcalc и библиотеки Chromium, Docker для отдельного тестового replica set.

| Проверка | Результат по рабочему снимку |
|---|---|
| npm ci --offline --no-audit | Клиент и сервер прошли из доступного кеша. |
| npm test | Клиент 199/199, сервер 137/137. |
| typecheck, lint, tools:check-config | Прошли. Server lint 8 предупреждений. |
| contracts:check и api:check | Прошёл, OpenAPI и сгенерированные типы в sync. |
| npm run build | Nest и Next прошли. Next собирался с недоступным loopback API. |
| test:isolated | 61/62, несогласованная начальная ревизия очереди. Сценарии после раннего assertion в этом тесте не подтверждены. |
| test:e2e | 73/78. Ошибки избранного, очереди A/B, локализации без JS, переключения EN/RU и поля альбома. Browser API — fixture. |
| test:e2e:https | 0/1, ожидание русского label при входе. Шаг установки и удаления cookie не достигнут. |
| Скрипты и Compose | sh -n, bash -n, node --check и config --quiet для legacy/dev/deploy прошли на тестовых значениях. PowerShell и реальная установка целевых образов не запускались. |
| npm audit и npm audit --omit=dev | Полные деревья дали 10 записей client и 12 server. Исполнение — 1 запись client и 4 server. См. [CI/CD](27-ci-cd.md). |
| ExecutionStats | Четыре запроса на изолированной Mongo и искусственных 10 000 записях. См. [MongoDB](09-mongodb.md). |

| Следующий профиль на стенде | Что зафиксировать |
|---|---|
| Контракты и отрицательные случаи | Гость/владелец/другой аккаунт/оператор, отзыв, устаревшие ревизии, replay допустимого запроса, drop ответа, восстановление и лимиты. |
| Next+Nest+Mongo через публичноподобный proxy | Учётная запись, создание, upload/recovery, media GET/HEAD/Range, смена доступа и воспроизведение. |
| Платформы | Chromium / Chrome / Edge / Brave / Firefox / ESR / Safari, Chrome и Firefox Android, Safari iOS. Windows/Linux/macOS/Android/iOS. На физических телефонах проверить фон/lockscreen, Bluetooth, переходы аудиовыхода, autoplay и батарею. |
| Сеть и хранилища | Медленно, latency/loss, offline/online, смена сети, выключенные cookies, quota, полный диск, дефицит памяти, несколько вкладок и устройств. |
| Сбой инфраструктуры | Переизбрание primary, истёкшая сессия, истекший доступ, недоступность files/CDN/Nest, повторная очередь, restore и потеря ingress. На синтетических данных. |
| Производительность/качество/UX | Load/stress/spike/soak из сценариев, heap/allocations и 24–72 ч playback, качество PCM согласно продукту, визуальная регрессия и WCAG. |

Полная автоматизация допуска, снимки, browser traces и production-пробы должны брать обезличенные данные. Повторять приёмку на общем SHA. Предыдущий отчёт полезен для сопоставления flaky причин и различий веток, включая отдельную диагностику cookie.

## Доказательства и продолжение

[scripts/test-db.mjs:120](../../scripts/test-db.mjs#L120) · [client/playwright.config.ts:1](../../client/playwright.config.ts#L1) · [client/playwright.https.config.ts:1](../../client/playwright.https.config.ts#L1) · [server/test/auth-permissions.e2e-spec.ts:80](../../server/test/auth-permissions.e2e-spec.ts#L80) · [client/tests/e2e/upload.spec.ts:230](../../client/tests/e2e/upload.spec.ts#L230) · [docs/execution/acceptance-report.md:37](../../docs/execution/acceptance-report.md#L37)

Матрица требований [33](35-requirements-matrix.md#section-33). Карточки [AUDIT-001](33-risk-register.md#audit-001), [AUDIT-002](33-risk-register.md#audit-002), [AUDIT-005](33-risk-register.md#audit-005), [AUDIT-011](33-risk-register.md#audit-011), [AUDIT-012](33-risk-register.md#audit-012), [AUDIT-014](33-risk-register.md#audit-014), [AUDIT-020](33-risk-register.md#audit-020), [AUDIT-024](33-risk-register.md#audit-024).
