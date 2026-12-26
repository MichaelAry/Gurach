# Durable audio processing (task 22)

The browser opts into background processing with `X-Gurach-Upload-Mode:
background` on `POST /api/tracks`. The same header may also be supplied as
`X-Upload-Mode: background` (sent by the web client) so ingress proxies that
strip unknown `x-gurach-*` headers preserve the mode; conflicting or other
values are rejected with 400. The BFF streams the bounded multipart body to
`POST /tracks/uploads`, which returns **202** with `operationId`, `trackId` and
`status: queued` after fsync of the private inputs and durable Mongo intent.
`GET /api/tracks/uploads/:operationId` proxies the authenticated, owner-only
`GET /tracks/uploads/:operationId`. Status is `queued`, `processing`, `published`
or `failed`, with a safe `errorCode` on failure. A track ID in a 202 is reserved;
it is playable only after `published`. No partial Track enters catalogue reads.
The form polls status without resending multipart and remembers the operation
in sessionStorage so a reload in the same tab resumes polling. Closing the tab
or aborting a browser request after acceptance does not cancel processing.

Compatibility is explicit: unmodified callers of `POST /tracks` and the BFF
without the mode header retain the synchronous **201 TrackDetail** contract.
The synchronous route also publishes compatible MP3, never the uploaded original;
its private request staging is discarded after completion. Existing published
track keys and URLs are unchanged. The new form uses the background
mode; older clients can migrate separately. OpenAPI describes both server
routes and the status response. No external broker or queue dependency is added.

## Worker and recovery

MaintenanceService's existing Mongo claim/lease/heartbeat and `maintenance:once`
handle `queued -> processing -> done` and failure `-> cleanup -> done`.
The result remains `published` or `failed` after cleanup. Each claim has a new
token, a 30-second lease and a 10-second heartbeat. Expired leases resume after
restart. At most three processing claims execute; retries use the existing
5-second exponential backoff. Invalid media and duplicate conflicts go directly
to cleanup. Cleanup keeps retrying with capped backoff on I/O outages so files
and quota holds are not silently abandoned. A one-hour quota expiry fences
activation and schedules cleanup. The API validates account availability again
when committing the reservation.

One worker processes one operation at a time per application process. FFmpeg
runs locally with one encoder/filter thread, a 120-second wall timeout and
prlimit bounds of 60 CPU seconds, 1 GiB address space and 50 MiB output.
`FFMPEG_PATH`, `FFPROBE_PATH`, `FPCALC_PATH` and `MEDIA_PRLIMIT_PATH` use the existing
system dependencies; missing dependencies fail closed. Output is MP3, 192 kb/s,
44.1 kHz stereo; originals are limited to one hour. Output is validated again,
and duration mismatch rejects size-limited/truncated output. Long/high-complexity
inputs can fail these limits; success is never reported for truncated audio.

Original audio and cover stay in the owner-only operation directory below
`MEDIA_STAGING_DIR`, outside `STATIC_DIR`. Only the compatible MP3 and public
cover are published. Static access still requires an active track reference;
originals have no public URL or download route. Deletion removes private inputs
as well as public files. Attempt-local encoded copies are removed before the
activation transaction, on normal failure, before retries and by recovery
housekeeping. Pre-publication identity, byte/PCM and whole-recording fingerprints
reuse tasks 02/13. Both source and encoded audio are checked against the active
catalogue; the existing unique indexes fence concurrent exact/identity conflicts.

Publication reuses preallocated keys. An existing target is accepted only if its
SHA-256 matches the attempted publication. Activation, quota commit, operation
completion and the single activation outbox event commit in one Mongo
transaction fenced by the current unexpired token. A retry after a partial copy
therefore does not insert a second track or event. Late filesystem writes from
a stale process remain subject to the existing media reconciliation procedure;
Mongo fencing and active-reference checks prevent their public activation.

Admission reserves a conservative **170 MiB**: original + encoded temporary +
public compatible audio (3 x 50 MiB), plus private and public covers (2 x 10 MiB).
Commit charges actual retained original audio, compatible audio and both cover
copies. Each accepted job occupies one track quota slot until publication or
cleanup. Failed cleanup releases reserved quota; deletion releases committed
quota after media removal. The existing 012 quota verification/backfill also
counts retained private inputs for published background jobs. No new database
index or migration application is required for the job states.

The 2026-12-23 run included the media tools and all 62 local Mongo integration tests. Only the initial queue expectation failed. Release checks for job recovery, complete backups, Range and unpublishing are tracked in PROD-13–16. See the [current assessment](../execution/acceptance-report.md) and [operational requirements](../production-readiness.md).

## Release and verification

Follow [task 20's runbook](../execution/migrations.md): freeze writers and workers,
drain operations, snapshot Mongo **and both media directories**, record checksums
and application SHA. `MEDIA_STAGING_DIR` now contains retained originals, not
just disposable temporary files; include it in encrypted backup and restore.
The local coordinated backup/restore tool and its isolated rehearsal are
documented in [backup and restore](backup-restore.md).
Restore all three together in an isolated target before starting maintenance.
Never restart the previous application version with new pending job states;
drain jobs first or restore the matching pre-release snapshots. Reconciliation
continues to protect all non-done operation keys and never sweeps staging by age.

On an actual deployment, verify the public `PUBLIC_URL` through its configured
reverse proxy: full GET/HEAD Content-Type `audio/mpeg`, ranged GET **206** with
correct `Content-Range`/length, browser playback and a seek into the middle of the
track. Also check an old URL and that private input paths return 404. Do not
configure the proxy to serve `MEDIA_STAGING_DIR` or bypass active-media checks.
Local verification uses an actual streaming HTTP proxy in front of Nest and
Chromium playback/seek; deployment-specific proxy configuration still requires
the same smoke check at release time.

Verified locally for this change: server/client typechecks and production builds;
server lint and lint of the changed client files; OpenAPI/client contract drift;
117 server and 136 client unit checks; seven existing upload/queue/audio-cache
browser checks (the existing upload fixture/assertion now follows 202 + polling).
The disposable authenticated replica-set suite passes 57/58 checks, including
all upload/recovery and migration checks. Its queue assertion at
`auth-permissions.e2e-spec.ts:80` also fails on an untouched `origin/main` archive.
Full client lint has a pre-existing `set-state-in-effect` error in
`TracksCatalogue.tsx` and an unused-variable warning in `BackButton.tsx`.

An isolated manual Nest + streaming HTTP proxy + Chromium check passed private
input retention/access denial, owner-only status, abandoned lease recovery,
retry after audio-only publication, stable keys, single activation event,
retained-byte quota, duplicate cleanup/quota release, three failed encoding
claims, original/public deletion, old WAV URL ranges, MP3 MIME/206/Content-Range
and seek/playback. No new test cases were added to the repository.

## PROD-14: границы недоверенных медиа и внешних источников

Решение относится к активной ревизии `e9a2a971` с обновлёнными зависимостями PROD-01 и аудитом 26.12.2026.
Проверки используют только локальные синтетические фикстуры, заглушки `fetch` и подменённый DNS-resolver без сетевых обращений.

- **Лимиты загрузки.** BFF (`client/app/api/tracks/route.ts`) потоково считает тело и отклоняет
  более 61 МиБ, включая накладные расходы multipart; Nest в `UploadAdmissionGuard` отклоняет
  заявленный `Content-Length` больше `FILE_POLICY.maxUploadBodyBytes` (61 МиБ) до создания staging.
  `Multer` ограничивает аудио 50 МиБ, обложку 10 МиБ, 2 файла, 5 полей, 8 частей, имя поля 32
  символами и поле 100 000 байтами; `validateUploadFields` дополнительно ограничивает
  `catalogMetadata` 16 КиБ и длины полей. Сумма файлов, полей и 64 КиБ запаса на заголовки
  укладывается в 61 МиБ (`file-policy.spec.ts`). Синхронный и фоновый пути используют один
  `UploadStagingInterceptor`; одновременно принимается не более 2 загрузок на процесс, очередь
  лишних отклоняется с 429. Файлы пишутся эксклюзивно в приватный каталог операции `0700/0600`
  вне `STATIC_DIR`, без symlink и с UUID-именами только через `FileService`.
- **Разбор и декодирование.** Тип проверяется по сигнатуре (`file-type`) вместе с расширением,
  затем Sharp/ffprobe; SVG/HTML не имеют разрешённой сигнатуры и отклоняются до Sharp.
  Обложка: не более 40 млн пикселей, 100 кадров и 4 каналов, декодирование в серую с проверкой
  объёма сырых данных не более 4 байт на пиксель. Sharp настроен глобально на 1 поток,
  кэш 32 МиБ/16 элементов, тайм-аут обработки 10 с и общий слот на 2 одновременных декодирования
  (до 128 ожидающих) для проверки и превью; при переполнении — 503. Аудио: максимальная
  длительность 3600 с проверяется сразу после `ffprobe` и до вычисления отпечатков;
  `ffprobe` запускается через `prlimit` (`--as=1GiB --cpu=30 --fsize=1MiB --core=0`) с тайм-аутом
  10 с, пределом вывода 1 МиБ, `protocol_whitelist=file`, `format_whitelist` (mp3/wav/ogg/mov/aac/flac),
  не более 2 активных и 8 ожидающих проверок. FFmpeg-кодирование: фиксированный массив аргументов
  без shell, те же `protocol_whitelist=file` и `format_whitelist`, один поток, `max_alloc` 64 МиБ,
  `prlimit --as=1GiB --cpu=60 --fsize=50MiB --core=0`, тайм-аут 120 с, лимит 2 одновременных
  кодирований (8 ожидающих) и повторная проверка производного файла. Fingerprint-сервис
  открывает вход через `O_NOFOLLOW`, передаёт только локальный дескриптор/raw PCM (`ffprobe`/`ffmpeg`
  с `protocol_whitelist=file` и `format_whitelist`; `fpcalc` получает только s16le PCM на stdin),
  ограничивает PCM часовым окном, Chromaprint JSON — 4 МиБ, одновременно выполняется не более
  2 задач (до 8 ожидающих). Все запуски `ffmpeg`/`ffprobe`/`fpcalc` идут только через `prlimit`;
  если `prlimit` или инструмент недоступны либо лимит не применился, операция завершается
  ошибкой 503 без неограниченного fallback-режима. Превью обложек ограничены 40 млн пикселей,
  общим слотом Sharp и тайм-аутом 10 с.
- **Внешние запросы.** Все провайдеры используют `providerFetch`/`validateProviderUrl`:
  только `https:` без логина, нестандартного порта, фрагмента и IP-адреса; хосты фиксированы
  по источникам (`musicbrainz.org`, `ws.audioscrobbler.com`, `api.discogs.com`,
  `www.theaudiodb.com`; для обложек — `coverartarchive.org`, `archive.org` и хосты `ia*.archive.org`
  и `ia*.us.archive.org`). Дополнительно `providerFetch` передаёт в Node fetch (undici) Agent с
  guarded lookup: перед открытием сокета разрешаются все A/AAAA, ответ отклоняется при пустом
  или смешанном списке и при любом loopback/private/CGNAT/link-local/multicast/documentation/
  benchmark/Teredo/6to4/NAT64/ULA/IPv4-mapped адресе; подключение идёт к проверенному адресу,
  что закрывает rebinding-разрыв между отдельной проверкой DNS и соединением. JSON-провайдеры
  запрещают редиректы (`redirect: 'error'`), обложки следуют только по разрешённым хостам
  вручную (не более 4 переходов), каждый новый хост проходит ту же проверку URL и DNS при
  соединении. Ответы ограничены 2 МиБ для JSON и 10 МиБ для обложки как по `Content-Length`,
  так и по потоку; тайм-ауты запросов 4 с (общий дедлайн поиска/деталей — 8/9 с). Внешние
  провайдеры в проверках заменены локальными `fetch`-заглушками и подменённым resolver без
  сетевых обращений; реальные DNS/HTTP-запросы не выполнялись.
- **Решение по сканированию и карантину.** В первой версии антивирусное сканирование не
  включено: принимаются только известные медиаформаты, проверенные сигнатурой и полным
  декодированием с ограничениями; публичное аудио всегда перекодируется в MP3 192 кбит/с,
  имена файлов — UUID, оригиналы остаются приватными и не отдаются по HTTP, SVG и активное
  содержимое не принимаются. Остаточный риск — уязвимость декодера нулевого дня; он снижается
  лимитами ресурсов, приватностью оригиналов и регулярным обновлением зависимостей/образов
  (PROD-01/02/26). Отклонённые и повреждённые файлы удаляются вместе с staging; автоматически
  принятые медиа не помещаются в карантин. Для осиротевших/неоднозначных публичных файлов
  остаётся ручной карантин `media:reconcile` (`.local/media-quarantine/`). При изменении модели
  угроз сканирование добавляется до публикации в `TrackPublicationService` с карантином вне
  `STATIC_DIR` и блокировкой выдачи до ручного решения. Sharp/libvips работает в процессе API
  и не изолирован отдельным `prlimit`/cgroup; лимиты пикселей, каналов, времени, кэша и слота
  ограничивают работу, но жёсткий предел памяти ОС требует контейнера/cgroup/отдельного
  обработчика (условие эксплуатации PROD-04/05). На сетевом уровне приложение запрещает
  произвольные протоколы FFmpeg, не-network загрузчики Sharp и неразрешённые адреса провайдеров;
  полная изоляция egress (firewall/network namespace только к разрешённым провайдерам) остаётся
  условием площадки, а не проверенным свойством локального стенда.

Проверки PROD-14 (включая дополнительный аудит 26.12.2026): `npm test --prefix server` — 162/162,
`npm test --prefix client` — 204/204 (включая проверку границы 61 МиБ), typecheck/lint обоих
пакетов, `npm run tools:build --prefix server`, `npm run build --prefix server` и
`npm run test:isolated --prefix server` — 87/87 на одноразовой MongoDB 8.3.17 и локальных
FFmpeg/ffprobe/fpcalc/prlimit. Добавлены проверки лимита длительности, переполнения очередей
проб/кодирования/Sharp, fail-closed при отсутствии `prlimit`, фиксированных whitelist-аргументов
`ffprobe`/`ffmpeg`/`fpcalc`, отказа SVG/HTML до Sharp, DNS-фильтра private/mixed/reserved-ответов
и подключения без сокета к запрещённому адресу, allowlist/редиректов/размера ответа провайдеров
и отклонения заявленного тела >61 МиБ до staging с освобождением admission. Внешняя сеть не
использовалась; добавлена прямая зависимость `undici@6.29.2` (аудит — 0). Условия эксплуатации:
OS/cgroup-изоляция памяти Sharp и egress-firewall/network namespace для полного запрета
произвольного сетевого доступа остаются внешними требованиями площадки (PROD-04/05), не
проверенными локально.

## PROD-15: отказоустойчивость фоновых операций, квот и операторский разбор

- **Состояние и границы.** `mediaoperations` хранит `queued/processing/uploading/publishing/cleanup/done`,
  аренду `leaseToken/leaseUntil` (30 с, heartbeat 10 с), `attempts`, `lastErrorCode` и новые
  метки `startedAt` (первый захват) и `completedAt` (терминальное завершение). Для фоновой
  загрузки допускается не более `MAX_UPLOAD_ATTEMPTS = 3` попыток обработки; после третьего
  сбоя операция переводится в `cleanup` с `result: failed`, после чего очистка освобождает
  резерв квоты. Ожидание считается как `startedAt - createdAt`, обработка — как
  `completedAt - startedAt`; в отчёте они выводятся отдельными полями `waitMs` и
  `processingMs`.
- **Квоты и остановка.** Резерв `UPLOAD_RESERVE_BYTES` создаётся при приёме, коммитится в
  одной Mongo-транзакции с `Track`/`operation`/событием кеша и освобождается при отказе или
  истечении часовой брони. `MediaCleanup.recoverUploads` переводит просроченные брони в
  `cleanup` (`quota_expired`), удаляет staging и освобождает reserve; финализация очистки
  повторно безопасна и пишет `completedAt`. Файлы публикуются идемпотентно по SHA-256
  заранее выделенного ключа, поэтому повтор после одного записанного файла или сбоя
  транзакции не создаёт второй трек/событие/квоту; потеря аренды отсекается проверкой
  `leaseToken` до публикации и в транзакции.
- **Операторский отчёт и безопасный повтор.**
  ```bash
  npm run operations:report -- --database gurach_test_<name> --report .local/migration-private/operations-report.json
  npm run operations:retry -- --database gurach_test_<name> --operation-id <uuid> --report .local/migration-private/operations-retry-plan.json
  npm run operations:retry -- --database gurach_test_<name> --operation-id <uuid> --report .local/migration-private/operations-retry-apply.json --apply --expected-fingerprint <sha256 из dry-run>
  ```
  Отчёт содержит только безопасные поля (без `upload`, `ownerId`, путей, токенов и текстов),
  сводку по состояниям, `stuck`/`retryable`, причины зависания (`attempts_exhausted`,
  `expired_lease_due`, `overdue`, `cleanup_retrying`) и отдельные агрегаты `waitMs`/`processingMs`.
  Повтор разрешён только для не-терминальной операции без активной аренды, не сбрасывает
  `attempts` и выполняется с проверкой SHA-256 отпечатка цели; apply в текущей фазе ограничен
  изолированной `gurach_test_*` базой. Для терминальной `failed` загрузки исходники уже
  удалены очисткой — требуется повторная загрузка владельцем; для зависшей очистки/удаления
  безопасен повтор `cleanup` с последующим `maintenance:once`.
- **Регламент ручного разбора.** Сначала снять `operations:report` (только чтение), проверить
  `stuck`, `lastErrorCode`, активность аренды и свободное место/доступность Mongo; не удалять
  строки БД, staging и публичные ключи вручную. Если аренда активна — дождаться heartbeat/истечения,
  не перехватывать её. Для просроченной аренды или `cleanup` выполнить `retry` dry-run, сверить
  отпечаток цели и применить; затем `maintenance:once` и проверить, что операция `done`, трек и
  событие ровно одни, квота освобождена/закоммичена один раз, временные `.mp3` удалены. При
  исчерпании попыток загрузки — вернуть ошибку владельцу для повторной загрузки; сохранить
  приватный отчёт и эскалировать повторяющиеся I/O/квотные ошибки.
- **Chromaprint и офлайн-аудит.** Точные совпадения (`nameKey/artistKey`, `fileSha256`,
  `pcmSha256`) защищены частичными уникальными индексами и проверками до публикации. Приближённое
  сравнение Chromaprint остаётся консервативной эвристикой без атомарного уникального индекса:
  два одновременных похожих запроса могут оба опубликоваться; это принятая политика первой
  версии (без автоматического удаления) — такие случаи разбираются по отчёту
  `audio:backfill`/`media:reconcile` на копии, а не удаляются автоматически. `media:reconcile`
  инвентаризирует отсутствующие оригиналы, общие ключи, неопубликованные ключи операций,
  staging, временные файлы и старые сироты; `quarantine` копирует с проверкой SHA-256 и
  журналом восстановления только неизменившиеся и никем не используемые файлы (теперь корректно
  закрывает потоки FileHandle перед `close()`, иначе Node 24 зависал). `audio:backfill` на
  копии считает `fileSha256`/`pcmSha256`/Chromaprint, пишет приватный диск-спул, сообщает
  точные и приближённые коллизии и не применяет изменения без reviewed fingerprint.
- **Измерение стоимости.** На синтетическом профиле 400 кадров/канал без внешней сети
  `similarAudio` на Node 24.21.0 дал в среднем 0,45 мс на пару для 1 канала (5000 пар —
  2250,69 мс), 0,59 мс для 2 каналов (5000 — 2937,94 мс) и 0,89 мс для 8 каналов (1000 —
  885,32 мс). Это квадратичная стоимость по каталогу: для 10 000 треков порядка 50 млн пар
  (~6–12 ч одного ядра на этом профиле), поэтому массовый backfill — только офлайн на копии
  с расписанием и приватным отчётом; живые данные не пересчитывались.

Проверки PROD-15: `npm test --prefix server` — 155/155, `npm test --prefix client` —
204/204, typecheck/lint обоих пакетов, `tools:build` и серверная сборка; полный
`npm run test:isolated --prefix server` — 87/87 на настоящей одноразовой MongoDB 8.3.17 и
локальных медиа (включая 7 сценариев фоновых операций и 1 сценарий аудита/карантина файлов).
Сценарии покрывают восстановление после 202, запись одного файла, сбой транзакции перед
активацией, потерю аренды двумя обработчиками, истечение квоты, исчерпание попыток с
освобождением квоты, повтор доставки события кеша без дублей, отчёт/повтор зависших операций
и аудит файлов. Отдельно проверены CLI `operations:report`/`operations:retry` на одноразовой
Mongo с проверкой отпечатка и отсутствием приватных полей в отчёте.
