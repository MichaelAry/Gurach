# Транспорт и очередь плеера

| Переход | Текущее поведение и предмет проверки |
|---|---|
| Источник меняется | Provider хранит ref элемента, source, сессионную метку и намерение. Есть обработка ошибок play(), переключение current и восстановление. Покрыть старый canplay, ended, сбой декодирования и быстрый bind нового источника. |
| Следующий/предыдущий | Переходы по entryId, shuffle order, repeat и поиск playable. Проверить одинаковый trackId в разных entryId, wrap и отсутствие повторов до исчерпания shuffle. |
| Удаление активного | Canonical очередь может измениться при закрытии вкладки, удалении трека, другом устройстве или ошибке API. Транспорт должен предсказуемо продолжать, остановить или выбрать следующий по согласованной модели. |
| Системное управление | Media Session и клавиатура есть. Подтвердить iOS/Android, lockscreen, BT route change, interruption и background. |
| Resume | Локальные позиция и настройки, гостевая очередь и аккаунт отделены. Нужны повреждённое хранилище, потеря сети и смена аккаунта во время активного playback. |

Движок следует сохранить независимым от страниц, усилить его явным контрактом переходов и подписками на frequently changing progress. Для большого плейлиста нужно отдельное решение о верхнем пределе и навигации. [MDN HTMLMediaElement](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement) · [MDN Media Session](https://developer.mozilla.org/en-US/docs/Web/API/Media_Session_API).

## Доказательства и продолжение

[client/app/(main)/layout.tsx:20](../../client/app/%28main%29/layout.tsx#L20) · [client/features/player/PlayerProvider.tsx:115](../../client/features/player/PlayerProvider.tsx#L115) · [client/features/player/PlayerProvider.tsx:172](../../client/features/player/PlayerProvider.tsx#L172) · [client/features/player/PlayerProvider.tsx:319](../../client/features/player/PlayerProvider.tsx#L319) · [client/features/player/PlayerProvider.tsx:345](../../client/features/player/PlayerProvider.tsx#L345) · [client/features/player/PlayerProvider.tsx:432](../../client/features/player/PlayerProvider.tsx#L432) · [server/src/queue/queue.service.ts:25](../../server/src/queue/queue.service.ts#L25)

Матрица требований [15](35-requirements-matrix.md#section-15). Карточки [AUDIT-001](33-risk-register.md#audit-001), [AUDIT-016](33-risk-register.md#audit-016), [AUDIT-020](33-risk-register.md#audit-020), [AUDIT-021](33-risk-register.md#audit-021), [AUDIT-022](33-risk-register.md#audit-022), [AUDIT-029](33-risk-register.md#audit-029).
