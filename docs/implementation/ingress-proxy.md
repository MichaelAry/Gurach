# Входной прокси, TLS и сетевые границы (PROD-05)

Срез от 26.12.2026. Реализован самостоятельный модуль входного прокси на
стандартных библиотеках Node.js и проверяемый локальный стенд. Он не меняет
системный trust store, DNS, `/etc/hosts`, firewall, правила Docker или
рабочие данные. PROD-04 стенд (`58eec523`) не копируется: предусмотрен адаптер
к его публичному интерфейсу `state --json` + приватному `stand.env` и
overlay `deploy/stand/compose.override.yml`.

## Интерфейсы для подключения (PROD-04/16/22)

### Конфиг

`deploy/ingress/stand.config.json` — пример локального конфига для имён
`*.gurach.test` и loopback-портов. Пути сертификатов, ключей и edge-секрета
раскрываются из `${ENV}` и обязаны быть абсолютными; сам конфиг проверяется
до запуска:

- `environment`: `local-stand` или `production`;
- `listeners.https` (обязателен) и `listeners.http` (только редирект);
- `tls.minVersion` (`TLSv1.3` по умолчанию, `TLSv1.2` только явно),
  `maxVersion: TLSv1.3`, список сертификатов по хостам, HSTS и интервал
  проверки обновления;
- `edgeSecretFile` — приватный файл `0600`, значение уходит в Next как
  `x-gurach-edge-secret`; входящее значение от клиента всегда затирается;
- `upstreams`: для local-stand разрешён HTTP только на loopback либо на
  явно перечисленные сервисы частной сети стенда (`allowedInsecureHosts`);
  для production обязательны `https`, `caFile`, `serverName` и проверка
  цепочки/имени (`rejectUnauthorized` нельзя отключить), mTLS — парой
  `clientCertFile`/`clientKeyFile`;
- `routes`: упорядоченный allowlist. Первое совпадение пути решает маршрут;
  методы проверяются по кандидатам, лимит тела задаётся на маршрут. Для
  proxy-маршрута задаётся либо один `upstream`, либо `backends` из 2..16
  записей `{ upstream, weight }` (суммарный вес 1..1000, upstream без
  повторов): выбор backend детерминирован по SHA-256 сессионной cookie
  (`__Host-gurach_session`/`gurach_session`), а при её отсутствии — по
  `x-gurach-request` или peer-адресу, поэтому сессия закрепляется за одним
  backend при одинаковом порядке/весах маршрутов;
- `limits`: соединения, одновременные запросы, размер заголовков, тайм-аут
  ответа upstream, тайм-аут запроса и graceful shutdown.

Валидатор (`scripts/ingress/config.mjs`) отклоняет неизвестные поля,
небезопасные production-настройки, дубли/конфликты портов и конфиг, в котором
публичные пути `/api/internal`, `/health`, `/metrics` или произвольный
`/static/` не отклоняются более ранним reject-маршрутом. `describeExposure()`
возвращает матрицу публичных слушателей и внутренних upstream.

### Запуск и управление

```bash
# Проверка конфига и API модуля в изолированном стенде:
node scripts/verify-ingress.mjs [--json] [--keep]

# Запуск прокси по проверенному конфигу (PID 1 friendly):
node scripts/ingress/serve.mjs --config deploy/ingress/stand.config.json
```

`createIngressProxy(config, { logger })` из `scripts/ingress/proxy.mjs`
возвращает `{ config, addresses, exposure, reloadCertificates(),
reloadConfig(config), certificateStatus(now), close() }`. `close()`
перестаёт принимать новые соединения, ждёт активные запросы до
`limits.shutdownTimeoutMs` и затем принудительно закрывает оставшиеся.
`reloadConfig()` и `SIGHUP` в CLI перечитывают сертификаты и конфиг
upstreams/routes без перезапуска и без обрыва keep-alive соединений. При
reload запрещено менять listeners, TLS, edge-секрет, limits и
`internalPolicy` (допустимую сетевую политику: loopback-исключение и список
разрешённых сервисных хостов); ошибка валидации, включая попытку изменить
политику, оставляет прежнюю конфигурацию и маршруты. `additionalAllowedInsecureHosts`
в `prepareStandIngressConfig(...)` и повторяемый `--ingress-allow-host <name>`
у `stand.mjs up --mode tls` заранее разрешают нужные сервисные хосты на старте
контейнера ingress, а не через hot reload. Выведенные из работы
upstream-агенты закрываются после окна ожидания.
Успешные proxy-запросы пишут структурированное событие `ingress.request` с
`requestId`, `method`, `route`, `upstream`, `status`, `durationMs` без
query/cookie/секретов. `SIGTERM`/`SIGINT` выполняют graceful shutdown.

Модуль можно встроить в PROD-22/16: указать upstreams на реальные Next/Nest
(внутренние имена и порты), маршрут `/static/audio/` и `/static/picture/` на
Nest (потоково, с `GET/HEAD/Range`), `/api/` и `/` на Next; не проксировать
`/api/internal`, `/health`, `/metrics`, staging и посторонние `/static/`.
Для PROD-16 достаточно направить публичный медиа-хост/путь на Nest и
проверить GET/HEAD/206/Content-Range/обрыв клиента; для PROD-22 — поднять
TLS-прокси перед production Next/Nest и выполнить сквозной сценарий.

### Совместимость с PROD-04 (state v2)

`scripts/ingress/stand-adapter.mjs` читает результат
`node scripts/stand.mjs state --name <id> --json` (версии 1 и 2; в версии 2
проверяется `id`, `mode`, а для TLS — блок `ingress`) и приватный
`stand.env` (`0600`, без symlink/group/other) и не дублирует логику стенда:

- `readStandStateFromCli` / `readStandStateFile` / `readStandEnvFile` — разбор
  публичного состояния и проверка прав env-файла;
- `checkStandCompatibility({ state, env, publicOrigin })` — сверяет
  `name/project/network/ports/urls`, наличие и различность
  `GURACH_EDGE_PROXY_SECRET`, `GURACH_BFF_PROXY_SECRET` и
  `GURACH_CACHE_SECRET`, отсутствие внешних ключей и соответствие origin;
  секреты не возвращаются в отчёт;
- `adaptStandEnvForIngress({ state, env, publicOrigin })` — формирует
  предлагаемые значения `GURACH_WEB_ORIGIN`, `GURACH_API_PUBLIC_URL`,
  `GURACH_CORS_ORIGINS` и обновлённое состояние; исходный `stand.env` не
  переписывается;
- `prepareStandIngressConfig(...)` — пишет `edge.secret` и
  `ingress.config.json` с правами `0600` в приватный каталог ingress-стенда,
  поддерживает режим `loopback` и `stand-network` (upstream
  `client:3000`/`api:5000` в частной сети Docker стенда); параметр
  `additionalAllowedInsecureHosts` (в CLI стенда — `--ingress-allow-host`
  на `up --mode tls`) заранее добавляет разрешённые сервисные хосты в
  стартовую `internalPolicy`;
- `node scripts/ingress/stand-config.mjs --name <id> --check` и
  `... --mode stand-network --generate-local-pki` — CLI для проверки и
  генерации конфига.
- Follow-up стенда (закреплённые `GURACH_NODE_IMAGE`/`GURACH_MONGO_IMAGE` и
  ревизия источника, сервис `roles`, `MIGRATOR_MONGODB_URI`, динамический
  набор миграций) не меняет `state` версии 2 и адаптер ingress: новые ключи
  `stand.env` относятся к сборке и БД и не попадают в `ingress.config.json`
  или окружение контейнера `ingress`.

В итоговом коммите PROD-05 стенд адаптирован под TLS:

- `node scripts/stand.mjs up --name <id>` по умолчанию создаёт прямой
  loopback-стенд (`mode: direct`); `deploy/stand/compose.override.yml` в этом
  режиме **не подключается**, порты API/web остаются на `127.0.0.1`.
- `node scripts/stand.mjs up --name <id> --mode tls` создаёт `state.mode: tls`,
  выбирает отдельные loopback-порты ingress (`GURACH_INGRESS_PORT`,
  `GURACH_INGRESS_HTTP_PORT`), переводит `GURACH_WEB_ORIGIN`,
  `GURACH_API_PUBLIC_URL` и `GURACH_CORS_ORIGINS` на
  `https://app.<id>.gurach.test:<port>`, генерирует синтетический PKI и
  приватные `ingress.config.json`/`edge.secret` в `.local/ingress/<id>/`
  (каталоги `0700`, файлы `0600`). Только в этом режиме подключается
  `compose.override.yml`: он закрывает прямые host-публикации `api`/`client`
  (`ports: !override []`), добавляет `ingress` на том же закреплённом образе
  web-стенда с ролью `ingress`, read-only монтированием `scripts/ingress` и
  `.local/ingress/<id>`, без секретов в env, не-root UID/GID и ограничениями
  ресурсов.
- `validateStandEnv` принимает оба режима со строгими origin/портами, а
  `verify` для TLS проверяет роль/метки `ingress`, закреплённый image ID,
  монтирования, отсутствие секретов в env/config/логах, права файлов,
  валидность конфига, закрытие `/health` и `/api/internal`, а также HTTPS-вход
  и защищённый API.

Фактическая проверка на реальном Docker-стенде (`40f1ccc6` + итоговый коммит):
прямой `prod04d` — `up`/`verify` 105/105, TLS `prod04t --mode tls` —
`up`/`verify` 138/138; вход `gurach`, `/api/auth/me`, `/api/tracks` и главная
через HTTPS ingress с локальным CA прошли; `stop` → `up` TLS сохранил
`stand.env`; `destroy` удалил только свои контейнеры/тома/образы/состояние;
попытка `destroy` с заранее созданными чужими контейнером и unlabeled-томом
отказалась до удаления и не затронула их. `node scripts/verify-ingress.mjs` —
10/10.

## Маршруты, лимиты и потоки

| Публичный маршрут | Назначение | Политика |
|---|---|---|
| `POST /api/internal*` | callback инвалидации кеша | всегда `404`, наружу не проксируется; Nest ходит к Next по внутренней сети |
| `/health*`, `/metrics*` | liveness/readiness/метрики | всегда `404` снаружи; проверяются внутри площадки |
| `/static/audio/*`, `/static/picture/*` | медиа | только `GET/HEAD`, `upstream: nest`, streaming, тело запроса запрещено, `Range`/`206`/`Content-Range` проходят без буферизации |
| `/api/tracks` POST | загрузка через BFF | до 65 МиБ (как multipart-лимит BFF), streaming с контролем фактически полученных байт |
| `/api/*` остальные | BFF | методы `GET/HEAD/POST/PUT/PATCH/DELETE/OPTIONS`, лимит тела 1 МиБ, streaming ответа |
| `/` остальное | страницы Next | только `GET/HEAD`, тело запрещено |
| произвольный `/static/*` | staging/неизвестные файлы | `404` |

Реализованные ограничения: максимум соединений (`server.maxConnections`),
одновременных запросов (`503` + `Retry-After: 1`), размера заголовков
(`maxHeaderSize`), тайм-аут ожидания ответа/медленного потока upstream
(`504`, сброс upstream), лимит `Content-Length` до подключения к upstream и
потоковый лимит для chunked-тела (`413`, upstream обрывается). При обрыве
клиента (включая обрыв до получения заголовков upstream и в середине
загрузки) upstream-запрос/поток и таймер ожидания уничтожаются в рамках
запроса; синхронный `ERR_STREAM_UNABLE_TO_PIPE` от `pipeline()` при уже
закрытом ответе также обрабатывается локально и не завершает процесс.

TLS и заголовки:

- TLS 1.3 по умолчанию, TLS 1.2 включается только явной настройкой; неизвестный
  SNI, несовпадение SNI и `Host`, недоверенная цепочка и просроченный
  сертификат отклоняются;
- HSTS добавляется только при `tls.hsts.enabled` после проверки домена;
  входящий HSTS от upstream не проходит;
- HTTP-слушатель только отвечает `308` на HTTPS для разрешённого `Host`,
  не проксирует upstream и отклоняет неизвестный `Host`;
- заголовки `Forwarded`, `X-Forwarded-*`, `X-Real-IP`, `x-gurach-edge-secret`,
  `x-gurach-boundary`, `x-gurach-cache-secret` от клиента удаляются; прокси
  подставляет peer-адрес, `x-forwarded-proto: https` и текущий edge-секрет;
  пользовательский `x-gurach-request` и cookie сохраняются;
- запросы с `Early-Data: 1` отклоняются `425 Too Early` до upstream —
  изменяющие запросы не выполняются через ранние данные TLS;
- `CONNECT`, `TRACE` и `Upgrade` отклоняются (`405`/`501`), hop-by-hop
  заголовки удаляются в обе стороны.

Политика внутренних соединений: в production прокси не стартует с HTTP
upstream, без CA/`serverName` или с отключенной проверкой сертификата;
поддерживается mTLS клиентским сертификатом/ключом (приватный файл без
symlink и доступа group/other). Локальный стенд допускает HTTP только для
loopback или явно перечисленных сервисов частной Docker-сети
(`api`/`client`), не для произвольных хостов.

## Сертификаты, продление и отказ

`scripts/ingress/certificates.mjs` проверяет PEM, соответствие SAN хосту,
срок действия (`notBefore..notAfter`), соответствие приватного ключа
сертификату, права ключа и создаёт `SecureContext` до атомарной замены всего
набора. Ошибка загрузки/проверки оставляет прежние сертификаты и записывает
код ошибки (`CERTIFICATE_EXPIRED`, `PRIVATE_KEY_MISMATCH` и др.) без ключей и
PEM. `certificateStatus(now)` возвращает серийный номер, отпечаток, сроки,
остаток дней и предупреждения `certificate_renewal_due`/`certificate_expired`.
Обновление выполняется через `reloadCertificates()`/`SIGHUP` или опрос файлов
(`renewalCheckIntervalMs`); уже открытые keep-alive соединения продолжают
работу, новые получают новый сертификат. Синтетические локальные CA/сертификаты
генерирует `scripts/ingress/stand-pki.mjs` через `openssl` во временном
каталоге `0700`; системные хранилища и реальные домены не затрагиваются.

## Проверено на изолированном стенде

Инструменты: Node `24.21.0`, OpenSSL `3.0.13` (только генерация синтетических
сертификатов). Все процессы слушают `127.0.0.1:0`/выделенные loopback-порты,
имена только `.test`, секреты синтетические, внешние сети не используются.

```bash
node scripts/verify-ingress.mjs
```

Результат: **12 passed, 0 failed**:

1. Валидация конфига, production fail-closed (HTTP upstream, insecure
   hosts/loopback, `.test` restriction, HSTS preload, unknown fields,
   reserved path guard) и матрица exposure.
2. TLS 1.3 по умолчанию, отказ TLS 1.2 без явного разрешения, совместимый
   TLS 1.2-профиль, отказ неизвестного SNI/CA/wrong-host, HSTS на успехе и
   ошибках.
3. HTTP 308-редирект без upstream, подмена/очистка клиентских заголовков,
   edge-секрет, allowlist маршрутов, запрет callback/health/metrics/static,
   `425 Early-Data`, `405/421/400`, traversal.
4. GET/HEAD/206 Range для медиа, потоковая отдача чанков без буферизации,
   обрыв клиента, лимиты `Content-Length` и chunked-тела (`413`), порядок
   маршрутов upload/generic.
5. Обрыв клиента до заголовков upstream и в середине загрузки: upstream
   закрывается немедленно, таймеры не срабатывают, слоты освобождаются,
   последующие и параллельные запросы проходят без падения процесса.
6. Тайм-аут upstream `504`, лимит одновременных запросов `503` +
   `Retry-After`, отсутствие секретов/cookie/query в логах.
7. Горячая замена сертификата без ошибок запросов (включая keep-alive),
   предупреждения о сроке, отказ просроченного/несогласованного сертификата
   с сохранением старого, автополлинг обновления.
8. Внутренний HTTPS upstream: доверенная цепочка/имя и mTLS проходят;
   неверный CA, имя сервера или отсутствие клиентского сертификата дают `502`.
9. Weighted backends: валидация весов/дублей/суммы, выбор по bucket сессии,
   закрепление, оба backend получают трафик, `ingress.request` содержит
   upstream/route/status/durationMs без query/cookie; `reloadConfig` добавляет
   и удаляет upstream/routes, отклоняет смену listeners/limits/`internalPolicy`
   и сохраняет прежние маршруты и сетевую политику при ошибке.
10. Graceful close дожидается активного потокового запроса и закрывает порт.
11. Совместимость с интерфейсом PROD-04: прямой `direct-loopback` стенд
    распознаётся с перечнем необходимых изменений; адаптированные origin
    проходят, генерируются loopback- и stand-network-конфиги, edge-секрет
    совпадает с `GURACH_EDGE_PROXY_SECRET`, BFF-секрет остаётся отдельным,
    CLI `--check`/`--generate-local-pki` и overlay соответствуют контракту.
12. CLI `serve.mjs`: старт, безопасный JSON без секретов, `SIGHUP`-перезагрузка
    сертификатов и маршрутов с отказом при изменении сетевой политики,
    `SIGTERM` graceful shutdown.

Дополнительно вручную проверен `docker compose config` с реальными
`deploy/stand/compose.yml`, `compose.build.yml` из `58eec523` и нашим
`deploy/stand/compose.override.yml` — конфигурация валидна (см. раздел
совместимости). Контейнеры и Docker-стенд не запускались.

### Проверка на реальном Docker-стенде (26.12.2026)

Дополнительно к 12/12 проверкам `scripts/verify-ingress.mjs` выполнены
`prod04d` (прямой режим) и `prod04t` (TLS opt-in) на Docker 28.5.1/Compose
2.40.3 с инструментами из `/tmp/gurach-gur-01-checks.HZyREB/env.sh`:
сборка уникальных образов, `up`, `verify` (105/105 и 138/138), повторный
`stop`/`up` TLS с сохранением ключей, HTTPS-вход и API через ingress,
закрытие прямых публикаций API/web в TLS-режиме, отсутствие ingress в прямом
режиме, удаление только своих ресурсов и отказ `destroy` при чужих ресурсах.
Серверные тесты — 162/162, изолированная Mongo-интеграция — 16 файлов / 84 теста, клиентские — 218/218.

## Внешние блокеры и ограничения

- Реальные DNS-имена, публичные сертификаты/ACME, проверка доменов для HSTS и
  автоматическое продление у реального CA не выполнялись и не имитируются.
- Закрытие прямых портов Next/Nest/MongoDB, management/metrics и egress на
  реальном хосте требует firewall/security group/container network policy;
  локальный стенд проверяет только конфигурацию и loopback-привязки, но не
  системные правила хоста.
- В локальном TLS-режиме используются синтетический CA и `.test`-имена;
  реальные DNS/ACME, системный firewall и внешняя сетевая политика площадки
  не проверяются и остаются внешними блокерами. Прямой loopback-режим
  сохранён и не требует прокси.
- Прокси реализует HTTP/1.1; HTTP/2/3, WebSocket и распределённые лимиты
  (PROD-10), наблюдаемость (PROD-18) и реальная нагрузочная приёмка
  (PROD-19/22) остаются отдельными задачами.
