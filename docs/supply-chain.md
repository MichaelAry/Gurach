# Цепочка поставки, образы и проверки PROD-02

[Очередь улучшений](improvement-backlog.md) · [Требования к эксплуатации](production-readiness.md#prod-02) · [Выпуск и откат](execution/release-verification.md) · [Установщики](execution/installer-verification.md)

Документ фиксирует объединённые контроли поставки PROD-02 поверх `integration/prod` (PROD-01 `d1c2e7da`, PROD-06/07/21, PROD-24/25 и перенос keyring-исправлений `e0114f74`). Публикация образов, тегов и архивов в GitHub/GHCR, реальные attestations и защищённое окружение в рамках локальной задачи не выполнялись и остаются `blocked`.

## Что закреплено

- Базовые образы закреплены по digest в `deploy/base-images.env`:
  - `node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20` (multi-arch manifest list официального `library/node`, сверен через Docker Hub API и локальный `docker pull`);
  - `mongo@sha256:0f64db83d5926400d1cbcbaf35fbf2b0dfa6a4eaa71e04a26481a38cd803b27b` (Mongo 8.3.17; тот же digest используется `deploy/compose.yml`, `docker-compose.dev.yml`, `docker-compose.yml` и `scripts/test-db.mjs`). Прежний dev-образ 8.3.11 обновлён до 8.3.17.
- `deploy/Dockerfile.api` и `deploy/Dockerfile.client` собираются из `ARG NODE_IMAGE` с закреплённым значением по умолчанию, не работают под root, содержат OCI labels источника/ревизии/базового образа. Сборка API проверяет `ffmpeg`, `ffprobe`, `fpcalc`, `prlimit` и импорт `sharp`; финальный образ проверяет наличие общих библиотек через `ldd`.
- `deploy/compose.yml` берёт приложение из `deploy/images.env`, MongoDB — из `GURACH_MONGO_IMAGE` с закреплённым значением по умолчанию; сохранена передача `FIELD_ENCRYPTION_KEYRING_BASE64` из `GURACH_FIELD_KEYRING_B64` только API/setup. `deploy/compose.build.yml` передаёт `GURACH_NODE_IMAGE` и ревизию источника.
- `.dockerignore` исключает `.git`, `.github`, `docs`, `scripts`, тесты, `.env*`, ключи, `.npmrc`, `node_modules`, build-выходы, логи и упаковку. Секреты не должны попадать в контекст сборки.
- Все `uses:` в `.github/workflows/*.yml` закреплены полным SHA коммита; у workflow есть `permissions`, запрещены `write-all`, `pull_request_target`, `secrets: inherit` и постоянные секреты кроме эфемерного `secrets.GITHUB_TOKEN`; для защищённого шлюза `release` разрешены только environment-секреты подтверждения `RELEASE_APPROVAL_SHA`/`RELEASE_DECISION_JSON`.
- `install-release.yml` объединяет два блока:
  - `release-gate` (`environment: release`) проверяет точный SHA/тег, успешный CI именно этого SHA, защищённое подтверждение и запись решения, миграции, конфигурацию, резерв, дежурство, совместимость и откат; задача `release` имеет `needs: release-gate` и не запускается без одобрения/успешного шлюза;
  - шлюз не передаёт `--built-images-env` до сборки (нет циклического требования digest до сборки). После одобрения задача `release` проверяет политику поставки, синтаксис и песочницу установщиков/`verify-release`, собирает образы из исходников, публикует их по digest, генерирует CycloneDX SBOM и `release-manifest.json`, проверяет manifest/SBOM/digest, создаёт GitHub artifact attestations (SLSA provenance и SBOM), проверяет их через `gh attestation verify`, проверяет пакет и только затем публикует GitHub Release. `GH_TOKEN` ограничен отдельными шагами, checkout не сохраняет credentials, в архив попадают только явно разрешённые файлы.
- `scripts/supply-chain.mjs` + `scripts/supply-chain-lib.mjs` реализуют политику workflow/образов/секретов, скан секретов, CycloneDX 1.6 SBOM из runtime lock-файла + dpkg-инвентаря образа, release-манифест и проверки релиза/пакета/образа. Отдельный `scripts/verify-release.mjs` (PROD-25) остаётся проверкой шлюза и стенда отката; `scripts/verify-installers.mjs` проверяет установщики в песочнице.
- `security.yml` запускает проверку секретов/политики поставки и CodeQL (`javascript-typescript`, `security-extended`). `ci.yml` дополнительно выполняет `verify-installers`, `verify-release`, `check-prod03` и проверку политики поставки/тесты до установки зависимостей.
- `.github/dependabot.yml` включает еженедельные обновления npm-пакетов `client`/`server`, GitHub Actions и Docker. Базовые digest обновляются отдельным проверяемым коммитом с повторным запуском `node scripts/supply-chain.mjs check` и сборки образов.
- `install.sh` и `install.ps1`: сохранены все усиления PROD-24 и keyring-исправления `e0114f74`/PROD-07 (проверка и генерация `GURACH_FIELD_KEYRING_B64`, сохранение существующего ключа и пяти секретов, атомарное добавление ключа старой установке без keyring, отказ на пустом/повреждённом ключе до Docker и без записи файла). Поверх них добавлены проверки `deploy/images.env`, `deploy/release-manifest.json`, формата `@sha256` для API/CLIENT/MONGO до `pull` и сверка `RepoDigests` после `pull` с отказом при подмене digest; для сборки из исходников используются закреплённые `GURACH_NODE_IMAGE`/`GURACH_MONGO_IMAGE` из `deploy/base-images.env`. В `deploy/check-image-refs.sh` — общий shell-валидатор ссылок/манифеста для установщика и release workflow.

## Команды проверки

```bash
# Политика workflow, digest, .dockerignore, установщиков и скан секретов
node scripts/supply-chain.mjs check
node --test scripts/supply-chain.test.mjs

# Только скан секретов рабочего дерева (tracked + untracked, без ignored)
node scripts/supply-chain.mjs secrets

# Проверка установщиков, keyring-миграции и шлюза выпуска
node scripts/verify-installers.mjs
node scripts/verify-release.mjs
node scripts/release-stand.mjs

# CycloneDX 1.6 SBOM из lock-файла и локального образа (dpkg inventory)
node scripts/supply-chain.mjs sbom --component api \
  --image gurach-api:prod02-combine --output /tmp/gurach-sbom-api.cdx.json
node scripts/supply-chain.mjs sbom --component client \
  --image gurach-client:prod02-combine --output /tmp/gurach-sbom-client.cdx.json

# Проверка собранного локального образа: non-root, labels, Node, инструменты, секреты
node scripts/supply-chain.mjs verify-image --component api --image gurach-api:prod02-combine
node scripts/supply-chain.mjs verify-image --component client --image gurach-client:prod02-combine

# Проверка манифеста/дайджестов и неизменяемых ссылок
node scripts/supply-chain.mjs verify-release \
  --images-env package/deploy/images.env \
  --manifest package/deploy/release-manifest.json --sbom-dir release
sh deploy/check-image-refs.sh package/deploy/images.env \
  deploy/compose.yml package/deploy/release-manifest.json
node scripts/supply-chain.mjs verify-package --root . --dir package
```

## Результаты локальной проверки 26.12.2026

- `node scripts/supply-chain.mjs check` — пройдено (`workflow-pins`, `image-pins`, `secret-scan`, 0 ошибок).
- `node --test scripts/supply-chain.test.mjs` — 9/9: закрепление Actions, отказ тегов/постоянных секретов, защищённый gate и отсутствие `--built-images-env` до сборки, скан токенов/приватных ключей/`.env`, отказ unpinned `FROM` и неполного `.dockerignore`, детерминированный SBOM (CycloneDX 1.6, runtime-зависимости, base-образ и dpkg-пакеты), отказ при другом digest, проверка манифеста/SBOM, отказ упаковке лишних файлов/секретов, политика non-root/меток/инструментов образа.
- `node scripts/verify-release.mjs` — 53/53; `node scripts/release-stand.mjs --json` — 24 проверки в 3 сценариях.
- `PATH=/tmp/opencode/pwsh:$PATH node scripts/verify-installers.mjs` — 15/15: чистая установка, повтор/смена портов, отказ на повреждённом ключе/портах, keyring-миграция старой установки без изменения секретов/данных, отказ pull/build/up, блокировка/убийство процесса, сборка из закреплённых базовых образов, отказ tag-only/manifest mismatch/pulled digest mismatch, разбор `install.ps1` AST локальным `pwsh 7.4.6`. Без `pwsh` разбор ожидаемо помечается `SKIP`.
- `npm audit` после PROD-01 `d1c2e7da` (26.12.2026): server full и `--omit=dev` — 0/0, client full и `--omit=dev` — 0/0; все четыре команды завершились с кодом 0. Runtime-зависимости и dev-инструменты уже обновлены в lock-файлах PROD-01; новых advisory нет. Рекомендация: сохранять еженедельный Dependabot и обновлять инструменты отдельными проверяемыми коммитами с `npm ci`, аудитом, тестами, сборкой и повторной генерацией SBOM.
- SBOM с локальными образами после новой сборки: API — 168 npm-компонентов + 291 dpkg-пакет = 460 компонентов; клиент — 138 npm-компонентов + 88 dpkg-пакетов = 227 компонентов. Повторная генерация клиента с тем же `SOURCE_DATE_EPOCH`/ревизией байт-в-байт совпала (`cmp`); детерминированность API подтверждена unit-тестом.
- Локальная пересборка `deploy/Dockerfile.api` и `deploy/Dockerfile.client` из закреплённого `node:24.21.0-bookworm-slim@sha256:d6aa...` с новыми lock-файлами PROD-01 и `SOURCE_REVISION=stage-combine` прошла (`npm ci` внутри сборки сообщил `found 0 vulnerabilities`). Оба образа `guarach-api:prod02-combine` (`sha256:8b511aa4f6caa820839be40effb06bc83c1f974653c1cb8c5b102d8f475d429a`) и `guarach-client:prod02-combine` (`sha256:ad7da322fcde23a90a57d2bf8d12bff9c4afc7ab75665052e56e4321c653b7c0`) прошли `verify-image`: non-root `node`/uid 1000, метки источника/ревизии/базового образа, Node 24.21.0, `ffmpeg 5.1.9-0+deb12u1`, `fpcalc 1.5.1`, `prlimit 2.38.1`, `sharp 0.35.5`, `next 16.4.5`, `ldd` без пропусков, `.env`/ключей в `/app` нет, dpkg-пакетов 291 и 88.
- Локальный цикл `sbom --expected-ref` (на пересобранных образах с локальными RepoDigests) → `manifest` → `verify-release` → `check-image-refs.sh` с `deploy/compose.yml` прошёл успешно; отказы tag-only/другого digest/неверного SBOM/лишних файлов и секретов проверяются unit-тестами и песочницей установщика.
- `sh -n install.sh`, `sh -n deploy/check-image-refs.sh`, `node --check` скриптов, `docker compose config` для release/source с тестовыми значениями — успешно.
- Скан секретов: синтетические константы `PASSWORD_HASH_SECRET_*` в тесте PROD-21 не считаются утечкой (верхнерегистровый placeholder с подчёркиваниями), а токены/ключи/`.env` и реальные присваивания по-прежнему отклоняются.

## Ограничения и что осталось

- Реальная публикация в GHCR/GitHub Release, выпуск OIDC-attestations и проверка `gh attestation verify` не выполнялись: локальная задача запрещает внешние публикации и использует только публичное чтение/локальные тесты. Workflow настроен, но требует проверки на защищённом окружении `release` и в тестовом registry/стенде интегратором. **Статус `blocked`** по этим внешним условиям.
- Восстановление предыдущего образа из registry и отказ при подмене digest проверены локально на уровне функций, shell-helper и песочницы установщика; полноценная репетиция «предыдущий релиз → выкладка по digest → откат из registry» относится к стенду PROD-25/приёмке и не выполнялась без registry.
- Владелец репозитория должен включить в настройках GitHub secret scanning push protection, обязательных рецензентов для `release`, environment-секреты подтверждения и запрет публикации по тегам без прохождения CI (настройки вне репозитория). Проверено статически, что `release` зависит от `release-gate` с `environment: release` и что публикация/упаковка идут после проверок, но реальное одобрение не проверялось.
- Скан секретов проверяет рабочее дерево (tracked + untracked) на высокоточные шаблоны; историю Git и произвольные высокоэнтропийные строки он не заменяет GitHub secret scanning/gitleaks с лицензией.
- SBOM строится из `package-lock.json` (runtime-набор) и `dpkg-query` образа; отдельного сканера уязвимостей контейнера (Trivy/Grype/Syft) в окружении нет и в workflow он не добавлен, чтобы не тянуть непроверенный инструмент. После появления согласованного сканера его нужно закрепить по SHA/версии и подключить к проверке SBOM.
- `install.ps1` разобран AST локальным `pwsh 7.4.6`, но реальное исполнение Windows ACL/реестра/UAC/WSL 2 и протоколы чистых Windows/Ubuntu остаются для PROD-24 (`blocked`); чистый стенд и реальные attestations не заменяются локальной песочницей.

## План отката версии из registry

1. Сохранить и проверить (`verify-release`) `images.env` и `release-manifest.json` предыдущего релиза; получить подтверждение и запись решения по шлюзу PROD-25.
2. Остановить запуск новых экземпляров/трафик по регламенту PROD-25, заменить `images.env` в рабочем каталоге установки на проверенный файл предыдущего релиза, выполнить `docker compose --env-file ... pull mongodb api client` и сверить `RepoDigests` с digest из манифеста.
3. Запустить `compose up -d --wait`, проверить `/health/ready` и основные пути; для несовместимых миграций сначала восстановить согласованные данные по PROD-13/25. Локально проверена только валидация/отказ подмены digest; реальный откат из registry — на стенде.
