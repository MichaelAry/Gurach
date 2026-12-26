# Качество воспроизведения и DSP

Обе ветки загрузки проходят через createCompatibleAudio. Публиковать новый результат в MP3 192 кбит/с, 44,1 кГц, stereo — заданная инженерная политика совместимости. В конвейере применяется resample и channel mapping, уже сжатый материал подвергается дополнительному lossy-кодированию. Исходник в staging и после завершения удаляется. По коду можно подтвердить форматы, ограничения и контроль длительности, нельзя подтвердить уровень искажений, peak, LUFS, stereo image и дрейф времени. В браузере отображение качества следует строить на фактическом публикуемом файле.

DSP для воспроизведения и waveform имеют разные пути. OfflineAudioContext для waveform создаёт пики, а воспроизведение использует HTMLAudioElement. Расширения EQ, loudness и Hi-Res требуют продуктового решения, тестов резерва громкости и измерительного протокола. Подготовить эталоны mono/stereo, silent, short, длительные, MP3/FLAC/WAV и смену устройства, измерять PCM фактического результата через стандартные инструменты. [EBU R128](https://tech.ebu.ch/publications/r128) · [ITU-R BS.1770-5](https://www.itu.int/rec/R-REC-BS.1770).

## Доказательства и продолжение

[server/src/file/media-validator.service.ts:44](../../server/src/file/media-validator.service.ts#L44) · [server/src/track/track.service.ts:156](../../server/src/track/track.service.ts#L156) · [server/src/track/track.service.ts:230](../../server/src/track/track.service.ts#L230) · [server/src/maintenance/maintenance.service.ts:276](../../server/src/maintenance/maintenance.service.ts#L276) · [client/features/player/waveform.ts:1](../../client/features/player/waveform.ts#L1)

Матрица требований [16](35-requirements-matrix.md#section-16). Карточки [AUDIT-013](33-risk-register.md#audit-013), [AUDIT-022](33-risk-register.md#audit-022), [AUDIT-029](33-risk-register.md#audit-029).
