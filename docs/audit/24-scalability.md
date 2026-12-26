# Сценарии ёмкости и масштабирования

Модель предполагает 192 кбит/с на одного слушателя с активным потоком, десятичные Mbps, без overhead, seek и preload. Это расчёт payload. Параллельные работы профилируются через взвешенную смесь чтения, поиска, очереди, upload и callbacks.

| Одновременно слушают | Payload, Мбит/с | Главная точка проверки |
|---:|---:|---|
| 10 | 1,92 | Один узел функционально, очередь, warm и отдача медиа. |
| 100 | 19,2 | Egress и FD, latency по API, конкуренция с декодерами. |
| 1 000 | 192 | Утилизация сети и диска, Mongo операции на media request, общий счётчик и кеш. |
| 10 000 | 1 920 | Зональная ёмкость, ingress/edge, ограничение fan-out и устойчивость delivery. |
| 100 000 | 19 200 | География, CDN/origin, план расходов и отказов, фактический запас. |

| Ось | Сценарии и граница |
|---|---|
| Каталог | 1 000 — базовая функциональная выборка, 100 000 — selectivity, 1 000 000 — page/search/aggregation и стоимость индексов. |
| Плейлист | 100 — контракт. 1 000 / 10 000 / 100 000 — вне нынешнего write DTO. До смены модели проверить предсказуемый отказ. Для расширения нужна модель независимых элементов и курсоры. |
| История | Миллионы событий — проверка одного активного аккаунта и общего недельного окна, требования retention, lookup и write amplification. |
| Длительность | 1 ч — baseline, 8 ч — память, 24 ч — смена сессии и сети, 72 ч — ошибки, дисковые журналы и отложенные cleanup. |

Горизонтальный запуск требует общих медиа и согласованной инвалидации, сохранения сессий в Mongo и проверки общего пула. Начать с поддерживаемой ФС и process limits. Отдельная доставка/хранилище, HA кластера, независимые воркеры и шардирование оцениваются по фактической границе узкого места.

## Доказательства и продолжение

[deploy/compose.yml:87](../../deploy/compose.yml#L87) · [server/src/file/media-validator.service.ts:52](../../server/src/file/media-validator.service.ts#L52) · [server/src/playlists/playlists.contract.ts:6](../../server/src/playlists/playlists.contract.ts#L6) · [server/src/home/home.service.ts:89](../../server/src/home/home.service.ts#L89) · [client/public/audio-cache-worker.js:62](../../client/public/audio-cache-worker.js#L62)

Матрица требований [27](35-requirements-matrix.md#section-27). Карточки [AUDIT-009](33-risk-register.md#audit-009), [AUDIT-011](33-risk-register.md#audit-011), [AUDIT-014](33-risk-register.md#audit-014), [AUDIT-015](33-risk-register.md#audit-015), [AUDIT-017](33-risk-register.md#audit-017), [AUDIT-018](33-risk-register.md#audit-018), [AUDIT-027](33-risk-register.md#audit-027).
