# Энергопотребление

Нативный HTMLAudioElement служит контрольной базой. Полноэкранный waveform может выполнять отдельное декодирование и дополнительные загрузки. CSS эффектов и фоновых анимаций различается по маршруту, есть reduced-motion. Прогресс и сохранение позиции, обновление Media Session и cache warm способны будить CPU в фоне. Page Visibility используется для сохранения и обновления очереди, полный бюджет пробуждений требует измерения.

Сравнить общий CPU, GPU, wakeups, тепловой режим, трафик и расход энергии на одном исходнике, при экране on/off, 60/90/120/144 Гц и на двух классах устройств. Сравнить чистое audio, каталог, полноэкранный плеер, фон, network saver и reduced motion. Сохранить число обновлений, адаптировать прогрев и анимацию по итогам, установить допустимую дельту относительно нативной основы.

## Доказательства и продолжение

[client/features/player/PlayerProvider.tsx:384](../../client/features/player/PlayerProvider.tsx#L384) · [client/features/player/waveform.ts:1](../../client/features/player/waveform.ts#L1) · [client/features/player/fullscreen-player.css:1](../../client/features/player/fullscreen-player.css#L1) · [client/app/globals.css:46](../../client/app/globals.css#L46) · [client/features/queue/adapters.ts:27](../../client/features/queue/adapters.ts#L27) · [client/public/audio-cache-worker.js:62](../../client/public/audio-cache-worker.js#L62)

Матрица требований [21](35-requirements-matrix.md#section-21). Карточки [AUDIT-011](33-risk-register.md#audit-011), [AUDIT-021](33-risk-register.md#audit-021), [AUDIT-022](33-risk-register.md#audit-022).
