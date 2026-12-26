# PWA, offline и браузерные хранилища

В репозитории есть ограниченный worker для аудио и частичное восстановление фрагмента, отдельный app manifest и офлайн-оболочка не найдены. Гостевой адаптер с версией 1 и quarantine зависит от navigator.locks и BroadcastChannel и обрабатывает часть ошибок localStorage. Позиция и настройки привязаны к identity. Личные заметки и визуальные функции требуют такой же инвентаризации охвата хранилищ.

Проверить first load без сети, выход A → B, storage eviction, разную поддержку Safari/iOS, конкурентные вкладки и обновление worker при активном аудио. Полный offline, Background Sync и persistent storage рассматривать при утверждённой области продукта. [MDN Storage quotas](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria).

## Доказательства и продолжение

[client/public/audio-cache-worker.js:5](../../client/public/audio-cache-worker.js#L5) · [client/features/queue/guestAdapter.ts:57](../../client/features/queue/guestAdapter.ts#L57) · [client/features/player/PlayerProvider.tsx:87](../../client/features/player/PlayerProvider.tsx#L87) · [client/features/music-findings/MusicFinding.tsx:1](../../client/features/music-findings/MusicFinding.tsx#L1) · [client/features/interface-parasite/parasite.ts:1](../../client/features/interface-parasite/parasite.ts#L1)

Матрица требований [23](35-requirements-matrix.md#section-23). Карточки [AUDIT-016](33-risk-register.md#audit-016), [AUDIT-022](33-risk-register.md#audit-022), [AUDIT-029](33-risk-register.md#audit-029).
