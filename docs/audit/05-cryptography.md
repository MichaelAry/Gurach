# Шифрование, секреты и ключи

Пароли используют Node scrypt c N=131072, r=8, p=1, индивидуальную 16-байтовую случайную соль и timingSafeEqual. Две одновременные операции на процесс. Это поддерживаемый вариант [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) и [Node v24 crypto](https://nodejs.org/download/release/v24.21.0/docs/api/crypto.html). Порядок расхода памяти самой derivation составляет около 128 МиБ на работу по параметрам, метрика RSS и latency под конкуренцией остаётся NOT MEASURED. Формат версии хранится вместе с результатом; переход между версиями должен учитывать существующие записи.

Для непрозрачных токенов хранится проверочное значение SHA-256 от случайных байтов. В BFF используется HMAC-SHA-256 для доверенной границы запроса. Для дедупликации файлов используются SHA-256 и отдельно Chromaprint как отпечаток акустического совпадения. Эти механизмы уже опираются на стандартные библиотеки.

TLS и HSTS относятся к ingress. Внутренние HTTP и Mongo URI в локальной поставке без TLS. Для production определить доверенные сегменты, сертификаты и шифрование томов, резервных копий и staging. Модель полевого шифрования определять после классификации email и заметок. Версии ключей, окно ротации, контроль доступа и восстановление проверять на стенде. Сканирование истории Git и digest образов требует отдельного артефакта. [OWASP Secrets Management](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html) · [MongoDB Security Checklist](https://www.mongodb.com/docs/manual/administration/security-checklist/).

## Доказательства и продолжение

[server/src/auth/password.service.ts:8](../../server/src/auth/password.service.ts#L8) · [server/src/auth/session.service.ts:131](../../server/src/auth/session.service.ts#L131) · [client/lib/server/backend.ts:83](../../client/lib/server/backend.ts#L83) · [server/src/file/audio-fingerprint.service.ts:168](../../server/src/file/audio-fingerprint.service.ts#L168) · [server/src/common/env.ts:107](../../server/src/common/env.ts#L107) · [deploy/compose.yml:32](../../deploy/compose.yml#L32)

Матрица требований [06](35-requirements-matrix.md#section-06). Карточки [AUDIT-003](33-risk-register.md#audit-003), [AUDIT-004](33-risk-register.md#audit-004), [AUDIT-007](33-risk-register.md#audit-007), [AUDIT-025](33-risk-register.md#audit-025).
