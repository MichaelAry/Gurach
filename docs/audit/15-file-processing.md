# Приём, обработка и публикация файлов

| Этап | Ход данных и условие остановки |
|---|---|
| 1. Browser → Next | FormData с аудио, обложкой и метаданными, session/CSRF. BFF потоково считает байты и ограничивает 61 МиБ. |
| 2. Next → Nest | Guard и admission резервируют место/слот, Multer пишет файлы во временный закрытый каталог. Отказ/aborted освобождают staging по пути завершения и уборки. |
| 3. Синхронный путь | TrackService проверяет индексы и дубли, magic bytes и параметры, вычисляет hashes/Chromaprint, делает MP3, проверяет производную, публикует файлы и запись. Возвращает HTTP 201. |
| 4. Фоновый путь | Fsync двух файлов и каталога, устойчивая запись операции и 202. Poll статуса по owner. Maintenance захватывает аренду, использует тот же create и постепенно убирает следы работы. |
| 5. Commit | Файловые операции и Mongo не составляют общую транзакцию. Активация, квота и cache event согласованы журналом и транзакцией Mongo. При частичном отказе нужна reconcile. |
| 6. Публикация | MediaAccessMiddleware делает lifecycle/moderation gate. Удаление и просроченные операции обрабатываются MaintenanceService. |
| 7. Контроль | Тесты подтверждают отдельные ошибки диска и транзакции. Полная репетиция lease expiry с двумя воркерами, дисковой квотой и повтором POST остаётся выпускным условием. |

Нужны аудит входов инструментов, ограничения места для промежуточных файлов, подтверждённая политика original/EXIF, повторный приём после обрыва и мониторинг неполных операций. Источник внешней обложки и пользовательский файл проходят разные сетевые границы. [OWASP File Upload](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html) · [FFmpeg protocols](https://ffmpeg.org/ffmpeg-protocols.html).

## Доказательства и продолжение

[client/app/api/tracks/route.ts:9](../../client/app/api/tracks/route.ts#L9) · [server/src/track/upload-staging.interceptor.ts:1](../../server/src/track/upload-staging.interceptor.ts#L1) · [server/src/file/upload-admission.service.ts:14](../../server/src/file/upload-admission.service.ts#L14) · [server/src/track/track.service.ts:66](../../server/src/track/track.service.ts#L66) · [server/src/track/track.service.ts:226](../../server/src/track/track.service.ts#L226) · [server/src/maintenance/maintenance.service.ts:148](../../server/src/maintenance/maintenance.service.ts#L148) · [server/src/metadata/artwork.provider.ts:1](../../server/src/metadata/artwork.provider.ts#L1)

Матрица требований [18](35-requirements-matrix.md#section-18). Карточки [AUDIT-009](33-risk-register.md#audit-009), [AUDIT-010](33-risk-register.md#audit-010), [AUDIT-012](33-risk-register.md#audit-012), [AUDIT-013](33-risk-register.md#audit-013), [AUDIT-028](33-risk-register.md#audit-028).
