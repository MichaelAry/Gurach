# Аудиостриминг и доставка

URL карточки ведёт к media origin. Middleware проверяет активную ссылку и отсутствие снятия модератором, затем статический adapter обслуживает сами файлы. HEAD/Range и скачивание проходят ту же проверку видимости. Thumbnails на пути size строятся Sharp. Источник медиа является причиной дополнительных запросов к Mongo на каждый сетевой fetch. Интеграционный тест реально проверяет 206 и первые четыре байта, браузерный тест Range использует fixture. Проверка 416 через реальный media origin и итоговые заголовки ingress остаются открытыми.

| Проверка | Условия успеха |
|---|---|
| HTTP и MIME | GET 200, HEAD без тела, валидные, открытые и out-of-bounds диапазоны, 206/416 и корректный Content-Range, download имя и MIME, CORS exposed headers, ограничения Cache-Control. |
| Производительность | Профиль seek и rebuffer на заданной сети, отмена и завершение клиента возвращают descriptors, потоки не вытесняют фоновые задания, нет лишнего сжатия. |
| Жизненный цикл | Модерация и удаление блокируют будущие онлайн обращения, browser offline следует согласованным срокам. Прокси, shared FS/CDN и разрешения проверять вместе. |

Прогрессивная отдача согласуется с текущим MP3 и стоит меньше альтернативных форматов. Поддержка HLS/DASH/ABR решается по реальным потерям при сети и пользовательским требованиям. [RFC 9110 Range](https://www.rfc-editor.org/rfc/rfc9110.html#name-range-requests) · [MDN Range Requests](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Range_requests).

## Доказательства и продолжение

[server/src/file/media-access.middleware.ts:12](../../server/src/file/media-access.middleware.ts#L12) · [server/src/app.module.ts:37](../../server/src/app.module.ts#L37) · [server/test/tracks.upload.integration.e2e-spec.ts:150](../../server/test/tracks.upload.integration.e2e-spec.ts#L150) · [client/public/audio-cache-worker.js:28](../../client/public/audio-cache-worker.js#L28) · [client/tests/e2e/audio-cache.spec.ts:1](../../client/tests/e2e/audio-cache.spec.ts#L1)

Матрица требований [17](35-requirements-matrix.md#section-17). Карточки [AUDIT-003](33-risk-register.md#audit-003), [AUDIT-014](33-risk-register.md#audit-014), [AUDIT-016](33-risk-register.md#audit-016), [AUDIT-027](33-risk-register.md#audit-027).
