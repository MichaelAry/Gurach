# Поиск и качество музыкального каталога

Поиск по каталогу строится из экранированных подстрок name, artist и text, включает AND/OR полей и scope курсора. Выдача ограничена, но редкие совпадения могут приближаться к просмотренному активному набору. Поиск метаданных использует MusicBrainz, Cover Art Archive и опциональный Last.fm, ранжирует версии/релизы и применяет внешние IDs. Track identity по имени/исполнителю и акустический fingerprint предотвращают разные классы дублей, канонические сущности альбомов/артистов в наблюдаемой модели отдельно не введены.

До изменения поиска оформить набор эталонов EN/RU с проверками Unicode, регистр, версии трека, старые записи, отсутствие точного результата, ранжирование, приватность и смена запроса с отменой. Fuzzy, раскладку, translit и autocomplete оценить по спросу и допустимому ranking. Хранить совместимые курсоры и измерять hit/examined для каждого фильтра.

## Доказательства и продолжение

[server/src/track/track.service.ts:335](../../server/src/track/track.service.ts#L335) · [server/src/track/track.service.ts:615](../../server/src/track/track.service.ts#L615) · [server/src/track/track-identity.ts:1](../../server/src/track/track-identity.ts#L1) · [server/src/metadata/metadata.service.ts:1](../../server/src/metadata/metadata.service.ts#L1) · [server/src/metadata/ranking.ts:98](../../server/src/metadata/ranking.ts#L98) · [client/tests/e2e/catalogue-search.spec.ts:1](../../client/tests/e2e/catalogue-search.spec.ts#L1)

Матрица требований [22](35-requirements-matrix.md#section-22). Карточки [AUDIT-009](33-risk-register.md#audit-009), [AUDIT-017](33-risk-register.md#audit-017), [AUDIT-018](33-risk-register.md#audit-018), [AUDIT-028](33-risk-register.md#audit-028).
