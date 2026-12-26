# Удержание памяти и профиль аллокаций

| Слой | Известные выделения и ограничения | Как доказать стабильность |
|---|---|---|
| Браузер | Waveform до 12 МиБ encoded с накоплением chunks и копией плюс PCM, кеш 6 результатов. Canvas палитры, декодированные картинки, подписки и очередь, object URL на формах. | Browser heap/renderer working set, retained/detached DOM, освобождение URL и подписок после 1000 переключений, записи после GC в контролируемой лаборатории. |
| Worker | До 16 МиБ Cache Storage с 64 блоками и временными ArrayBuffer. Данные в storage отличаются от resident памяти. Jobs Map активных работ. | Cache keys, quotas, конкурентные вкладки, профиль при offline, abort и обновлении worker. |
| Сервер | Ответы JSON на BFF буферизуются до 1 МиБ. Sharp буферизует декодированные покрытия, дочерние процессы имеют prlimit. | Heap/external/RSS, cgroup память и fd по каждому процессу, отдельно пиковые jobs, scrypt, Mongo и незаконченные payload. |

Снять наблюдения в 1/8/24/72 ч, сравнить устойчивый рост и временные пики. Наличие ограничений не является доказательством отсутствия утечек.

## Доказательства и продолжение

[client/features/player/waveform.ts:1](../../client/features/player/waveform.ts#L1) · [client/public/audio-cache-worker.js:5](../../client/public/audio-cache-worker.js#L5) · [client/features/tracks/components/UploadTrackForm.tsx:1](../../client/features/tracks/components/UploadTrackForm.tsx#L1) · [client/lib/server/backend.ts:138](../../client/lib/server/backend.ts#L138) · [server/src/file/media-validator.service.ts:91](../../server/src/file/media-validator.service.ts#L91)

Матрица требований [20](35-requirements-matrix.md#section-20). Карточки [AUDIT-010](33-risk-register.md#audit-010), [AUDIT-011](33-risk-register.md#audit-011), [AUDIT-021](33-risk-register.md#audit-021), [AUDIT-022](33-risk-register.md#audit-022).
