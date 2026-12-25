# Безопасность, модель угроз и HTTP

Целевой уровень ASVS 5.0 L2. Таблица отражает риск и контроль приложения, результат сертификации требует отдельных проверок. Использованы [OWASP ASVS](https://asvs.owasp.org/), [OWASP Top 10:2025](https://top10.owasp.org/), [OWASP API Security 2023](https://api-security.owasp.org/editions/2023/en/0x03-introduction/), [OWASP Cheat Sheets](https://cheatsheetseries.owasp.org/) и [Next CSP](https://nextjs.org/docs/app/guides/content-security-policy).

| Граница и STRIDE | Фактический контроль | Критерий перед публичным запуском |
|---|---|---|
| Браузер → BFF, подмена/разглашение | Cookie, Origin и маркер мутации, безопасные path и JSON, SSR | Утверждены CSP, frame-ancestors, nosniff, Referrer/Permissions, CORS и политика персональных ответов. |
| BFF → Nest, подмена/повышение полномочий | Bearer, session/permission, опциональное доверие ingress, объектные фильтры | Матрица маршрутов и полномочий, приватные поля и журнал оператора, подтверждённая конфигурация доверия. |
| Nest → Mongo, искажение/отказ | Типовые DTO и явные запросы, транзакции и квоты | Раздельные роли и TLS по модели площадки, производные права и ограничение селективных запросов. |
| Upload → staging → медиа, искажение/отказ | Размеры, magic bytes, prlimit, lifecycle и проверка отдачи | Предельные ресурсы, контроль сетевого доступа и выкладки, подтверждение удаления и диапазонов. |
| Метаданные/восстановление/cache callback, подмена/утечки | Фиксированные адреса/разрешения провайдеров, deadline, проверка внутренних событий и красные поля | Регламент секретов, политика исходящих запросов, лимиты ошибок и повторов, совместимость с поставщиком. |
| Администратор, отказ от действий | Permissions и модерация | Персональные привилегии, MFA, журналы событий с корреляцией и сроком хранения. |

В публичном API ошибки 5xx нормализуются, trace хранится на серверной стороне с частичным редактированием. На итоговом ingress проверить единый набор заголовков, sizes и timeouts и redaction для URL, auth, cookie и операторских действий. Проверки сведены в [матрицу](35-requirements-matrix.md#section-05).

## Соответствие областям ASVS 5.0 L2

| Главы | Область применения Gurach | Доказательства для закрытия |
|---|---|---|
| V1–V4 | Экранирование, бизнес-валидация, браузерные защиты, API | Матрица [безопасности](35-requirements-matrix.md#section-05), [HTTP](35-requirements-matrix.md#section-08) и [API](10-api-network.md), применённая политика ingress и контролируемые тесты BFF/Nest. |
| V5 | Загрузка, обработка, хранение и доставка | [Жизненный цикл файла](15-file-processing.md), тесты изоляции и предельных ресурсов, ревизия Range и прав. |
| V6–V8 | Пароль, сессия и права | [Модель сессий](06-authentication.md), операторская MFA по принятой модели, подтверждение отзыва, проверка ролей и объектов. |
| V9–V10 | Самодостаточные токены, OAuth и OIDC | N/A для непрозрачных сессий на собственной базе и парольного входа. Применимость меняется при выборе IdP или новой модели токена. |
| V11–V12 | Криптографические библиотеки, ключи и транспорт | [Профиль криптографии](05-cryptography.md), ревизия конфигурации, артефакты хранения, ротации и восстановления. |
| V13–V16 | Конфигурация, данные, разработка, журналы и ошибки | [CI/CD](27-ci-cd.md), [приватность](29-privacy-compliance.md) и [наблюдаемость](25-observability.md), включая доказательства сборки и контроль доступа к журналам. |
| V17 | WebRTC | N/A для progressive audio через HTTP и внутренней синхронизации через BroadcastChannel. |

На кандидате выпуска использовать нумерованный перечень контролей утверждённой версии ASVS L2, привязав каждый применимый пункт к источнику и артефакту проверки. Матрица аудита основана на требованиях задания и содержит попадающие в эти главы проверки. [OWASP ASVS 5.0.0, машиночитаемые требования](https://github.com/OWASP/ASVS/blob/master/5.0/docs_en/OWASP_Application_Security_Verification_Standard_5.0.0_en.json).

## Доказательства и продолжение

[client/lib/server/csrf.ts:4](../../client/lib/server/csrf.ts#L4) · [server/src/auth/session.guard.ts:1](../../server/src/auth/session.guard.ts#L1) · [server/src/common/api-error.filter.ts:1](../../server/src/common/api-error.filter.ts#L1) · [server/src/file/media-access.middleware.ts:12](../../server/src/file/media-access.middleware.ts#L12) · [server/src/metadata/provider-http.ts:1](../../server/src/metadata/provider-http.ts#L1) · [client/app/api/internal/cache-events/route.ts:1](../../client/app/api/internal/cache-events/route.ts#L1)

Матрица требований [05](35-requirements-matrix.md#section-05), [08](35-requirements-matrix.md#section-08). Карточки [AUDIT-002](33-risk-register.md#audit-002), [AUDIT-003](33-risk-register.md#audit-003), [AUDIT-008](33-risk-register.md#audit-008), [AUDIT-009](33-risk-register.md#audit-009), [AUDIT-010](33-risk-register.md#audit-010), [AUDIT-016](33-risk-register.md#audit-016), [AUDIT-025](33-risk-register.md#audit-025).
