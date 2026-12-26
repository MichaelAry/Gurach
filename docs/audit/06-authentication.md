# Аутентификация, авторизация и сессии

Публичные GET маршруты и media существуют рядом с приватным контуром. Nest проверяет непрозрачную сессию, активность пользователя и роль. BFF session cookie ставится с HttpOnly, SameSite=Lax, для production Secure и __Host, а Nest получает Bearer. Выход отзывает текущую сессию. Сброс пароля отзывает все существующие сессии в транзакции, отдельного пользовательского действия для управления устройствами в контракте нет. Регистрация опциональна, подтверждение канала и восстановление привязаны к настроенной доставке. Токены восстановления проверяются на срок и одноразовость. Жизненный цикл операторов, управление устройствами, logout-all и MFA требуют работ. Стандарт [OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).

| Поверхность | Проверяемый инвариант |
|---|---|
| Очередь, избранное, история, заметки | Actor-derived ID, личный cache scope, отсутствует просмотр чужих записей, отзыв актуален при новом запросе. |
| Плейлист | Owner и ревизия для записи, private либо доступ через действующую ссылку, атомарный отзыв. |
| Трек и медиа | Трек активен для публичного чтения. Редактирование/удаление зависит от владельца и роли. Плейлист не меняет публичность аудио. |
| Модерация и восстановление | Выделенные действия, подтверждение прав и канала, журнал результата, одинаковый ответ для recovery request. |
| Смена аккаунта | Сохранение guest/owner отдельно, очищенные подписки и персональные данные, текущая сессия недействительна после отзыва. |

HTTPS-тест штатно остановился на русской метке до проверки cookie. Unit-проверки флагов и Mongo-проверки сессий дают доказательства отдельных границ. Условные JWT/OAuth требования неприменимы к этому контракту.

## Доказательства и продолжение

[server/src/auth/session.service.ts:60](../../server/src/auth/session.service.ts#L60) · [server/src/auth/session.service.ts:131](../../server/src/auth/session.service.ts#L131) · [server/src/auth/permission.service.ts:1](../../server/src/auth/permission.service.ts#L1) · [client/lib/server/session.ts:5](../../client/lib/server/session.ts#L5) · [server/src/playlists/playlists.service.ts:16](../../server/src/playlists/playlists.service.ts#L16) · [client/tests/e2e/production-cookie.spec.ts:1](../../client/tests/e2e/production-cookie.spec.ts#L1)

Матрица требований [07](35-requirements-matrix.md#section-07). Карточки [AUDIT-007](33-risk-register.md#audit-007), [AUDIT-008](33-risk-register.md#audit-008), [AUDIT-009](33-risk-register.md#audit-009), [AUDIT-016](33-risk-register.md#audit-016), [AUDIT-025](33-risk-register.md#audit-025).
