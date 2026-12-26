# Приватность и права на контент

| Данные | Появление и доступ | Выпускное решение |
|---|---|---|
| Аккаунт, сессия, восстановление | Имя/отображение, хеш пароля, сессионные записи, optional email с подтверждением. | Раздельные роли и сроки. Регламент доступа, удаления, экспорта и восстановления. |
| История, предпочтения, избранное, личное дело | События слушателя и частные записи Mongo, localStorage scope и route auth. | Изоляция, сроки, пользовательский выбор персонализации, очистка из кешей и резервных копий согласно политике. |
| Социальные связи и комментарии | Отношения, блокировки, публичное отображение части атрибутов. | Политика приватности и данных после удаления аккаунта, регламент жалоб и доступа. |
| Аудио, обложки, тексты | Пользовательские загрузки и внешние метаданные, активные треки публичны. Есть workflow жалоб и модерации. | Владелец удостоверяет права, географию и сроки на каждый источник, выбор plain download, обработку жалоб и отзыв. |

Применимое право зависит от оператора, стран, аудитории и лицензий, которые нужно определить до открытия каталога. GDPR, например, проверяется при его применимости с учётом территории и роли оператора. Платёжной части в наблюдаемом приложении нет. [EUR-Lex GDPR](https://eur-lex.europa.eu/eli/reg/2016/679/oj) · [WIPO Copyright](https://www.wipo.int/en/web/copyright).

## Доказательства и продолжение

[server/src/auth/schemas/user.schema.ts:1](../../server/src/auth/schemas/user.schema.ts#L1) · [server/src/account/account.controller.ts:1](../../server/src/account/account.controller.ts#L1) · [server/src/friends/friends.service.ts:1](../../server/src/friends/friends.service.ts#L1) · [server/src/playlists/playlists.service.ts:34](../../server/src/playlists/playlists.service.ts#L34) · [server/src/track/track.controller.ts:1](../../server/src/track/track.controller.ts#L1) · [client/features/music-findings/MusicFinding.tsx:1](../../client/features/music-findings/MusicFinding.tsx#L1)

Матрица требований [32](35-requirements-matrix.md#section-32). Карточки [AUDIT-006](33-risk-register.md#audit-006), [AUDIT-007](33-risk-register.md#audit-007), [AUDIT-008](33-risk-register.md#audit-008), [AUDIT-016](33-risk-register.md#audit-016), [AUDIT-019](33-risk-register.md#audit-019), [AUDIT-025](33-risk-register.md#audit-025).
