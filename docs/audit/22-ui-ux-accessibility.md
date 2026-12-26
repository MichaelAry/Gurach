# UI, адаптивность и доступность

В наличии адаптивная оболочка и safe area, дизайн-токены, светлая/тёмная темы, ARIA, focus-visible, keyboard transport, skip link, EN/RU и диалоги MUI. Визуальная иерархия и отдельные browser smoke имеют проверки. Contrast динамической палитры и тексты в обоих языках требуют проверки на реальных состояниях. Существующий HTTPS smoke ожидал русский UI на английском входе, обычный браузерный тест без JS также падал. Эти результаты важны для согласования исходной локали, SSR и hydration.

Проверка WCAG 2.2 AA: диктор + клавиатура и touch для меню каталога, progress и volume с корректными именами/ролями, reorder, полноэкранного плеера, upload и удаления. Проверить фокус при закрытии порталов и возобновлении страницы, 200% текст и 320 CSS px, ориентации, две темы, русский/английский и независимость функционала от hover. [W3C WCAG 2.2](https://www.w3.org/TR/WCAG22/).

## Доказательства и продолжение

[client/features/player/FullscreenPlayer.tsx:31](../../client/features/player/FullscreenPlayer.tsx#L31) · [client/features/queue/components/QueuePanel.tsx:68](../../client/features/queue/components/QueuePanel.tsx#L68) · [client/theme/tokens.ts:1](../../client/theme/tokens.ts#L1) · [client/app/globals.css:38](../../client/app/globals.css#L38) · [client/tests/e2e/localization.spec.ts:15](../../client/tests/e2e/localization.spec.ts#L15)

Матрица требований [25](35-requirements-matrix.md#section-25). Карточки [AUDIT-020](33-risk-register.md#audit-020), [AUDIT-023](33-risk-register.md#audit-023), [AUDIT-024](33-risk-register.md#audit-024).
