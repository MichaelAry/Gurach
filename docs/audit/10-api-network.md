# API и сетевое взаимодействие

Контракт разделяет cursor list и detail, принимает строгие query и валидацию тела, возвращает структурированные ошибки API. Финальный серверный OpenAPI и клиентский генератор согласованы. На границе BFF фильтрует заголовки, подставляет request ID, ограничивает тело ответа 1 МиБ, умеет abort и timeout, возвращает Retry-After. Обработка media и несколько публичных ответов имеют собственные HTTP правила.

GET очереди с побочной записью требует явной семантики в контракте или переноса bootstrap к отдельному действию. Для PUT очереди и регистрации прослушивания уже есть API-специфичная идемпотентность, общий ключ POST загрузки следует оценивать по потерянному 202. Публичный API не имеет договорённой политики версионирования. Compression, connection reuse, HTTP/2/3 и proxy timeouts проверять у конечного маршрута, нагрузки и основных размеров. [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html).

## Доказательства и продолжение

[server/openapi.json:1](../../server/openapi.json#L1) · [client/lib/server/backend.ts:59](../../client/lib/server/backend.ts#L59) · [server/src/queue/queue.service.ts:25](../../server/src/queue/queue.service.ts#L25) · [server/src/account/account.service.ts:170](../../server/src/account/account.service.ts#L170) · [client/app/api/tracks/route.ts:9](../../client/app/api/tracks/route.ts#L9) · [server/src/common/api-error.filter.ts:1](../../server/src/common/api-error.filter.ts#L1)

Матрица требований [13](35-requirements-matrix.md#section-13). Карточки [AUDIT-001](33-risk-register.md#audit-001), [AUDIT-008](33-risk-register.md#audit-008), [AUDIT-009](33-risk-register.md#audit-009), [AUDIT-011](33-risk-register.md#audit-011), [AUDIT-026](33-risk-register.md#audit-026).
