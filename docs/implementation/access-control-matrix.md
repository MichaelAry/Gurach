# Матрица доступа и браузерные границы PROD-09

Требования: [PROD-09](../production-readiness.md#prod-09) · [единая очередь](../improvement-backlog.md#очередь) · [разработка](../development.md)

Срез проверен на локальных фикстурах: изолированная MongoDB `gurach_test_*`, `api-fixture.mjs` и синтетические аккаунты/треки. Реальные сервисы, рабочие данные и внешние провайдеры не использовались. Матрица фиксирует ожидаемое поведение контрактов, а не результаты аудита уязвимостей.

## 1. Субъекты

| Обозначение | Кто это |
|---|---|
| Гость | Запрос без сессии (для публичных маршрутов); для приватных получает `401` |
| Владелец | Авторизованный аккаунт, создавший трек, плейлист, комментарий, очередь или личную запись |
| Другой аккаунт | Другой активный пользователь без отношения дружбы/блокировки |
| Друг | Аккаунт с подтверждённой связью `friends`; дружба не расширяет доступ к личным данным |
| Заблокированный | Аккаунт, которого владелец заблокировал; взаимодействие скрыто в обе стороны |
| Администратор | Роль `admin`; может модерировать чужой трек/комментарий, но личные записи и чужие плейлисты остаются недоступны |
| Отозванная сессия | Токен с `revokedAt` или истёкший/отключённый аккаунт; любой приватный маршрут отвечает `401` без изменений |

## 2. Матрица действий

| Действие / объект | Гость | Владелец | Другой | Друг | Заблокированный | Админ | Отозванная сессия |
|---|---|---|---|---|---|---|---|
| `GET /tracks`, `/tracks/:id`, комментарии, `POST /tracks/:id/listen`, `POST /tracks/resolve` | 200/201 | 200/201 | 200/201 | 200/201 | 200/201 | 200/201 | 200/201 (публично) |
| `POST /tracks`, `POST /tracks/uploads` | 401 | 201/202, `ownerId` из сессии | 201/202 | 201/202 | 201/202 | 201/202 | 401 |
| `PATCH /tracks/:id` | 401 | 200 | 403 | 403 | 403 | 200 | 401 |
| `DELETE /tracks/:id` | 401 | 202 | 403 | 403 | 403 | 202 | 401 |
| `POST /tracks/:id/reports` | 401 | создаёт жалобу от себя | от себя | от себя | от себя | от себя | 401 |
| `GET /tracks/reports`, `POST /tracks/:id/unpublish` | 401 | 403 на модерацию | 403 | 403 | 403 | 200/202 | 401 |
| `GET/POST /tracks/:id/comments` | чтение 200, запись 401 | чтение 200, запись от себя | запись от себя, `authorId`/`username` из сессии | запись от себя | запись от себя | запись от себя | чтение 200, запись 401 |
| `DELETE /comments/:id` | 401 | 200 только свой комментарий | 403 на чужой | 403 | 403 | 200 | 401 |
| `GET/PUT /queue` | 401 | своя очередь; `userId` из запроса игнорируется | своя | своя | своя | своя | 401 |
| `GET /account/*`, `PUT /account/preferences`, `PUT/DELETE /account/favorites/:id`, `POST /account/listens` | 401 | только свои данные, `private, no-store` | свои | свои | свои | свои | 401 |
| `GET/PUT /account/music-findings/:viewerId/:id` | 401 | 200/200 при своём `viewerId` | 403 на чужой `viewerId` | 403 | 403 | 403 | 401 |
| `GET/PUT /account/artwork-wear/:id` | 401 | своя запись | своя | своя | своя | своя | 401 |
| `GET /tracks/uploads/:operationId` | 401 | 200 только своя операция | 404 | 404 | 404 | 404 | 401 |
| `GET/POST /playlists`, `GET/PUT /playlists/:id`, `PUT /playlists/:id/sharing` | 401 | свои, ревизия и ротация/отзыв ссылки | 404 на чужой плейлист | 404 | 404 | 404 | 401 |
| `GET /playlists/shared/:token` | 200 только для действующего `link`-токена; `private, no-store` | 200 по ссылке | 200 по ссылке | 200 по ссылке | 200 по ссылке | 200 по ссылке | 200 по ссылке |
| `GET /notifications`, `/notifications/unread-count`, `PUT /notifications/:id/read` | 401 | только свой inbox | свой inbox, чужое чтение 404 | свой inbox | свой inbox; скрытые события не видны | свой inbox, чужое чтение 404 | 401 |
| `GET /friends*`, `/users/*` | 401 | свои связи/профиль | свои, `unavailable` скрыт | `friends` | профиль скрыт `404` в обе стороны, запросы 404 | свои связи | 401 |
| `POST /metadata/search`, `/metadata/details`, `GET /metadata/artwork/:mbid` | 401 | 200 только с сессией; ключи провайдеров остаются на сервере | 200 | 200 | 200 | 200 | 401 |
| `/static/audio/*`, `/static/picture/*` | активный трек 200/206/HEAD; удалённый или модерированный 404; `private, no-store` | так же | так же | так же | так же | так же | так же |
| Закрытые оригиналы `MEDIA_STAGING_DIR` | не маршрут веб-сервера; вне `STATIC_DIR`; только Nest/worker | — | — | — | — | — | — |

`404` на чужой плейлист, профиль заблокированного и операцию загрузки выбран намеренно: он не подтверждает существование приватного объекта. Поля `userId`, `ownerId`, `role`, `authorId`, `username` и `visibility` из тела/запроса не повышают права; Nest берёт субъекта из `Bearer`-сессии, а BFF — из HttpOnly-cookie.

## 3. BFF, Origin, CSRF и CORS

- Все браузерные мутации `/api/*` проходят `checkBrowserMutation`: точное совпадение `Origin` с `APP_ORIGIN` и заголовок `X-Gurach-Request: 1` до чтения тела и до вызова Nest. В production отсутствующий/некорректный `APP_ORIGIN` даёт `503`, чужой Origin или отсутствие маркера — `403`.
- Исключение — внутренний callback `/api/internal/cache-events`: он аутентифицируется отдельным `CACHE_EVENT_SECRET` и не является браузерным маршрутом.
- BFF прокидывает только cookie сессии как `Authorization: Bearer`, не пересылает браузерные `Authorization`, `Cookie`, `x-user-*` и не принимает `userId`/`ownerId` от клиента.
- CORS Nest задаёт явным списком `CORS_ORIGINS`; каждый элемент проверяется как точный HTTP(S)-origin без `*`, пути, query, fragment и credentials. Разрешены методы `GET/HEAD/POST/PUT/PATCH/DELETE`, заголовки `Accept/Authorization/Content-Type/Range/X-Gurach-Request/X-Gurach-Upload-Mode/X-Request-Id`; наружу открыты `Accept-Ranges`, `Content-Disposition`, `Content-Length`, `Content-Range`. `credentials` выключен, wildcard не используется.
- Приватные ответы Nest и BFF имеют `Cache-Control: private, no-store`. Общие ссылки дополнительно получают `Referrer-Policy: no-referrer`, `Cache-Control: no-store` (BFF — `private, no-store`) и `X-Robots-Tag: noindex, nofollow, noarchive`.
- Токен общей ссылки хранится в БД только как SHA-256, возвращается один раз при создании/ротации, не входит в списки, не пишется в Referer (политика `no-referrer` на странице, API и общем прокси), не индексируется, ротация отзывает старый токен, `private` отзывает текущий. `redactSecrets` вырезает токены из `/playlists/shared/...` и `/api/playlists/shared/...` в сообщениях ошибок.

## 4. CSP и защитные заголовки

Браузерные ответы Next (HTML, `/api/*`, worker и статика) получают:

- `Content-Security-Policy` (по умолчанию) или `Content-Security-Policy-Report-Only` при `CSP_MODE=report-only` (также поддерживается `CSP_REPORT_ONLY=true` для поэтапного включения/отката);
- nonce на каждый запрос; `script-src 'self' 'nonce-…' 'strict-dynamic'` (в dev дополнительно `'unsafe-eval'`, без него в production), `style-src 'self' 'unsafe-inline'` для MUI/Emotion и Next, `font-src 'self'` для локального Onest, `img-src`/`media-src` с `blob:` и только публичными медиа-адресами (`'self'` для TLS ingress, явный `MEDIA_PUBLIC_URL`/`PUBLIC_URL`, точный loopback API или loopback-порты для direct-loopback), `connect-src` с теми же публичными медиа-адресами (в dev также `ws: wss:`), `worker-src 'self' blob:`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`; `upgrade-insecure-requests` добавляется только при HTTPS `APP_ORIGIN` (в HTTP direct-loopback его нет);
- `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Permissions-Policy` (камера, микрофон, геолокация, платежи, USB, датчики и `interest-cohort` выключены), `Referrer-Policy: strict-origin-when-cross-origin` (для общих ссылок `no-referrer`). `Strict-Transport-Security` приложение не выставляет: HSTS добавляет только ingress после явного `tls.hsts.enabled` и утверждения домена (PROD-05), с `includeSubDomains` только по конфигу ingress;
- `API_URL` — внутренний upstream Next → Nest; он не попадает в CSP и заголовки браузера, даже если задан как `http://api:5000`. В direct-loopback стенде `APP_ORIGIN=http://127.0.0.1:<webPort>` и внутренний `API_URL=http://api:5000` дают loopback-разрешение только для медиа-портов; при TLS ingress `APP_ORIGIN=https://<public>` медиа приходят с того же origin через `'self'`.

Nest на всех ответах (API, JSON, медиа, ошибки) отдаёт `nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Permissions-Policy` и CSP `default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`; HSTS остаётся ответственностью ingress. Медиа по-прежнему открывается только после проверки активного трека и отсутствия модерации; Range/HEAD/скачивание сохраняют прежние заголовки.

Штатные режимы: direct-loopback (`NODE_ENV=production`, `APP_ORIGIN=http://127.0.0.1:<port>`, внутренний `API_URL=http://api:5000`) — без `upgrade-insecure-requests`, без HSTS, без внутреннего имени в CSP; TLS ingress (`APP_ORIGIN=https://<public>`, `API_URL` остаётся внутренним) — `upgrade-insecure-requests` и `'self'` для медиа, без HSTS на приложении; report-only (`CSP_MODE=report-only`) — только `Content-Security-Policy-Report-Only`; production HTML получает nonce в `script-src` и соответствующих `script[nonce]`. Playwright Chromium под enforceable CSP открывает каталог, шрифт, MUI-стили, изображения/`blob:`-превью, Service Worker аудиокеша и воспроизведение с Range. Отдельный сборщик CSP-отчётов в этой задаче не разворачивался (внешний collector относится к инфраструктуре PROD-05/18).

## 5. Проверки

- `server/test/prod09-access-matrix.e2e-spec.ts` — шесть сценариев на изолированной MongoDB: публичные/приватные границы и заголовки, матрица PATCH/DELETE/модерации треков, комментарии, очередь/аккаунт/загрузки, уведомления/друзья/блокировка, плейлисты и ротация/отзыв ссылок.
- `server/src/common/http-security.spec.ts`, `server/src/common/env-validation.spec.ts` — заголовки, CORS allowlist/preflight, отказ `*`/путей/учётных данных в `CORS_ORIGINS`, редакция токенов.
- `client/lib/security-headers.test.ts`, `client/lib/server/csrf.test.ts`, `client/app/api/playlists/shared/[token]/route.test.ts` — CSP enforce/report-only, direct-loopback/TLS-режимы, отсутствие HSTS и внутреннего `API_URL` в CSP, Origin/CSRF fail-closed, `no-referrer` и отсутствие сессии/токена в ответе общей ссылки.
- `client/tests/e2e/security-headers.spec.ts` — реальные заголовки Next/Nest-фикстуры, nonce, отсутствие CSP-нарушений при загрузке и воспроизведении, `no-referrer`/`no-store`/`noindex` на общей ссылке; `production-cookie.spec.ts` — production HTML nonce и отсутствие HSTS/`unsafe-eval` на HTTPS-стенде.
- Полные наборы: `npm test --prefix client`, `npm test --prefix server`, `npm run test:isolated --prefix server`, `npm run typecheck`/`lint` обоих пакетов, `npm run build` клиента и сервера, Playwright smoke и HTTPS smoke.
