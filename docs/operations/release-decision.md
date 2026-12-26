# Gurach. Решение о запуске: отказ по умолчанию

Срез от 26.12.2026. Связано с [PROD-26](../production-readiness.md#prod-26), [PROD-25](../execution/release-verification.md) и [оценкой восстановления](recovery-assessment.md). Проверка выполняется локальным скриптом `scripts/release-decision.mjs`.

## Правило

Запуск **запрещён по умолчанию**. Скрипт возвращает `GO` только при одновременном выполнении всех условий:

- `artifacts.web` или `artifacts.installer` включён (не менее одного артефакта; веб-сервис и архивы можно выпускать отдельно);
- все обязательные проверки (`ci`, `integrationAcceptance`, `releaseGate`) имеют статус `passed`; при `artifacts.installer=true` обязательна `checks.installer=passed`;
- закрыты все условия: `recovery`, `data-isolation`, `main-user-paths`, `critical-warnings`, `owners-and-oncall`; при `artifacts.installer=true` также `installer-verification`. Значение `not-applicable` допустимо только для `installer-verification` при `artifacts.installer=false`;
- у каждого условия есть роль-владелец из baseline (`role-*`) и непустое evidence; открытое условие не обходится исключением;
- все исключения имеют владельца, описание и будущий срок действия; просроченное исключение блокирует запуск;
- есть подпись владельца (`ownerSignature`): `signedBy`, `role: role-service`, `signedAt` не в будущем, `sha` совпадает с `release.sha`, непустое `evidence`; заглушки (`не назначен`, `unassigned`, `TBD`, `placeholder`, `...`) не принимаются;
- срок действия решения `validUntil` ещё не истёк;
- если в `checks`/условиях есть открытый пункт или поле отсутствует, скрипт печатает `REFUSE`, перечисляет причины и завершается с ненулевым кодом.

Скрипт не назначает людей, не подписывает решение сам и не заменяет реальную защищённую подпись/процедуру `release-gate.mjs`. Подпись должна быть получена владельцем в согласованном защищённом процессе; в репозитории нет реальной подписи и персональных данных.

## Шаблон записи решения

Поля со значениями-заглушками приведены для структуры; **этот шаблон не является подписанным решением и не проходит проверку**.

```json
{
  "schemaVersion": 1,
  "release": {
    "version": "vX.Y.Z",
    "sha": "<40-char-git-sha>",
    "target": "staging"
  },
  "artifacts": { "web": true, "installer": false },
  "checks": {
    "ci": "passed",
    "integrationAcceptance": "passed",
    "releaseGate": "passed",
    "installer": "not-applicable"
  },
  "conditions": [
    { "id": "recovery", "state": "open", "ownerRole": "role-reservation", "evidence": "" },
    { "id": "data-isolation", "state": "open", "ownerRole": "role-data", "evidence": "" },
    { "id": "main-user-paths", "state": "open", "ownerRole": "role-service", "evidence": "" },
    { "id": "critical-warnings", "state": "open", "ownerRole": "role-infrastructure", "evidence": "" },
    { "id": "owners-and-oncall", "state": "open", "ownerRole": "role-service", "evidence": "" },
    { "id": "installer-verification", "state": "not-applicable", "ownerRole": "role-infrastructure", "evidence": "" }
  ],
  "exceptions": [],
  "validUntil": "2999-01-01T00:00:00.000Z",
  "ownerSignature": null
}
```

Пример выше должен быть отклонён: открытые условия и отсутствует подпись владельца. Для реального `GO` владелец заполняет фактические evidence, закрывает условия, указывает утверждённые ответственные/сроки и прикладывает подпись; до этого действует отказ.

## Связь с выпуском

- `scripts/release-gate.mjs` (PROD-25) проверяет точный SHA, успешный CI, digest, миграции, конфигурацию, резерв, совместимость и техническую запись решения. `scripts/release-decision.mjs` проверяет именно **политику отказа** по открытым условиям и подписи владельца.
- Оба шага должны пройти до тега/публикации. Если `release-gate.mjs` разрешает технический выпуск, а `release-decision.mjs` видит открытое условие/отсутствие подписи, запуск откладывается.
- При поставке установщика условие `installer-verification` обязательно; пока PROD-24 не закрыта протоколами чистых ОС, `artifacts.installer=true` должно отклоняться.
- Веб-выпуск без установщиков возможен отдельно с `artifacts.web=true`, `artifacts.installer=false` и `installer-verification: not-applicable`, но только после закрытия остальных условий и подписи.

## Локальная проверка

```sh
node scripts/verify-operations.mjs
```

Проверки включают отказ без подписи, отказ с открытым условием, отказ с просроченным решением/исключением, отказ с поддельной подписью/неверным SHA, отказ при `installer=true` без проверки установщика и `GO` только для полностью закрытого синтетического решения. Синтетические фикстуры не являются реальным решением о выпуске.
