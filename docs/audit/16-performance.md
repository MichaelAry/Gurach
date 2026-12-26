# Производительность интерфейса и API

Начальная поверхность включает MUI/Emotion и провайдеры Viewer, Queue/Player, Favorites, Locale и Theme. Определить вклад импортов по отчёту маршрутов. Сборка проходит, сохранённый variable WOFF2, WebP thumbnails и lazy в строках снижают часть нагрузки. Динамические палитры и blur требуют GPU-профиля в полноэкранном режиме. Код-сплит и виртуализация оцениваются по числу узлов и INP.

Для главной, каталога, карточки, очереди, полноэкранного плеера и upload сохранить cold/warm waterfall, CPU и граф длительных задач, INP отдельных операций, CLS, RSC и bundle Brotli по реально запрошенным файлам. Лабораторный TBT отделить от INP реальных устройств. Оценивать слабое устройство, сеть и 4x slowdown, отдельно SSR HTML и запросы после hydration. [Web Vitals](https://web.dev/articles/vitals).

## Доказательства и продолжение

[client/app/layout.tsx:1](../../client/app/layout.tsx#L1) · [client/app/(main)/layout.tsx:15](../../client/app/%28main%29/layout.tsx#L15) · [client/features/tracks/components/TrackRow.tsx:46](../../client/features/tracks/components/TrackRow.tsx#L46) · [client/features/player/fullscreen-player.css:1](../../client/features/player/fullscreen-player.css#L1) · [server/src/file/cover-thumbnail.ts:1](../../server/src/file/cover-thumbnail.ts#L1)

Матрица требований [19](35-requirements-matrix.md#section-19). Карточки [AUDIT-011](33-risk-register.md#audit-011), [AUDIT-017](33-risk-register.md#audit-017), [AUDIT-021](33-risk-register.md#audit-021), [AUDIT-022](33-risk-register.md#audit-022), [AUDIT-023](33-risk-register.md#audit-023), [AUDIT-027](33-risk-register.md#audit-027).
