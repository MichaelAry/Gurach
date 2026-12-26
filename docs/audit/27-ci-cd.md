# CI/CD, поставка и зависимости

CI использует lock-файлы, actions по SHA, базовое contents:read. Есть статические проверки и отдельные задачи Mongo и браузера. Workflow публикации выдаёт образ и архив установщика, digest images и checksums. Проверка branch protection, release environments и полномочий GitHub не входила в текущий прогон. Необходимы защитные проверки на PR и перед публикацией. Сопоставить тесты уровня snapshot и фактические отчёты CI с SHA выпуска.

| Локальная SCA | client | server |
|---|---:|---:|
| npm audit | 2 critical, 8 moderate | 3 critical, 5 high, 2 moderate, 2 low |
| npm audit --omit=dev | 1 moderate | 2 critical, 1 high, 1 moderate |

Записи сервера относятся к [MongoDB Driver](https://github.com/advisories/GHSA-qmhq-mh7j-xr7c), [Mongoose](https://github.com/advisories/GHSA-gg4r-jv3p-qx3c), [Multer](https://github.com/advisories/GHSA-xf7r-hgr6-v32p) и [semver](https://github.com/advisories/GHSA-rfgr-cjwv-66j6). Это примеры advisory из отчёта, а числа агрегированы по затронутым пакетам. Разобрать полный граф транзитивных зависимостей, версии и срок поддержки. Проверить dev дерево, лицензии и lifecycle scripts, base images, системные библиотеки медиа, SBOM, подпись, происхождение и регламент rollback. Ранний исторический полный npm audit см. в [acceptance-report](../execution/acceptance-report.md#зависимости). [GitHub Artifact attestations](https://docs.github.com/en/actions/concepts/security/artifact-attestations).

## Доказательства и продолжение

[server/package-lock.json:1](../../server/package-lock.json#L1) · [client/package-lock.json:1](../../client/package-lock.json#L1) · [.github/workflows/ci.yml:1](../../.github/workflows/ci.yml#L1) · [.github/workflows/install-release.yml:1](../../.github/workflows/install-release.yml#L1)

Матрица требований [30](35-requirements-matrix.md#section-30). Карточки [AUDIT-001](33-risk-register.md#audit-001), [AUDIT-002](33-risk-register.md#audit-002), [AUDIT-015](33-risk-register.md#audit-015), [AUDIT-020](33-risk-register.md#audit-020), [AUDIT-025](33-risk-register.md#audit-025).
