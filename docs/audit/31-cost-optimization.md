# Экономика эксплуатации

При MP3 192 кбит/с один час непрерывного воспроизведения даёт 86,4 МБ полезного payload. Для 100 000 listener-hours — 8,64 ТБ без TLS/HTTP overhead, повторов и прогрева. Суммарная стоимость = инфраструктура + исходящий трафик + storage и копии + транскодирование + БД/политика лицензий + наблюдаемость / поддержка. Unit cost делится на подтверждённые listener-hours и отдельно на активных пользователей. Если CDN применяется, учитывать edge egress, origin egress, запросы, hit ratio и правовые условия. Для 1 млн треков по 4 мин производная MP3 составляет порядка 5,76 ТБ decimal до реплик и копий. Оригиналы, обложки и временный диск добавляются отдельно.

На раннем масштабе сохранить существующую технику и проверить egress, долю неполезных range prefetch, CPU на обработку, процент повторных файлов, цену резервирования, объём логов и регулярную долю отказов. Проверить возможность self-hosting на совместимой инфраструктуре и переносимость томов/объектов. Cloud quote и бюджет по проекту не измерены.

## Доказательства и продолжение

[server/src/file/media-validator.service.ts:52](../../server/src/file/media-validator.service.ts#L52) · [server/src/track/track.service.ts:317](../../server/src/track/track.service.ts#L317) · [client/public/audio-cache-worker.js:62](../../client/public/audio-cache-worker.js#L62) · [deploy/compose.yml:87](../../deploy/compose.yml#L87)

Матрица требований [34](35-requirements-matrix.md#section-34). Карточки [AUDIT-011](33-risk-register.md#audit-011), [AUDIT-013](33-risk-register.md#audit-013), [AUDIT-014](33-risk-register.md#audit-014), [AUDIT-015](33-risk-register.md#audit-015), [AUDIT-022](33-risk-register.md#audit-022), [AUDIT-027](33-risk-register.md#audit-027), [AUDIT-028](33-risk-register.md#audit-028).
