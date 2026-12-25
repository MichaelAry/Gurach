# React и Next.js

App Router структурирован на auth и main. Main layout сохраняет один PlayerProvider при навигации и выбирает request-time через connection. Кешируемые публичные функции use cache с тегами, приватная сессия читается отдельно. Прямой вход в карточку, PPR shell и переходы проверять вместе с темой/локалью, JS и отказом API. По исходникам заметна необходимость отдельного анализа реактивных обновлений прогресса и событий вокруг плеера, global providers увеличивают поверхность детализации. Доказательства изменения размеров чанков и прогонов React Profiler отсутствуют.

Production build текущего снимка с API_URL на отключённом loopback прошёл, показал dynamic/partial/static маршруты. Ранее для origin/main ломался серверный вызов данных главной при сборке, это другой снимок. В архитектуре обновление Next оценивать по установленной ветке, self-hosted cache и конфигурации CSP, с учётом PPR. [Next self-hosting](https://nextjs.org/docs/app/guides/self-hosting) · [React Profiler](https://react.dev/reference/react/Profiler).

## Доказательства и продолжение

[client/next.config.ts:3](../../client/next.config.ts#L3) · [client/app/(main)/layout.tsx:15](../../client/app/%28main%29/layout.tsx#L15) · [client/app/(main)/page.tsx:1](../../client/app/%28main%29/page.tsx#L1) · [client/features/tracks/api/getTrack.ts:1](../../client/features/tracks/api/getTrack.ts#L1) · [client/lib/server/session.ts:14](../../client/lib/server/session.ts#L14) · [client/features/player/PlayerProvider.tsx:432](../../client/features/player/PlayerProvider.tsx#L432) · [docs/execution/acceptance-report.md:37](../../docs/execution/acceptance-report.md#L37)

Матрица требований [09](35-requirements-matrix.md#section-09), [10](35-requirements-matrix.md#section-10). Карточки [AUDIT-001](33-risk-register.md#audit-001), [AUDIT-016](33-risk-register.md#audit-016), [AUDIT-021](33-risk-register.md#audit-021), [AUDIT-023](33-risk-register.md#audit-023).
