# Резервирование и восстановление

В поставке Mongo и media — отдельные тома. dev backup относится к Mongo. Полноценная стратегия включает Mongo, published и private media по утверждённой политике, журнал/стадии, конфиг и версии, восстановление ключей, совместимую схему и доказательство архивной целостности. Политики 3-2-1, offsite, immutable, шифрование, автоматические и incremental/PITR выбираются по RPO и модели рисков.

Репетиция: восстановить Mongo и файлы на отдельном стенде с согласованным manifest, сверить списки и контрольные суммы, роли, миграции, прерванные задачи и права, воспроизвести несколько эталонов и принять новую загрузку. Зафиксировать время последней восстановленной записи и возврата обслуживания, RPO ≤5 мин, RTO ≤30 мин как исходные цели. Указать стоимость наращивания частоты и ответственных. [MongoDB backup methods](https://www.mongodb.com/docs/manual/core/backups/).

## Доказательства и продолжение

[scripts/dev-db.mjs:1](../../scripts/dev-db.mjs#L1) · [deploy/compose.yml:87](../../deploy/compose.yml#L87) · [server/src/scripts/media-reconcile.ts:1](../../server/src/scripts/media-reconcile.ts#L1) · [server/src/scripts/migrations/registry.ts:1](../../server/src/scripts/migrations/registry.ts#L1)

Матрица требований [31](35-requirements-matrix.md#section-31). Карточки [AUDIT-004](33-risk-register.md#audit-004), [AUDIT-005](33-risk-register.md#audit-005), [AUDIT-013](33-risk-register.md#audit-013), [AUDIT-015](33-risk-register.md#audit-015), [AUDIT-025](33-risk-register.md#audit-025).
