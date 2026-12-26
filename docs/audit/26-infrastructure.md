# Инфраструктура и окружения

Compose для self-hosting использует loopback, отдельный setup, два приложения и один Mongo rs0. Есть multi-stage, пользователь node, .dockerignore, переменные и health checks. Прокси, публичные сертификаты и политики сети, CPU/RAM/PID limits, read-only с разрешённым staging и ротацией логов должны быть описаны в ревизируемом production deployment. Идентичность образа через закреплённый digest и версии OS/pkgs проверить для целевой сети и восстановления.

Для публичного запуска зафиксировать dev/test/staging/prod, владельца каждого образа, доверенные заголовки ingress, DNS, приватную сеть Mongo, egress провайдеров, права storage и секретов. Один инсталлятор и HA production имеют разные эксплуатационные цели. Использовать текущие артефакты и подтвердить rolling/stop-drain и совместимость миграций по требуемому SLO. [Docker resource constraints](https://docs.docker.com/engine/containers/resource_constraints/) · [Next self-hosting](https://nextjs.org/docs/app/guides/self-hosting).

## Доказательства и продолжение

[deploy/compose.yml:2](../../deploy/compose.yml#L2) · [deploy/Dockerfile.api:1](../../deploy/Dockerfile.api#L1) · [deploy/Dockerfile.client:1](../../deploy/Dockerfile.client#L1) · [deploy/setup.mjs:1](../../deploy/setup.mjs#L1) · [docker/mongo/01-create-app-user.js:1](../../docker/mongo/01-create-app-user.js#L1) · [docker-compose.dev.yml:1](../../docker-compose.dev.yml#L1)

Матрица требований [29](35-requirements-matrix.md#section-29). Карточки [AUDIT-003](33-risk-register.md#audit-003), [AUDIT-004](33-risk-register.md#audit-004), [AUDIT-005](33-risk-register.md#audit-005), [AUDIT-015](33-risk-register.md#audit-015), [AUDIT-025](33-risk-register.md#audit-025), [AUDIT-027](33-risk-register.md#audit-027).
