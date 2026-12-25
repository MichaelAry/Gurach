# Технический долг

Долг привязан к уже существующим карточкам. План релиза не считает его повторно.

| Точка | Долг | Приоритет | Оценка | Обновление |
|---|---|---|---|---|
| [AUDIT-001](33-risk-register.md#audit-001) | Разошедшиеся ветки и ожидания эволюционировавших контрактов. | P0 | M | [ROAD-001](37-implementation-roadmap.md#road-001) |
| [AUDIT-005](33-risk-register.md#audit-005) | Миграции и startup DDL частично описывают один цикл изменения. | P0 | L | [ROAD-005](37-implementation-roadmap.md#road-005) |
| [AUDIT-008](33-risk-register.md#audit-008) | Правила доступа и форма ответа распределены между модулями. | P1 | M | [ROAD-008](37-implementation-roadmap.md#road-008) |
| [AUDIT-012](33-risk-register.md#audit-012) | Состояние ФС и Mongo координируется журналом и lease. | P1 | L | [ROAD-012](37-implementation-roadmap.md#road-012) |
| [AUDIT-013](33-risk-register.md#audit-013) | Долговременное хранение оригинала требуется отдельному контракту. | P1 | L | [ROAD-013](37-implementation-roadmap.md#road-013) |
| [AUDIT-016](33-risk-register.md#audit-016) | Смешанный жизненный цикл локального и общего кеша. | P1 | M | [ROAD-016](37-implementation-roadmap.md#road-016) |
| [AUDIT-017](33-risk-register.md#audit-017) | Локальный regex, агрегаты и lookup без полевого профиля. | P2 | L | [ROAD-017](37-implementation-roadmap.md#road-017) |
| [AUDIT-018](33-risk-register.md#audit-018) | Ограниченные массивы и неограниченные списки аккаунта. | P2 | M | [ROAD-018](37-implementation-roadmap.md#road-018) |
| [AUDIT-019](33-risk-register.md#audit-019) | Жизненный цикл персональных данных без продуктового регламента. | P1 | L | [ROAD-019](37-implementation-roadmap.md#road-019) |
| [AUDIT-021](33-risk-register.md#audit-021) | Транспорт, эффекты и статус UI в одном Provider. | P2 | M | [ROAD-021](37-implementation-roadmap.md#road-021) |
| [AUDIT-022](33-risk-register.md#audit-022) | Бинарный анализ и прогрев до измеренного бюджета. | P2 | M | [ROAD-022](37-implementation-roadmap.md#road-022) |
| [AUDIT-023](33-risk-register.md#audit-023) | Провайдеры верхнего уровня и смешанный route-time pipeline. | P2 | M | [ROAD-023](37-implementation-roadmap.md#road-023) |
| [AUDIT-026](33-risk-register.md#audit-026) | Большой TrackService, проверки DTO и ручной runtime parse. | P2 | M | [ROAD-026](37-implementation-roadmap.md#road-026) |
| [AUDIT-028](33-risk-register.md#audit-028) | Повторный анализ размеров и fingerprint, legacy fallback. | P3 | M | [ROAD-028](37-implementation-roadmap.md#road-028) |
