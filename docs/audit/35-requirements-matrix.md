# Матрица требований

Каждая строка имеет один статус для указанных границ. PASS означает конкретно подтверждённое свойство реализации. PARTIAL означает покрытие части сценариев или уровней. FAIL фиксирует наблюдаемое несоответствие. MISSING относится к поставке. RISK требует устранения или оценки. UNKNOWN оставляет открытым вопрос доказательств. NOT MEASURED применяется к количественному или инструментальному подтверждению. N/A включает объяснение в справочнике. Техники из условных пунктов переоцениваются по требованиям продукта и модели угроз.

| Раздел | PASS | PARTIAL | FAIL | MISSING | RISK | UNKNOWN | NOT MEASURED | N/A |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| [02. Архитектура](#section-02) | 6 | 35 | 0 | 1 | 1 | 1 | 0 | 0 |
| [03. Качество исходного кода](#section-03) | 6 | 23 | 0 | 4 | 0 | 6 | 0 | 0 |
| [04. Алгоритмы](#section-04) | 0 | 27 | 0 | 0 | 0 | 0 | 1 | 0 |
| [05. Информационная безопасность](#section-05) | 0 | 45 | 0 | 3 | 1 | 8 | 0 | 0 |
| [06. Криптография](#section-06) | 8 | 5 | 0 | 4 | 0 | 18 | 1 | 8 |
| [07. Аутентификация](#section-07) | 8 | 16 | 0 | 4 | 0 | 0 | 0 | 15 |
| [08. HTTP-безопасность](#section-08) | 2 | 7 | 0 | 9 | 0 | 4 | 0 | 1 |
| [09. React](#section-09) | 0 | 20 | 0 | 0 | 0 | 0 | 14 | 2 |
| [10. Next.js](#section-10) | 13 | 20 | 0 | 0 | 0 | 4 | 0 | 3 |
| [11. NestJS и Node](#section-11) | 21 | 16 | 0 | 1 | 0 | 4 | 7 | 1 |
| [12. MongoDB](#section-12) | 14 | 38 | 0 | 2 | 0 | 9 | 7 | 4 |
| [13. API и сеть](#section-13) | 4 | 25 | 0 | 1 | 0 | 7 | 0 | 3 |
| [14. Кэширование](#section-14) | 0 | 25 | 0 | 1 | 0 | 2 | 0 | 4 |
| [15. Аудиодвижок](#section-15) | 9 | 35 | 0 | 6 | 1 | 0 | 0 | 4 |
| [16. Качество звука и DSP](#section-16) | 0 | 2 | 1 | 1 | 11 | 0 | 4 | 14 |
| [17. Стриминг](#section-17) | 0 | 20 | 0 | 1 | 0 | 4 | 0 | 7 |
| [18. Загрузка и обработка](#section-18) | 12 | 20 | 0 | 3 | 0 | 0 | 0 | 0 |
| [19. Frontend производительность](#section-19) | 0 | 15 | 0 | 0 | 0 | 0 | 36 | 4 |
| [20. Память](#section-20) | 0 | 4 | 0 | 0 | 0 | 0 | 17 | 2 |
| [21. Энергопотребление](#section-21) | 1 | 8 | 0 | 1 | 0 | 0 | 9 | 2 |
| [22. Поиск](#section-22) | 0 | 13 | 0 | 8 | 0 | 0 | 1 | 2 |
| [23. PWA](#section-23) | 3 | 15 | 0 | 3 | 0 | 0 | 0 | 2 |
| [24. Синхронизация](#section-24) | 4 | 16 | 0 | 0 | 0 | 0 | 0 | 3 |
| [25. UI/UX и доступность](#section-25) | 4 | 27 | 0 | 0 | 0 | 2 | 0 | 1 |
| [26. Надёжность](#section-26) | 4 | 15 | 0 | 3 | 0 | 3 | 0 | 3 |
| [27. Масштабируемость](#section-27) | 0 | 8 | 0 | 1 | 4 | 3 | 9 | 4 |
| [28. Наблюдаемость](#section-28) | 0 | 4 | 0 | 13 | 0 | 0 | 26 | 0 |
| [29. Инфраструктура](#section-29) | 5 | 12 | 0 | 7 | 0 | 8 | 0 | 0 |
| [30. CI/CD](#section-30) | 9 | 6 | 0 | 14 | 0 | 1 | 0 | 2 |
| [31. Backup и восстановление](#section-31) | 0 | 3 | 0 | 0 | 0 | 16 | 2 | 0 |
| [32. Приватность и права](#section-32) | 0 | 9 | 0 | 15 | 0 | 4 | 0 | 8 |
| [33. Тестирование](#section-33) | 6 | 10 | 0 | 11 | 0 | 32 | 0 | 3 |
| [34. Экономика](#section-34) | 2 | 4 | 0 | 0 | 0 | 1 | 10 | 4 |
| [35. Целевые метрики](#section-35) | 0 | 0 | 0 | 0 | 2 | 0 | 18 | 0 |
| **Итого** | 141 | 548 | 1 | 117 | 20 | 137 | 162 | 106 |

<a id="section-02"></a>

## 02. Архитектура

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-02-01 | Dependency Injection | **PASS** | [A](#ev-a) |
| REQ-02-02 | Separation of Concerns | **PASS** | [A](#ev-a) |
| REQ-02-03 | Логическое разделение модулей | **PASS** | [A](#ev-a) |
| REQ-02-04 | Разделение предметных областей | **PASS** | [A](#ev-a) |
| REQ-02-05 | Разделение клиентской и серверной логики | **PASS** | [A](#ev-a) |
| REQ-02-06 | Разделение публичного и внутреннего API | **PASS** | [A](#ev-a) |
| REQ-02-07 | SOLID | **PARTIAL** | [B26](#ev-b26) |
| REQ-02-08 | DRY | **PARTIAL** | [B26](#ev-b26) |
| REQ-02-09 | KISS | **PARTIAL** | [B26](#ev-b26) |
| REQ-02-10 | YAGNI | **PARTIAL** | [B26](#ev-b26) |
| REQ-02-11 | Single Source of Truth | **PARTIAL** | [B26](#ev-b26) |
| REQ-02-12 | High Cohesion | **PARTIAL** | [B26](#ev-b26) |
| REQ-02-13 | Low Coupling | **PARTIAL** | [B26](#ev-b26) |
| REQ-02-14 | Dependency Inversion | **PARTIAL** | [B26](#ev-b26) |
| REQ-02-15 | Encapsulation | **PARTIAL** | [B26](#ev-b26) |
| REQ-02-16 | Composition over Inheritance | **PARTIAL** | [B26](#ev-b26) |
| REQ-02-17 | Principle of Least Astonishment | **PARTIAL** | [B26](#ev-b26) |
| REQ-02-18 | Разделение бизнес-логики и инфраструктуры | **PARTIAL** | [B26](#ev-b26) |
| REQ-02-19 | Разделение представления и состояния | **PARTIAL** | [B26](#ev-b26) |
| REQ-02-20 | Отсутствие неявных зависимостей | **PARTIAL** | [B26](#ev-b26) |
| REQ-02-21 | Отсутствие чрезмерной связанности | **PARTIAL** | [B26](#ev-b26) |
| REQ-02-22 | Отсутствие избыточных абстракций | **PARTIAL** | [B26](#ev-b26) |
| REQ-02-23 | Границы ответственности | **PARTIAL** | [B26](#ev-b26) |
| REQ-02-24 | Независимое тестирование модулей | **PARTIAL** | [B26](#ev-b26) |
| REQ-02-25 | Расширяемость | **PARTIAL** | [B26](#ev-b26) |
| REQ-02-26 | Отсутствие God Objects и God Services | **RISK** | [B26](#ev-b26) |
| REQ-02-27 | Отсутствие циклических зависимостей | **UNKNOWN** | [A](#ev-a) |
| REQ-02-28 | Least Privilege | **PARTIAL** | [B08](#ev-b08) |
| REQ-02-29 | Defensive Programming | **PARTIAL** | [B08](#ev-b08) |
| REQ-02-30 | Fail Safe | **PARTIAL** | [B08](#ev-b08) |
| REQ-02-31 | Secure by Design | **PARTIAL** | [B08](#ev-b08) |
| REQ-02-32 | Secure by Default | **PARTIAL** | [B08](#ev-b08) |
| REQ-02-33 | Privacy by Design | **PARTIAL** | [B08](#ev-b08) |
| REQ-02-34 | Fail Fast | **PARTIAL** | [A](#ev-a) |
| REQ-02-35 | Обратная совместимость | **PARTIAL** | [A](#ev-a) |
| REQ-02-36 | Централизованная конфигурация | **PARTIAL** | [A](#ev-a) |
| REQ-02-37 | Design for Failure | **PARTIAL** | [B12](#ev-b12) |
| REQ-02-38 | Жизненный цикл ресурсов | **PARTIAL** | [B12](#ev-b12) |
| REQ-02-39 | Progressive Enhancement | **PARTIAL** | [B23](#ev-b23) |
| REQ-02-40 | Graceful Degradation | **PARTIAL** | [B23](#ev-b23) |
| REQ-02-41 | Отсутствие необоснованных глобальных состояний | **PARTIAL** | [B23](#ev-b23) |
| REQ-02-42 | Изоляция сторонних интеграций | **PARTIAL** | [B10](#ev-b10) |
| REQ-02-43 | Twelve-Factor App | **PARTIAL** | [B15](#ev-b15) |
| REQ-02-44 | Отсутствие одиночных точек отказа критических компонентов | **MISSING** | [B15](#ev-b15) |

<a id="section-03"></a>

## 03. Качество исходного кода

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-03-01 | Strict Mode | **PASS** | [T](#ev-t) |
| REQ-03-02 | strictNullChecks | **PASS** | [T](#ev-t) |
| REQ-03-03 | noImplicitAny | **PASS** | [T](#ev-t) |
| REQ-03-04 | ESLint | **PASS** | [T](#ev-t) |
| REQ-03-05 | Prettier или аналог | **PASS** | [T](#ev-t) |
| REQ-03-06 | Статический анализ | **PASS** | [T](#ev-t) |
| REQ-03-07 | noUncheckedIndexedAccess | **MISSING** | [T](#ev-t) |
| REQ-03-08 | exactOptionalPropertyTypes | **MISSING** | [T](#ev-t) |
| REQ-03-09 | Обработка unknown | **PARTIAL** | [B26](#ev-b26) |
| REQ-03-10 | Минимизация any | **PARTIAL** | [B26](#ev-b26) |
| REQ-03-11 | Type Assertions | **PARTIAL** | [B26](#ev-b26) |
| REQ-03-12 | Non-null Assertions | **PARTIAL** | [B26](#ev-b26) |
| REQ-03-13 | Runtime Validation внешних данных | **PARTIAL** | [B26](#ev-b26) |
| REQ-03-14 | Типизация API | **PARTIAL** | [B26](#ev-b26) |
| REQ-03-15 | Типизация env | **PARTIAL** | [B26](#ev-b26) |
| REQ-03-16 | Согласованность frontend и backend типов | **PARTIAL** | [B26](#ev-b26) |
| REQ-03-17 | Обработка исключений | **PARTIAL** | [B26](#ev-b26) |
| REQ-03-18 | Единый стиль | **PARTIAL** | [B26](#ev-b26) |
| REQ-03-19 | Отсутствие дублирования | **PARTIAL** | [B26](#ev-b26) |
| REQ-03-20 | Magic Numbers | **PARTIAL** | [B26](#ev-b26) |
| REQ-03-21 | Длина функций | **PARTIAL** | [B26](#ev-b26) |
| REQ-03-22 | Вложенность | **PARTIAL** | [B26](#ev-b26) |
| REQ-03-23 | Понятные названия | **PARTIAL** | [B26](#ev-b26) |
| REQ-03-24 | Документация алгоритмов | **PARTIAL** | [B26](#ev-b26) |
| REQ-03-25 | Документация публичных контрактов | **PARTIAL** | [B26](#ev-b26) |
| REQ-03-26 | Отмена операций | **PARTIAL** | [F](#ev-f) |
| REQ-03-27 | Асинхронные операции | **PARTIAL** | [F](#ev-f) |
| REQ-03-28 | Отсутствие необработанных Promise | **PARTIAL** | [F](#ev-f) |
| REQ-03-29 | Floating Promises | **PARTIAL** | [F](#ev-f) |
| REQ-03-30 | Даты и часовые пояса | **PARTIAL** | [Q](#ev-q) |
| REQ-03-31 | Числовая точность | **PARTIAL** | [Q](#ev-q) |
| REQ-03-32 | Мёртвый код | **UNKNOWN** | [T](#ev-t) |
| REQ-03-33 | Неиспользуемые импорты | **UNKNOWN** | [T](#ev-t) |
| REQ-03-34 | Неиспользуемые зависимости | **UNKNOWN** | [T](#ev-t) |
| REQ-03-35 | TODO/FIXME/HACK | **UNKNOWN** | [T](#ev-t) |
| REQ-03-36 | Production-заглушки | **UNKNOWN** | [T](#ev-t) |
| REQ-03-37 | Отладочный код | **UNKNOWN** | [T](#ev-t) |
| REQ-03-38 | Контроль цикломатической сложности | **MISSING** | [T](#ev-t) |
| REQ-03-39 | Контроль когнитивной сложности | **MISSING** | [T](#ev-t) |

<a id="section-04"></a>

## 04. Алгоритмы

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-04-01 | Временная сложность | **PARTIAL** | [G](#ev-g) |
| REQ-04-02 | Пространственная сложность | **PARTIAL** | [G](#ev-g) |
| REQ-04-03 | Анализ Big O | **PARTIAL** | [G](#ev-g) |
| REQ-04-04 | Худший сценарий | **PARTIAL** | [G](#ev-g) |
| REQ-04-05 | Амортизированная сложность | **PARTIAL** | [G](#ev-g) |
| REQ-04-06 | Структуры данных | **PARTIAL** | [G](#ev-g) |
| REQ-04-07 | Map и Set | **PARTIAL** | [G](#ev-g) |
| REQ-04-08 | Линейные поиски | **PARTIAL** | [B18](#ev-b18) |
| REQ-04-09 | Вложенные циклы | **PARTIAL** | [B18](#ev-b18) |
| REQ-04-10 | Случайная O(n²) | **PARTIAL** | [B18](#ev-b18) |
| REQ-04-11 | Повторная сортировка | **PARTIAL** | [B18](#ev-b18) |
| REQ-04-12 | Повторные преобразования массивов | **PARTIAL** | [B18](#ev-b18) |
| REQ-04-13 | Очереди воспроизведения | **PARTIAL** | [B18](#ev-b18) |
| REQ-04-14 | Большие плейлисты | **PARTIAL** | [B18](#ev-b18) |
| REQ-04-15 | Копирование объектов | **PARTIAL** | [B22](#ev-b22) |
| REQ-04-16 | Глубокое клонирование | **PARTIAL** | [B22](#ev-b22) |
| REQ-04-17 | Промежуточные коллекции | **PARTIAL** | [B22](#ev-b22) |
| REQ-04-18 | Мемоизация | **PARTIAL** | [B22](#ev-b22) |
| REQ-04-19 | Lazy Evaluation | **PARTIAL** | [B22](#ev-b22) |
| REQ-04-20 | Инкрементальные вычисления | **PARTIAL** | [B17](#ev-b17) |
| REQ-04-21 | Batch Processing | **PARTIAL** | [B17](#ev-b17) |
| REQ-04-22 | Оптимизация поиска | **PARTIAL** | [B17](#ev-b17) |
| REQ-04-23 | Фильтрация | **PARTIAL** | [B17](#ev-b17) |
| REQ-04-24 | Сортировка | **PARTIAL** | [B17](#ev-b17) |
| REQ-04-25 | Streaming Processing | **PARTIAL** | [B10](#ev-b10) |
| REQ-04-26 | Ограничение параллелизма | **PARTIAL** | [B10](#ev-b10) |
| REQ-04-27 | Сериализация и десериализация | **PARTIAL** | [F](#ev-f) |
| REQ-04-28 | Обходы дерева компонентов | **NOT MEASURED** | [B21](#ev-b21) |

<a id="section-05"></a>

## 05. Информационная безопасность

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-05-01 | Threat Modeling | **MISSING** | [SEC](#ev-sec) |
| REQ-05-02 | STRIDE | **MISSING** | [SEC](#ev-sec) |
| REQ-05-03 | Security Audit Logging | **MISSING** | [SEC](#ev-sec) |
| REQ-05-04 | Defense in Depth | **PARTIAL** | [SEC](#ev-sec) |
| REQ-05-05 | Zero Trust | **PARTIAL** | [SEC](#ev-sec) |
| REQ-05-06 | Least Privilege | **PARTIAL** | [SEC](#ev-sec) |
| REQ-05-07 | Deny by Default | **PARTIAL** | [SEC](#ev-sec) |
| REQ-05-08 | Secure Defaults | **PARTIAL** | [SEC](#ev-sec) |
| REQ-05-09 | Attack Surface Minimization | **PARTIAL** | [SEC](#ev-sec) |
| REQ-05-10 | Trust Boundaries | **PARTIAL** | [SEC](#ev-sec) |
| REQ-05-11 | Input Validation | **PARTIAL** | [SEC](#ev-sec) |
| REQ-05-12 | Output Encoding | **PARTIAL** | [SEC](#ev-sec) |
| REQ-05-13 | Data Sanitization | **PARTIAL** | [SEC](#ev-sec) |
| REQ-05-14 | Resource Isolation | **PARTIAL** | [SEC](#ev-sec) |
| REQ-05-15 | Secrets Management | **PARTIAL** | [SEC](#ev-sec) |
| REQ-05-16 | Персональные данные | **PARTIAL** | [SEC](#ev-sec) |
| REQ-05-17 | XSS Stored | **PARTIAL** | [B08](#ev-b08) |
| REQ-05-18 | XSS Reflected | **PARTIAL** | [B08](#ev-b08) |
| REQ-05-19 | XSS DOM | **PARTIAL** | [B08](#ev-b08) |
| REQ-05-20 | CSRF | **PARTIAL** | [B08](#ev-b08) |
| REQ-05-21 | IDOR | **PARTIAL** | [B08](#ev-b08) |
| REQ-05-22 | BOLA | **PARTIAL** | [B08](#ev-b08) |
| REQ-05-23 | Broken Access Control | **PARTIAL** | [B08](#ev-b08) |
| REQ-05-24 | Broken Function Level Authorization | **PARTIAL** | [B08](#ev-b08) |
| REQ-05-25 | Excessive Data Exposure | **PARTIAL** | [B08](#ev-b08) |
| REQ-05-26 | Privilege Escalation | **PARTIAL** | [B08](#ev-b08) |
| REQ-05-27 | Information Disclosure | **PARTIAL** | [B08](#ev-b08) |
| REQ-05-28 | Sensitive Data Exposure | **PARTIAL** | [B08](#ev-b08) |
| REQ-05-29 | SSRF | **PARTIAL** | [B10](#ev-b10) |
| REQ-05-30 | Command Injection | **PARTIAL** | [B10](#ev-b10) |
| REQ-05-31 | Path Traversal | **PARTIAL** | [B10](#ev-b10) |
| REQ-05-32 | ReDoS | **PARTIAL** | [B10](#ev-b10) |
| REQ-05-33 | Insecure File Upload | **PARTIAL** | [B10](#ev-b10) |
| REQ-05-34 | NoSQL Injection | **PARTIAL** | [B26](#ev-b26) |
| REQ-05-35 | Mass Assignment | **PARTIAL** | [B26](#ev-b26) |
| REQ-05-36 | Insecure Deserialization | **PARTIAL** | [B26](#ev-b26) |
| REQ-05-37 | HTTP Parameter Pollution | **PARTIAL** | [B26](#ev-b26) |
| REQ-05-38 | Template Injection | **UNKNOWN** | [SEC](#ev-sec) |
| REQ-05-39 | Prototype Pollution | **UNKNOWN** | [SEC](#ev-sec) |
| REQ-05-40 | Timing Attacks | **UNKNOWN** | [SEC](#ev-sec) |
| REQ-05-41 | Cache Poisoning | **UNKNOWN** | [SEC](#ev-sec) |
| REQ-05-42 | Cache Deception | **UNKNOWN** | [SEC](#ev-sec) |
| REQ-05-43 | Broken Authentication | **PARTIAL** | [SESS](#ev-sess) |
| REQ-05-44 | Session Fixation | **PARTIAL** | [SESS](#ev-sess) |
| REQ-05-45 | Session Hijacking | **PARTIAL** | [SESS](#ev-sess) |
| REQ-05-46 | Replay Attacks | **PARTIAL** | [SESS](#ev-sess) |
| REQ-05-47 | Race Conditions | **PARTIAL** | [Q](#ev-q) |
| REQ-05-48 | Open Redirect | **PARTIAL** | [CS](#ev-cs) |
| REQ-05-49 | Clickjacking | **PARTIAL** | [B03](#ev-b03) |
| REQ-05-50 | CORS Misconfiguration | **PARTIAL** | [B03](#ev-b03) |
| REQ-05-51 | Request Smuggling | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-05-52 | Host Header Injection | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-05-53 | Unrestricted Resource Consumption | **PARTIAL** | [B09](#ev-b09) |
| REQ-05-54 | Business Logic Abuse | **PARTIAL** | [B09](#ev-b09) |
| REQ-05-55 | DoS | **PARTIAL** | [B09](#ev-b09) |
| REQ-05-56 | Supply Chain Attacks | **RISK** | [B02](#ev-b02) |
| REQ-05-57 | DDoS | **UNKNOWN** | [EDGE](#ev-edge) |

<a id="section-06"></a>

## 06. Криптография

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-06-01 | HTTPS | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-06-02 | TLS 1.3 | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-06-03 | Безопасная конфигурация TLS 1.2 | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-06-04 | Запрет устаревших протоколов | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-06-05 | Автообновление сертификатов | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-06-06 | HSTS | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-06-07 | Шифрование внутренних соединений | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-06-08 | Проверка TLS сертификатов внешних сервисов | **PARTIAL** | [META](#ev-meta) |
| REQ-06-09 | WSS | **N/A** | [XWS](#ev-xws) |
| REQ-06-10 | mTLS | **N/A** | [XOPT](#ev-xopt). Нужда во взаимной идентичности сервисов зависит от публичной топологии и её модели угроз. |
| REQ-06-11 | Field-Level Encryption | **N/A** | [XOPT](#ev-xopt). Прикладное шифрование полей и его реализация условны до классификации полей и выбора защитной схемы. Контроли шифрования томов оцениваются отдельно. |
| REQ-06-12 | Encryption Envelope | **N/A** | [XOPT](#ev-xopt). Прикладное шифрование полей и его реализация условны до классификации полей и выбора защитной схемы. Контроли шифрования томов оцениваются отдельно. |
| REQ-06-13 | AES-256-GCM или другой AEAD | **N/A** | [XOPT](#ev-xopt). Прикладное шифрование полей и его реализация условны до классификации полей и выбора защитной схемы. Контроли шифрования томов оцениваются отдельно. |
| REQ-06-14 | ChaCha20-Poly1305 | **N/A** | [XOPT](#ev-xopt). Прикладное шифрование полей и его реализация условны до классификации полей и выбора защитной схемы. Контроли шифрования томов оцениваются отдельно. |
| REQ-06-15 | Уникальность nonce в AEAD | **N/A** | [XOPT](#ev-xopt). Прикладное шифрование полей и его реализация условны до классификации полей и выбора защитной схемы. Контроли шифрования томов оцениваются отдельно. |
| REQ-06-16 | KMS | **N/A** | [XOPT](#ev-xopt). Отдельную службу выбирают вместе с инфраструктурой хранения, ротации и восстановления ключей. |
| REQ-06-17 | Encryption at Rest | **UNKNOWN** | [B25](#ev-b25) |
| REQ-06-18 | Encryption in Transit | **UNKNOWN** | [B25](#ev-b25) |
| REQ-06-19 | Шифрование резервных копий | **UNKNOWN** | [B25](#ev-b25) |
| REQ-06-20 | Шифрование файловых хранилищ | **UNKNOWN** | [B25](#ev-b25) |
| REQ-06-21 | Шифрование чувствительных логических разделов | **UNKNOWN** | [B25](#ev-b25) |
| REQ-06-22 | Разделение ключей и данных | **UNKNOWN** | [B25](#ev-b25) |
| REQ-06-23 | Разделение ключей окружений | **UNKNOWN** | [B25](#ev-b25) |
| REQ-06-24 | Аудит доступа к ключам | **UNKNOWN** | [B25](#ev-b25) |
| REQ-06-25 | Контроль целостности данных | **PARTIAL** | [B04](#ev-b04) |
| REQ-06-26 | Argon2id или безопасный аналог | **PASS** | [CR](#ev-cr) |
| REQ-06-27 | Уникальная соль | **PASS** | [CR](#ev-cr) |
| REQ-06-28 | HMAC-SHA-256 | **PASS** | [CR](#ev-cr) |
| REQ-06-29 | SHA-256 для контроля целостности файлов | **PASS** | [CR](#ev-cr) |
| REQ-06-30 | Криптографически стойкая генерация | **PASS** | [CR](#ev-cr) |
| REQ-06-31 | Безопасное сравнение секретных значений | **PASS** | [CR](#ev-cr) |
| REQ-06-32 | Проверенные библиотеки | **PASS** | [CR](#ev-cr) |
| REQ-06-33 | Отсутствие собственной криптографии | **PASS** | [CR](#ev-cr) |
| REQ-06-34 | Стоимость хеширования | **NOT MEASURED** | [CR](#ev-cr) |
| REQ-06-35 | Secure Secret Storage | **PARTIAL** | [B25](#ev-b25) |
| REQ-06-36 | Отсутствие секретов в логах | **PARTIAL** | [B25](#ev-b25) |
| REQ-06-37 | Отсутствие секретов в долгоживущих URL | **PARTIAL** | [B25](#ev-b25) |
| REQ-06-38 | Key Rotation | **MISSING** | [B25](#ev-b25) |
| REQ-06-39 | Key Versioning | **MISSING** | [B25](#ev-b25) |
| REQ-06-40 | Key Revocation | **MISSING** | [B25](#ev-b25) |
| REQ-06-41 | Key Recovery | **MISSING** | [B25](#ev-b25) |
| REQ-06-42 | Отсутствие секретов в Git | **UNKNOWN** | [B25](#ev-b25) |
| REQ-06-43 | Отсутствие секретов в образах | **UNKNOWN** | [B25](#ev-b25) |
| REQ-06-44 | Отсутствие секретов в клиентском бандле | **UNKNOWN** | [B25](#ev-b25) |

<a id="section-07"></a>

## 07. Аутентификация

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-07-01 | Безопасная регистрация | **PARTIAL** | [B07](#ev-b07) |
| REQ-07-02 | Подтверждение электронной почты | **PARTIAL** | [B07](#ev-b07) |
| REQ-07-03 | Восстановление пароля | **PARTIAL** | [B07](#ev-b07) |
| REQ-07-04 | Политика паролей | **PARTIAL** | [B07](#ev-b07) |
| REQ-07-05 | Защита от Account Enumeration | **PARTIAL** | [B07](#ev-b07) |
| REQ-07-06 | Защита от автоматизированной регистрации | **PARTIAL** | [B07](#ev-b07) |
| REQ-07-07 | Повторная аутентификация критических действий | **PARTIAL** | [B07](#ev-b07) |
| REQ-07-08 | Защита от перебора | **PARTIAL** | [B09](#ev-b09) |
| REQ-07-09 | Credential Stuffing | **PARTIAL** | [B09](#ev-b09) |
| REQ-07-10 | MFA | **MISSING** | [B07](#ev-b07) |
| REQ-07-11 | Passkeys/WebAuthn | **MISSING** | [B07](#ev-b07) |
| REQ-07-12 | Управление активными устройствами | **MISSING** | [B07](#ev-b07) |
| REQ-07-13 | Выход со всех устройств | **MISSING** | [B07](#ev-b07) |
| REQ-07-14 | OAuth 2.0 | **N/A** | [XAUTH](#ev-xauth) |
| REQ-07-15 | OpenID Connect | **N/A** | [XAUTH](#ev-xauth) |
| REQ-07-16 | PKCE | **N/A** | [XAUTH](#ev-xauth) |
| REQ-07-17 | OAuth Redirect | **N/A** | [XAUTH](#ev-xauth) |
| REQ-07-18 | Проверка подписи JWT | **N/A** | [XAUTH](#ev-xauth) |
| REQ-07-19 | Проверка JWT exp | **N/A** | [XAUTH](#ev-xauth) |
| REQ-07-20 | Проверка JWT iss | **N/A** | [XAUTH](#ev-xauth) |
| REQ-07-21 | Проверка JWT aud | **N/A** | [XAUTH](#ev-xauth) |
| REQ-07-22 | Проверка JWT nbf | **N/A** | [XAUTH](#ev-xauth) |
| REQ-07-23 | Список JWT алгоритмов | **N/A** | [XAUTH](#ev-xauth) |
| REQ-07-24 | Короткоживущие Access Tokens | **N/A** | [XAUTH](#ev-xauth) |
| REQ-07-25 | Refresh Token Rotation | **N/A** | [XAUTH](#ev-xauth) |
| REQ-07-26 | Refresh Token Reuse Detection | **N/A** | [XAUTH](#ev-xauth) |
| REQ-07-27 | Отзыв токенов | **PASS** | [SESS](#ev-sess) |
| REQ-07-28 | Завершение сессии | **PASS** | [SESS](#ev-sess) |
| REQ-07-29 | Ротация идентификатора при входе | **PASS** | [SESS](#ev-sess) |
| REQ-07-30 | HttpOnly | **PASS** | [SESS](#ev-sess) |
| REQ-07-31 | SameSite | **PASS** | [SESS](#ev-sess) |
| REQ-07-32 | Хранение токенов | **PASS** | [SESS](#ev-sess) |
| REQ-07-33 | RBAC | **PASS** | [SESS](#ev-sess) |
| REQ-07-34 | Secure Cookies | **PARTIAL** | [SESS](#ev-sess) |
| REQ-07-35 | CSRF Protection | **PASS** | [CS](#ev-cs) |
| REQ-07-36 | ABAC | **N/A** | [XOPT](#ev-xopt). Текущая модель опирается на роли, принадлежность, видимость и связи. |
| REQ-07-37 | Object-Level Authorization | **PARTIAL** | [B08](#ev-b08) |
| REQ-07-38 | Field-Level Authorization | **PARTIAL** | [B08](#ev-b08) |
| REQ-07-39 | Владелец ресурса | **PARTIAL** | [B08](#ev-b08) |
| REQ-07-40 | Приватные плейлисты | **PARTIAL** | [B08](#ev-b08) |
| REQ-07-41 | Административные маршруты | **PARTIAL** | [B08](#ev-b08) |
| REQ-07-42 | Независимые серверные ограничения | **PARTIAL** | [B08](#ev-b08) |
| REQ-07-43 | Приватное воспроизводимое аудио | **N/A** | [XMEDIA](#ev-xmedia) |

<a id="section-08"></a>

## 08. HTTP-безопасность

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-08-01 | CSP | **MISSING** | [EDGE](#ev-edge) |
| REQ-08-02 | CSP Nonces/Hashes | **MISSING** | [EDGE](#ev-edge) |
| REQ-08-03 | CSP Report-Only | **MISSING** | [EDGE](#ev-edge) |
| REQ-08-04 | X-Content-Type-Options | **MISSING** | [EDGE](#ev-edge) |
| REQ-08-05 | X-Frame-Options | **MISSING** | [EDGE](#ev-edge) |
| REQ-08-06 | Referrer-Policy | **MISSING** | [EDGE](#ev-edge) |
| REQ-08-07 | Permissions-Policy | **MISSING** | [EDGE](#ev-edge) |
| REQ-08-08 | COOP | **MISSING** | [EDGE](#ev-edge) |
| REQ-08-09 | CORP | **MISSING** | [EDGE](#ev-edge) |
| REQ-08-10 | COEP | **N/A** | [XOPT](#ev-xopt). Страницы не требуют cross-origin isolation браузера. |
| REQ-08-11 | HSTS | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-08-12 | Лимит размеров заголовков | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-08-13 | Отсутствие раскрытия версий ПО | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-08-14 | Отсутствие публичных конфигурационных файлов | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-08-15 | CORS | **PARTIAL** | [B03](#ev-b03) |
| REQ-08-16 | Явные Origin | **PARTIAL** | [B03](#ev-b03) |
| REQ-08-17 | Proxy Headers | **PARTIAL** | [B03](#ev-b03) |
| REQ-08-18 | Trusted Proxies | **PARTIAL** | [B03](#ev-b03) |
| REQ-08-19 | HTTP-методы | **PARTIAL** | [F](#ev-f) |
| REQ-08-20 | Размеры запросов | **PARTIAL** | [F](#ev-f) |
| REQ-08-21 | Cache-Control | **PARTIAL** | [F](#ev-f) |
| REQ-08-22 | Запрет кеширования конфиденциальных ответов | **PASS** | [F](#ev-f) |
| REQ-08-23 | Отсутствие Stack Trace в API-ответах | **PASS** | [F](#ev-f) |

<a id="section-09"></a>

## 09. React

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-09-01 | Повторные рендеры | **NOT MEASURED** | [P](#ev-p) |
| REQ-09-02 | Локализация обновлений | **NOT MEASURED** | [P](#ev-p) |
| REQ-09-03 | Дерево компонентов | **NOT MEASURED** | [P](#ev-p) |
| REQ-09-04 | React.memo | **NOT MEASURED** | [P](#ev-p) |
| REQ-09-05 | useMemo | **NOT MEASURED** | [P](#ev-p) |
| REQ-09-06 | useCallback | **NOT MEASURED** | [P](#ev-p) |
| REQ-09-07 | useRef | **NOT MEASURED** | [P](#ev-p) |
| REQ-09-08 | Перемонтирования | **NOT MEASURED** | [P](#ev-p) |
| REQ-09-09 | Каскадные рендеры | **NOT MEASURED** | [P](#ev-p) |
| REQ-09-10 | Бесконечные обновления | **NOT MEASURED** | [P](#ev-p) |
| REQ-09-11 | Дорогие вычисления рендера | **NOT MEASURED** | [P](#ev-p) |
| REQ-09-12 | Context | **NOT MEASURED** | [P](#ev-p) |
| REQ-09-13 | Гранулярные подписки | **NOT MEASURED** | [P](#ev-p) |
| REQ-09-14 | React Profiler | **NOT MEASURED** | [P](#ev-p) |
| REQ-09-15 | Стабильные ключи | **PARTIAL** | [P](#ev-p) |
| REQ-09-16 | Rules of Hooks | **PARTIAL** | [P](#ev-p) |
| REQ-09-17 | Зависимости useEffect | **PARTIAL** | [P](#ev-p) |
| REQ-09-18 | Очистка эффектов | **PARTIAL** | [P](#ev-p) |
| REQ-09-19 | Очистка Event Listeners | **PARTIAL** | [P](#ev-p) |
| REQ-09-20 | Очистка таймеров | **PARTIAL** | [P](#ev-p) |
| REQ-09-21 | Stale Closures | **PARTIAL** | [P](#ev-p) |
| REQ-09-22 | Отмена операций | **PARTIAL** | [P](#ev-p) |
| REQ-09-23 | Race Conditions | **PARTIAL** | [P](#ev-p) |
| REQ-09-24 | Strict Mode | **PARTIAL** | [P](#ev-p) |
| REQ-09-25 | Обоснованный useEffect | **PARTIAL** | [P](#ev-p) |
| REQ-09-26 | Размонтированные компоненты | **PARTIAL** | [P](#ev-p) |
| REQ-09-27 | Внешние stores | **PARTIAL** | [P](#ev-p) |
| REQ-09-28 | Error Boundaries | **PARTIAL** | [B23](#ev-b23) |
| REQ-09-29 | Suspense | **PARTIAL** | [B23](#ev-b23) |
| REQ-09-30 | Lazy Loading | **PARTIAL** | [B23](#ev-b23) |
| REQ-09-31 | Code Splitting | **PARTIAL** | [B23](#ev-b23) |
| REQ-09-32 | Virtualization | **N/A** | [XSMALL](#ev-xsmall) |
| REQ-09-33 | Deferred Rendering | **N/A** | [XSMALL](#ev-xsmall) |
| REQ-09-34 | Optimistic Updates | **PARTIAL** | [Q](#ev-q) |
| REQ-09-35 | Ошибки оптимистичных обновлений | **PARTIAL** | [Q](#ev-q) |
| REQ-09-36 | Независимость аудиодвижка от рендера | **PARTIAL** | [P](#ev-p) |

<a id="section-10"></a>

## 10. Next.js

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-10-01 | App Router | **PASS** | [N](#ev-n) |
| REQ-10-02 | Server Components | **PASS** | [N](#ev-n) |
| REQ-10-03 | Client Components | **PASS** | [N](#ev-n) |
| REQ-10-04 | Route Handlers | **PASS** | [N](#ev-n) |
| REQ-10-05 | SSR | **PASS** | [N](#ev-n) |
| REQ-10-06 | Streaming SSR | **PASS** | [N](#ev-n) |
| REQ-10-07 | PPR | **PASS** | [N](#ev-n) |
| REQ-10-08 | Layout | **PASS** | [N](#ev-n) |
| REQ-10-09 | Плеер между маршрутами | **PASS** | [N](#ev-n) |
| REQ-10-10 | Минимизация use client | **PARTIAL** | [B23](#ev-b23) |
| REQ-10-11 | SSG | **PARTIAL** | [B23](#ev-b23) |
| REQ-10-12 | ISR | **PARTIAL** | [B23](#ev-b23) |
| REQ-10-13 | Стратегии рендера | **PARTIAL** | [B23](#ev-b23) |
| REQ-10-14 | Hydration Mismatch | **PARTIAL** | [B23](#ev-b23) |
| REQ-10-15 | Оптимизация Hydration | **PARTIAL** | [B23](#ev-b23) |
| REQ-10-16 | Request Waterfalls | **PARTIAL** | [B23](#ev-b23) |
| REQ-10-17 | Параллельные данные | **PARTIAL** | [B23](#ev-b23) |
| REQ-10-18 | Loading/Error States | **PARTIAL** | [B23](#ev-b23) |
| REQ-10-19 | Server Actions и права Server Actions | **N/A** | [XACTION](#ev-xaction) |
| REQ-10-20 | Data Cache | **PARTIAL** | [C](#ev-c) |
| REQ-10-21 | Router Cache | **PARTIAL** | [C](#ev-c) |
| REQ-10-22 | Request Memoization | **PARTIAL** | [C](#ev-c) |
| REQ-10-23 | Revalidation | **PARTIAL** | [C](#ev-c) |
| REQ-10-24 | Cache Tags | **PARTIAL** | [C](#ev-c) |
| REQ-10-25 | Cache Invalidation | **PARTIAL** | [C](#ev-c) |
| REQ-10-26 | Изоляция пользовательского кеша | **PARTIAL** | [C](#ev-c) |
| REQ-10-27 | Отсутствие обмена персональным кешем | **PARTIAL** | [C](#ev-c) |
| REQ-10-28 | Согласованность Next и API | **PARTIAL** | [C](#ev-c) |
| REQ-10-29 | Server-only модули | **PASS** | [N](#ev-n) |
| REQ-10-30 | Права в Route Handlers | **PASS** | [N](#ev-n) |
| REQ-10-31 | Независимость авторизации от Middleware | **PASS** | [N](#ev-n) |
| REQ-10-32 | Границы Next и Nest | **PASS** | [N](#ev-n) |
| REQ-10-33 | Отсутствие секретов в NEXT_PUBLIC | **UNKNOWN** | [B25](#ev-b25) |
| REQ-10-34 | Чувствительные данные в RSC Payload | **UNKNOWN** | [B25](#ev-b25) |
| REQ-10-35 | Чувствительные данные в HTML | **UNKNOWN** | [B25](#ev-b25) |
| REQ-10-36 | Source Maps | **UNKNOWN** | [B25](#ev-b25) |
| REQ-10-37 | Безопасная сериализация | **PARTIAL** | [B08](#ev-b08) |
| REQ-10-38 | Image Optimization | **N/A** | [XIMAGE](#ev-ximage) |
| REQ-10-39 | Разрешённые remotePatterns | **N/A** | [XIMAGE](#ev-ximage) |
| REQ-10-40 | Production-конфигурация | **PARTIAL** | [B23](#ev-b23) |

<a id="section-11"></a>

## 11. NestJS и Node

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-11-01 | Modules | **PASS** | [A](#ev-a) |
| REQ-11-02 | Controllers и Services | **PASS** | [A](#ev-a) |
| REQ-11-03 | Providers | **PASS** | [A](#ev-a) |
| REQ-11-04 | Dependency Injection | **PASS** | [A](#ev-a) |
| REQ-11-05 | Scope | **PASS** | [A](#ev-a) |
| REQ-11-06 | Отсутствие Request-Scoped Providers | **PASS** | [A](#ev-a) |
| REQ-11-07 | Dynamic Modules | **PASS** | [A](#ev-a) |
| REQ-11-08 | Циклические зависимости | **UNKNOWN** | [A](#ev-a) |
| REQ-11-09 | Lifecycle | **PARTIAL** | [B15](#ev-b15) |
| REQ-11-10 | Graceful Shutdown | **PARTIAL** | [B15](#ev-b15) |
| REQ-11-11 | Health Checks | **PASS** | [H](#ev-h) |
| REQ-11-12 | Global ValidationPipe | **PASS** | [F](#ev-f) |
| REQ-11-13 | DTO Validation | **PASS** | [F](#ev-f) |
| REQ-11-14 | Whitelist | **PASS** | [F](#ev-f) |
| REQ-11-15 | Безопасное преобразование типов | **PASS** | [F](#ev-f) |
| REQ-11-16 | Guards | **PASS** | [F](#ev-f) |
| REQ-11-17 | Interceptors | **PASS** | [F](#ev-f) |
| REQ-11-18 | Pipes | **PASS** | [F](#ev-f) |
| REQ-11-19 | Exception Filters | **PASS** | [F](#ev-f) |
| REQ-11-20 | Middleware | **PASS** | [F](#ev-f) |
| REQ-11-21 | Централизованные ошибки | **PASS** | [F](#ev-f) |
| REQ-11-22 | Request ID | **PASS** | [F](#ev-f) |
| REQ-11-23 | Проверка env | **PASS** | [F](#ev-f) |
| REQ-11-24 | ForbidNonWhitelisted | **MISSING** | [F](#ev-f) |
| REQ-11-25 | Сериализация | **PARTIAL** | [B08](#ev-b08) |
| REQ-11-26 | Исключение приватных полей | **PARTIAL** | [B08](#ev-b08) |
| REQ-11-27 | Формат ошибок | **PARTIAL** | [F](#ev-f) |
| REQ-11-28 | Rate Limiting | **PARTIAL** | [F](#ev-f) |
| REQ-11-29 | Request Timeout | **PARTIAL** | [F](#ev-f) |
| REQ-11-30 | Correlation ID | **PARTIAL** | [F](#ev-f) |
| REQ-11-31 | Логирование | **PARTIAL** | [F](#ev-f) |
| REQ-11-32 | Асинхронный I/O | **PARTIAL** | [F](#ev-f) |
| REQ-11-33 | Оптимизация Promise | **PARTIAL** | [F](#ev-f) |
| REQ-11-34 | Ограниченный параллелизм | **PARTIAL** | [F](#ev-f) |
| REQ-11-35 | Stream API | **PARTIAL** | [F](#ev-f) |
| REQ-11-36 | Backpressure | **PARTIAL** | [F](#ev-f) |
| REQ-11-37 | Buffer | **PARTIAL** | [F](#ev-f) |
| REQ-11-38 | Background Jobs | **PASS** | [I](#ev-i) |
| REQ-11-39 | Worker Threads | **N/A** | [XOPT](#ev-xopt). Отдельные вычислительные JS workers не участвуют в текущем потоке. Имеющийся Service Worker проверяется отдельно. |
| REQ-11-40 | Отсутствие блокировки event loop | **NOT MEASURED** | [B11](#ev-b11) |
| REQ-11-41 | Event Loop Lag | **NOT MEASURED** | [B11](#ev-b11) |
| REQ-11-42 | Тяжёлые синхронные операции | **NOT MEASURED** | [B11](#ev-b11) |
| REQ-11-43 | Heap | **NOT MEASURED** | [B11](#ev-b11) |
| REQ-11-44 | External Memory | **NOT MEASURED** | [B11](#ev-b11) |
| REQ-11-45 | GC | **NOT MEASURED** | [B11](#ev-b11) |
| REQ-11-46 | File Descriptors | **NOT MEASURED** | [B11](#ev-b11) |
| REQ-11-47 | Управление соединениями | **PARTIAL** | [B15](#ev-b15) |
| REQ-11-48 | Unhandled Rejections | **UNKNOWN** | [B15](#ev-b15) |
| REQ-11-49 | Uncaught Exceptions | **UNKNOWN** | [B15](#ev-b15) |
| REQ-11-50 | Завершение после критических ошибок | **UNKNOWN** | [B15](#ev-b15) |

<a id="section-12"></a>

## 12. MongoDB

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-12-01 | Схемы | **PARTIAL** | [D](#ev-d) |
| REQ-12-02 | Embedding vs Referencing | **PARTIAL** | [D](#ev-d) |
| REQ-12-03 | Денормализация | **PARTIAL** | [D](#ev-d) |
| REQ-12-04 | Неограниченные массивы | **PARTIAL** | [D](#ev-d) |
| REQ-12-05 | Размер документов | **PARTIAL** | [D](#ev-d) |
| REQ-12-06 | ObjectId | **PARTIAL** | [D](#ev-d) |
| REQ-12-07 | Schema Validation | **PARTIAL** | [D](#ev-d) |
| REQ-12-08 | Уникальность | **PARTIAL** | [D](#ev-d) |
| REQ-12-09 | Связи | **PARTIAL** | [D](#ev-d) |
| REQ-12-10 | Осиротевшие документы | **PARTIAL** | [D](#ev-d) |
| REQ-12-11 | Удаление связанных данных | **PARTIAL** | [D](#ev-d) |
| REQ-12-12 | Версионирование | **PARTIAL** | [D](#ev-d) |
| REQ-12-13 | Миграции | **PARTIAL** | [D](#ev-d) |
| REQ-12-14 | Обратная совместимость | **PARTIAL** | [D](#ev-d) |
| REQ-12-15 | Soft Delete для треков | **PASS** | [D](#ev-d) |
| REQ-12-16 | Single Field Indexes | **PASS** | [D](#ev-d) |
| REQ-12-17 | Compound Indexes | **PASS** | [D](#ev-d) |
| REQ-12-18 | Unique Indexes | **PASS** | [D](#ev-d) |
| REQ-12-19 | Partial Indexes | **PASS** | [D](#ev-d) |
| REQ-12-20 | TTL Indexes | **PASS** | [D](#ev-d) |
| REQ-12-21 | Atomic Operations | **PASS** | [D](#ev-d) |
| REQ-12-22 | Transactions | **PASS** | [D](#ev-d) |
| REQ-12-23 | Optimistic Concurrency | **PASS** | [D](#ev-d) |
| REQ-12-24 | Sparse Indexes | **N/A** | [XOPT](#ev-xopt). Текущие условные ограничения выражаются partial индексами. |
| REQ-12-25 | Text Indexes | **N/A** | [XOPT](#ev-xopt). Существующий substring-поиск не ведёт отдельный полнотекстовый индекс. Применимость меняется при выборе поисковой модели. |
| REQ-12-26 | Sharding | **N/A** | [XOPT](#ev-xopt). Рассматривается после исчерпания ресурсов индексированного replica set. |
| REQ-12-27 | Multikey Indexes | **UNKNOWN** | [D](#ev-d) |
| REQ-12-28 | Covered Queries | **UNKNOWN** | [D](#ev-d) |
| REQ-12-29 | Дублирующие индексы | **UNKNOWN** | [D](#ev-d) |
| REQ-12-30 | Неиспользуемые индексы | **UNKNOWN** | [D](#ev-d) |
| REQ-12-31 | Стоимость индексов на записи | **UNKNOWN** | [D](#ev-d) |
| REQ-12-32 | ESR | **PARTIAL** | [D](#ev-d) |
| REQ-12-33 | Порядок составных индексов | **PARTIAL** | [D](#ev-d) |
| REQ-12-34 | Селективность индексов | **NOT MEASURED** | [D](#ev-d) |
| REQ-12-35 | Explain executionStats | **NOT MEASURED** | [E](#ev-e) |
| REQ-12-36 | COLLSCAN | **NOT MEASURED** | [E](#ev-e) |
| REQ-12-37 | IXSCAN | **NOT MEASURED** | [E](#ev-e) |
| REQ-12-38 | totalDocsExamined | **NOT MEASURED** | [E](#ev-e) |
| REQ-12-39 | totalKeysExamined | **NOT MEASURED** | [E](#ev-e) |
| REQ-12-40 | nReturned | **NOT MEASURED** | [E](#ev-e) |
| REQ-12-41 | Projection | **PASS** | [G](#ev-g) |
| REQ-12-42 | Cursor Pagination | **PASS** | [G](#ev-g) |
| REQ-12-43 | Ограничение skip | **PASS** | [G](#ev-g) |
| REQ-12-44 | Batch Operations | **PARTIAL** | [G](#ev-g) |
| REQ-12-45 | Bulk Write | **PARTIAL** | [G](#ev-g) |
| REQ-12-46 | Aggregation Pipeline | **PARTIAL** | [G](#ev-g) |
| REQ-12-47 | Оптимизация lookup | **PARTIAL** | [G](#ev-g) |
| REQ-12-48 | Оптимизация match | **PARTIAL** | [G](#ev-g) |
| REQ-12-49 | Оптимизация sort | **PARTIAL** | [G](#ev-g) |
| REQ-12-50 | Исключение N+1 | **PARTIAL** | [G](#ev-g) |
| REQ-12-51 | lean | **PARTIAL** | [G](#ev-g) |
| REQ-12-52 | Исключение полных документов | **PARTIAL** | [G](#ev-g) |
| REQ-12-53 | populate | **N/A** | [XPOP](#ev-xpop) |
| REQ-12-54 | Authentication | **PASS** | [D](#ev-d) |
| REQ-12-55 | Replica Set | **PASS** | [D](#ev-d) |
| REQ-12-56 | Authorization | **PARTIAL** | [B05](#ev-b05) |
| REQ-12-57 | Минимальные права | **PARTIAL** | [B05](#ev-b05) |
| REQ-12-58 | TLS Mongo | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-12-59 | Сетевой доступ Mongo | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-12-60 | Фактическое отсутствие публичного доступа | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-12-61 | NoSQL Injection | **PARTIAL** | [F](#ev-f) |
| REQ-12-62 | Разрешённые операторы | **PARTIAL** | [F](#ev-f) |
| REQ-12-63 | Connection Pooling | **PARTIAL** | [B15](#ev-b15) |
| REQ-12-64 | Ограничение подключений | **PARTIAL** | [B15](#ev-b15) |
| REQ-12-65 | Connection Timeout | **PARTIAL** | [B15](#ev-b15) |
| REQ-12-66 | Server Selection Timeout | **PARTIAL** | [B15](#ev-b15) |
| REQ-12-67 | Read Concern | **PARTIAL** | [B15](#ev-b15) |
| REQ-12-68 | Write Concern | **PARTIAL** | [B15](#ev-b15) |
| REQ-12-69 | Read Preference | **PARTIAL** | [B15](#ev-b15) |
| REQ-12-70 | Retryable Writes | **PARTIAL** | [B15](#ev-b15) |
| REQ-12-71 | Failover в поставляемом Compose | **MISSING** | [B15](#ev-b15) |
| REQ-12-72 | Backup | **PARTIAL** | [B04](#ev-b04) |
| REQ-12-73 | PITR | **UNKNOWN** | [B04](#ev-b04) |
| REQ-12-74 | Mongo Monitoring | **MISSING** | [B11](#ev-b11) |

<a id="section-13"></a>

## 13. API и сеть

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-13-01 | REST | **PARTIAL** | [F](#ev-f) |
| REQ-13-02 | Семантика HTTP | **PARTIAL** | [F](#ev-f) |
| REQ-13-03 | HTTP Status Codes | **PARTIAL** | [F](#ev-f) |
| REQ-13-04 | Filtering | **PARTIAL** | [F](#ev-f) |
| REQ-13-05 | Sorting | **PARTIAL** | [F](#ev-f) |
| REQ-13-06 | Idempotency | **PARTIAL** | [F](#ev-f) |
| REQ-13-07 | Idempotency Keys | **PARTIAL** | [F](#ev-f) |
| REQ-13-08 | Дедупликация | **PARTIAL** | [F](#ev-f) |
| REQ-13-09 | Timeouts | **PARTIAL** | [F](#ev-f) |
| REQ-13-10 | Отмена запросов | **PARTIAL** | [F](#ev-f) |
| REQ-13-11 | AbortController | **PARTIAL** | [F](#ev-f) |
| REQ-13-12 | Backpressure | **PARTIAL** | [F](#ev-f) |
| REQ-13-13 | Rate Limiting | **PARTIAL** | [F](#ev-f) |
| REQ-13-14 | Throttling | **PARTIAL** | [F](#ev-f) |
| REQ-13-15 | Размеры ответов | **PARTIAL** | [F](#ev-f) |
| REQ-13-16 | Overfetching | **PARTIAL** | [F](#ev-f) |
| REQ-13-17 | Underfetching | **PARTIAL** | [F](#ev-f) |
| REQ-13-18 | Лишние запросы | **PARTIAL** | [F](#ev-f) |
| REQ-13-19 | API Versioning | **MISSING** | [F](#ev-f) |
| REQ-13-20 | OpenAPI | **PASS** | [F](#ev-f) |
| REQ-13-21 | Контрактные тесты | **PASS** | [F](#ev-f) |
| REQ-13-22 | Pagination | **PASS** | [F](#ev-f) |
| REQ-13-23 | Debouncing | **PASS** | [F](#ev-f) |
| REQ-13-24 | Field Selection | **N/A** | [XOPT](#ev-xopt). Типовые страницы уже используют ограниченные DTO и проекции, динамические наборы по API условны. |
| REQ-13-25 | HTTP/3 | **N/A** | [XOPT](#ev-xopt). Потребность в HTTP/3 зависит от площадки и целей доставки. |
| REQ-13-26 | Circuit Breaker | **N/A** | [XOPT](#ev-xopt). Отдельный автомат нужен при наблюдаемой каскадной деградации. Уже есть deadlines. |
| REQ-13-27 | Response Compression | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-13-28 | Brotli | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-13-29 | Gzip | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-13-30 | HTTP/2 | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-13-31 | Keep-Alive | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-13-32 | Connection Reuse | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-13-33 | Connection Pooling | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-13-34 | ETag | **PARTIAL** | [M](#ev-m) |
| REQ-13-35 | Last-Modified | **PARTIAL** | [M](#ev-m) |
| REQ-13-36 | Conditional Requests | **PARTIAL** | [M](#ev-m) |
| REQ-13-37 | Retry Policies | **PARTIAL** | [I](#ev-i) |
| REQ-13-38 | Exponential Backoff | **PARTIAL** | [I](#ev-i) |
| REQ-13-39 | Jitter | **PARTIAL** | [I](#ev-i) |
| REQ-13-40 | Нестабильное соединение | **PARTIAL** | [I](#ev-i) |

<a id="section-14"></a>

## 14. Кэширование

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-14-01 | Browser Cache | **PARTIAL** | [C](#ev-c) |
| REQ-14-02 | HTTP Cache | **PARTIAL** | [C](#ev-c) |
| REQ-14-03 | In-Memory Cache | **PARTIAL** | [C](#ev-c) |
| REQ-14-04 | Кеш состояния React | **PARTIAL** | [C](#ev-c) |
| REQ-14-05 | Next Cache | **PARTIAL** | [C](#ev-c) |
| REQ-14-06 | Service Worker Cache | **PARTIAL** | [C](#ev-c) |
| REQ-14-07 | Backend Cache | **PARTIAL** | [C](#ev-c) |
| REQ-14-08 | Cache-Control | **PARTIAL** | [C](#ev-c) |
| REQ-14-09 | Cache Invalidation | **PARTIAL** | [C](#ev-c) |
| REQ-14-10 | Expiration | **PARTIAL** | [C](#ev-c) |
| REQ-14-11 | TTL | **PARTIAL** | [C](#ev-c) |
| REQ-14-12 | LRU | **PARTIAL** | [C](#ev-c) |
| REQ-14-13 | Cache Aside | **PARTIAL** | [C](#ev-c) |
| REQ-14-14 | Stale-While-Revalidate | **PARTIAL** | [C](#ev-c) |
| REQ-14-15 | Stale-If-Error | **PARTIAL** | [C](#ev-c) |
| REQ-14-16 | Negative Caching | **PARTIAL** | [C](#ev-c) |
| REQ-14-17 | Cache Stampede | **PARTIAL** | [C](#ev-c) |
| REQ-14-18 | Cache Penetration | **PARTIAL** | [C](#ev-c) |
| REQ-14-19 | Request Coalescing | **PARTIAL** | [C](#ev-c) |
| REQ-14-20 | Key Versioning | **PARTIAL** | [C](#ev-c) |
| REQ-14-21 | Ограничение объёма | **PARTIAL** | [C](#ev-c) |
| REQ-14-22 | Изоляция пользователей | **PARTIAL** | [C](#ev-c) |
| REQ-14-23 | Согласованность уровней | **PARTIAL** | [C](#ev-c) |
| REQ-14-24 | Очистка на выходе | **PARTIAL** | [C](#ev-c) |
| REQ-14-25 | Очистка при изменении прав | **PARTIAL** | [C](#ev-c) |
| REQ-14-26 | IndexedDB | **MISSING** | [C](#ev-c) |
| REQ-14-27 | Distributed Cache | **N/A** | [XOPT](#ev-xopt). Потребность определяется числом реплик и требованиями к согласованности общего кеша. |
| REQ-14-28 | LFU | **N/A** | [XOPT](#ev-xopt). Условно, если существующая политика вытеснения не удовлетворяет бюджету. |
| REQ-14-29 | Write Through | **N/A** | [XOPT](#ev-xopt). Публичные данные уже обслуживаются cache aside и тегами. |
| REQ-14-30 | TTL Jitter | **N/A** | [XOPT](#ev-xopt). Условно до наблюдения одновременных истечений и измерения размера stampede. |
| REQ-14-31 | CDN Cache | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-14-32 | Database Cache | **UNKNOWN** | [EDGE](#ev-edge) |

<a id="section-15"></a>

## 15. Аудиодвижок

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-15-01 | Независимость от страниц | **PASS** | [P](#ev-p) |
| REQ-15-02 | HTMLAudioElement | **PASS** | [P](#ev-p) |
| REQ-15-03 | Seek | **PASS** | [P](#ev-p) |
| REQ-15-04 | Громкость | **PASS** | [P](#ev-p) |
| REQ-15-05 | Mute | **PASS** | [P](#ev-p) |
| REQ-15-06 | Queue Management | **PASS** | [P](#ev-p) |
| REQ-15-07 | Shuffle | **PASS** | [P](#ev-p) |
| REQ-15-08 | Repeat | **PASS** | [P](#ev-p) |
| REQ-15-09 | Автовоспроизведение и ограничения браузера | **PASS** | [P](#ev-p) |
| REQ-15-10 | Независимость от React | **PARTIAL** | [P](#ev-p) |
| REQ-15-11 | Единый источник | **PARTIAL** | [P](#ev-p) |
| REQ-15-12 | Модель состояний | **PARTIAL** | [P](#ev-p) |
| REQ-15-13 | FSM или эквивалент | **PARTIAL** | [P](#ev-p) |
| REQ-15-14 | Жизненный цикл audio | **PARTIAL** | [P](#ev-p) |
| REQ-15-15 | Дублирующее воспроизведение | **PARTIAL** | [P](#ev-p) |
| REQ-15-16 | Гонки треков | **PARTIAL** | [P](#ev-p) |
| REQ-15-17 | Отмена | **PARTIAL** | [P](#ev-p) |
| REQ-15-18 | Ошибки декодирования | **PARTIAL** | [P](#ev-p) |
| REQ-15-19 | Восстановление прерываний | **PARTIAL** | [P](#ev-p) |
| REQ-15-20 | Web Audio API | **PARTIAL** | [P](#ev-p) |
| REQ-15-21 | Media Session API | **PARTIAL** | [P](#ev-p) |
| REQ-15-22 | Preloading | **PARTIAL** | [P](#ev-p) |
| REQ-15-23 | Buffer Management | **PARTIAL** | [P](#ev-p) |
| REQ-15-24 | Позиция | **PARTIAL** | [P](#ev-p) |
| REQ-15-25 | Очередь | **PARTIAL** | [P](#ev-p) |
| REQ-15-26 | Фоновое воспроизведение | **PARTIAL** | [P](#ev-p) |
| REQ-15-27 | Медиаклавиши | **PARTIAL** | [P](#ev-p) |
| REQ-15-28 | Гарнитура | **PARTIAL** | [P](#ev-p) |
| REQ-15-29 | Синхронизация вкладок | **PARTIAL** | [P](#ev-p) |
| REQ-15-30 | AudioContext | **PARTIAL** | [WAVE](#ev-wave) |
| REQ-15-31 | AudioNode | **PARTIAL** | [WAVE](#ev-wave) |
| REQ-15-32 | AudioBuffer | **PARTIAL** | [WAVE](#ev-wave) |
| REQ-15-33 | Media Source Extensions | **N/A** | [XPRO](#ev-xpro) |
| REQ-15-34 | AudioWorklet | **N/A** | [XPRO](#ev-xpro) |
| REQ-15-35 | Adaptive Streaming | **N/A** | [XPRO](#ev-xpro) |
| REQ-15-36 | Smart Shuffle | **N/A** | [XPRO](#ev-xpro) |
| REQ-15-37 | Media Capabilities | **MISSING** | [P](#ev-p) |
| REQ-15-38 | Gapless | **MISSING** | [P](#ev-p) |
| REQ-15-39 | Crossfade | **MISSING** | [P](#ev-p) |
| REQ-15-40 | Playback Rate | **MISSING** | [P](#ev-p) |
| REQ-15-41 | Аудиоустройства | **MISSING** | [P](#ev-p) |
| REQ-15-42 | Синхронизация устройств | **MISSING** | [P](#ev-p) |
| REQ-15-43 | Следующий | **PARTIAL** | [Q](#ev-q) |
| REQ-15-44 | Предыдущий | **PARTIAL** | [Q](#ev-q) |
| REQ-15-45 | Случайное перемешивание | **PARTIAL** | [Q](#ev-q) |
| REQ-15-46 | Нежелательные повторы | **PARTIAL** | [Q](#ev-q) |
| REQ-15-47 | История переходов | **PARTIAL** | [Q](#ev-q) |
| REQ-15-48 | Одинаковые треки в разных позициях | **PARTIAL** | [Q](#ev-q) |
| REQ-15-49 | Удаление активного | **PARTIAL** | [Q](#ev-q) |
| REQ-15-50 | Изменение порядка | **PARTIAL** | [Q](#ev-q) |
| REQ-15-51 | Изменение плейлиста | **PARTIAL** | [Q](#ev-q) |
| REQ-15-52 | Повтор | **PARTIAL** | [Q](#ev-q) |
| REQ-15-53 | Недоступные треки | **PARTIAL** | [Q](#ev-q) |
| REQ-15-54 | Пустая очередь | **PARTIAL** | [Q](#ev-q) |
| REQ-15-55 | Очередь до десятков тысяч | **RISK** | [B18](#ev-b18) |

<a id="section-16"></a>

## 16. Качество звука и DSP

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-16-01 | Исходное качество | **RISK** | [SOUND](#ev-sound) |
| REQ-16-02 | Оригинальный файл | **FAIL** | [SOUND](#ev-sound) |
| REQ-16-03 | Избыточное перекодирование | **RISK** | [SOUND](#ev-sound) |
| REQ-16-04 | Повторное lossy | **RISK** | [SOUND](#ev-sound) |
| REQ-16-05 | Sample Rate | **RISK** | [SOUND](#ev-sound) |
| REQ-16-06 | Bit Depth | **RISK** | [SOUND](#ev-sound) |
| REQ-16-07 | Bitrate | **RISK** | [SOUND](#ev-sound) |
| REQ-16-08 | Каналы | **RISK** | [SOUND](#ev-sound) |
| REQ-16-09 | Stereo | **RISK** | [SOUND](#ev-sound) |
| REQ-16-10 | Mono | **RISK** | [SOUND](#ev-sound) |
| REQ-16-11 | Channel Mapping | **RISK** | [SOUND](#ev-sound) |
| REQ-16-12 | Resampling | **RISK** | [SOUND](#ev-sound) |
| REQ-16-13 | Clipping | **NOT MEASURED** | [SOUND](#ev-sound) |
| REQ-16-14 | True Peak | **NOT MEASURED** | [SOUND](#ev-sound) |
| REQ-16-15 | Динамический диапазон | **NOT MEASURED** | [SOUND](#ev-sound) |
| REQ-16-16 | Искажения | **NOT MEASURED** | [SOUND](#ev-sound) |
| REQ-16-17 | Dithering | **N/A** | [XPRO](#ev-xpro) |
| REQ-16-18 | Loudness Normalization | **N/A** | [XPRO](#ev-xpro) |
| REQ-16-19 | LUFS | **N/A** | [XPRO](#ev-xpro) |
| REQ-16-20 | EBU R128 | **N/A** | [XPRO](#ev-xpro) |
| REQ-16-21 | ITU BS.1770 | **N/A** | [XPRO](#ev-xpro) |
| REQ-16-22 | ReplayGain | **N/A** | [XPRO](#ev-xpro) |
| REQ-16-23 | Track Gain | **N/A** | [XPRO](#ev-xpro) |
| REQ-16-24 | Album Gain | **N/A** | [XPRO](#ev-xpro) |
| REQ-16-25 | Эквалайзер | **N/A** | [XPRO](#ev-xpro) |
| REQ-16-26 | Headroom | **N/A** | [XPRO](#ev-xpro) |
| REQ-16-27 | Щелчки при смене DSP | **N/A** | [XPRO](#ev-xpro) |
| REQ-16-28 | Отключение DSP | **N/A** | [XPRO](#ev-xpro) |
| REQ-16-29 | Lossless | **N/A** | [XPRO](#ev-xpro) |
| REQ-16-30 | Hi-Res | **N/A** | [XPRO](#ev-xpro) |
| REQ-16-31 | Отображение фактического качества | **MISSING** | [SOUND](#ev-sound) |
| REQ-16-32 | Отсутствие искусственного повышения | **PARTIAL** | [SOUND](#ev-sound) |
| REQ-16-33 | Ограничения браузерного аудиотракта | **PARTIAL** | [SOUND](#ev-sound) |

<a id="section-17"></a>

## 17. Стриминг

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-17-01 | Range Requests | **PARTIAL** | [M](#ev-m) |
| REQ-17-02 | Accept-Ranges | **PARTIAL** | [M](#ev-m) |
| REQ-17-03 | Content-Range | **PARTIAL** | [M](#ev-m) |
| REQ-17-04 | 206 | **PARTIAL** | [M](#ev-m) |
| REQ-17-05 | 416 | **PARTIAL** | [M](#ev-m) |
| REQ-17-06 | Content-Length | **PARTIAL** | [M](#ev-m) |
| REQ-17-07 | Content-Type | **PARTIAL** | [M](#ev-m) |
| REQ-17-08 | Частичная загрузка | **PARTIAL** | [M](#ev-m) |
| REQ-17-09 | Потоковое чтение | **PARTIAL** | [M](#ev-m) |
| REQ-17-10 | Экономия RAM сервера | **PARTIAL** | [M](#ev-m) |
| REQ-17-11 | Перемотка | **PARTIAL** | [M](#ev-m) |
| REQ-17-12 | Адаптивная буферизация | **PARTIAL** | [M](#ev-m) |
| REQ-17-13 | Предзагрузка | **PARTIAL** | [M](#ev-m) |
| REQ-17-14 | Лишний трафик | **PARTIAL** | [M](#ev-m) |
| REQ-17-15 | Медленное соединение | **PARTIAL** | [M](#ev-m) |
| REQ-17-16 | Разрыв | **PARTIAL** | [M](#ev-m) |
| REQ-17-17 | Возобновление | **PARTIAL** | [M](#ev-m) |
| REQ-17-18 | Контроль файлов | **PARTIAL** | [M](#ev-m) |
| REQ-17-19 | Отсутствие проксирования через Next | **PARTIAL** | [M](#ev-m) |
| REQ-17-20 | Отсутствие повторного HTTP-сжатия | **PARTIAL** | [M](#ev-m) |
| REQ-17-21 | HLS | **N/A** | [XPRO](#ev-xpro) |
| REQ-17-22 | MPEG-DASH | **N/A** | [XPRO](#ev-xpro) |
| REQ-17-23 | Adaptive Bitrate | **N/A** | [XPRO](#ev-xpro) |
| REQ-17-24 | Согласование сегментов | **N/A** | [XPRO](#ev-xpro) |
| REQ-17-25 | Выбор кодека | **N/A** | [XPRO](#ev-xpro) |
| REQ-17-26 | Подписанные URL или Cookie | **N/A** | [XMEDIA](#ev-xmedia) |
| REQ-17-27 | Обновление приватных разрешений без остановки | **N/A** | [XMEDIA](#ev-xmedia) |
| REQ-17-28 | CDN | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-17-29 | Edge Caching | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-17-30 | Origin Protection | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-17-31 | Контроль исходящего трафика | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-17-32 | Object Storage | **MISSING** | [M](#ev-m) |

<a id="section-18"></a>

## 18. Загрузка и обработка

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-18-01 | Multipart | **PASS** | [I](#ev-i) |
| REQ-18-02 | Streaming Upload | **PASS** | [I](#ev-i) |
| REQ-18-03 | Размер | **PASS** | [I](#ev-i) |
| REQ-18-04 | Количество | **PASS** | [I](#ev-i) |
| REQ-18-05 | Magic Bytes | **PASS** | [I](#ev-i) |
| REQ-18-06 | Контейнер | **PASS** | [I](#ev-i) |
| REQ-18-07 | Повреждения | **PASS** | [I](#ev-i) |
| REQ-18-08 | Фоновые работы | **PASS** | [I](#ev-i) |
| REQ-18-09 | Очередь | **PASS** | [I](#ev-i) |
| REQ-18-10 | Контрольные суммы | **PASS** | [I](#ev-i) |
| REQ-18-11 | Дедупликация | **PASS** | [I](#ev-i) |
| REQ-18-12 | Audio Fingerprinting | **PASS** | [I](#ev-i) |
| REQ-18-13 | Длительность | **PARTIAL** | [I](#ev-i) |
| REQ-18-14 | MIME | **PARTIAL** | [I](#ev-i) |
| REQ-18-15 | Аудиокодек | **PARTIAL** | [I](#ev-i) |
| REQ-18-16 | Метаданные | **PARTIAL** | [I](#ev-i) |
| REQ-18-17 | Санитизация тегов | **PARTIAL** | [I](#ev-i) |
| REQ-18-18 | Встроенные изображения | **PARTIAL** | [I](#ev-i) |
| REQ-18-19 | EXIF | **PARTIAL** | [I](#ev-i) |
| REQ-18-20 | Карантин | **PARTIAL** | [I](#ev-i) |
| REQ-18-21 | FFmpeg изоляция | **PARTIAL** | [I](#ev-i) |
| REQ-18-22 | CPU и RAM | **PARTIAL** | [I](#ev-i) |
| REQ-18-23 | Время | **PARTIAL** | [I](#ev-i) |
| REQ-18-24 | Временный диск | **PARTIAL** | [I](#ev-i) |
| REQ-18-25 | Сеть обработчиков | **PARTIAL** | [I](#ev-i) |
| REQ-18-26 | Повторяемость и идемпотентность | **PARTIAL** | [I](#ev-i) |
| REQ-18-27 | Проверка результатов | **PARTIAL** | [I](#ev-i) |
| REQ-18-28 | Waveform | **PARTIAL** | [I](#ev-i) |
| REQ-18-29 | Обложки | **PARTIAL** | [I](#ev-i) |
| REQ-18-30 | Очистка временных файлов | **PARTIAL** | [I](#ev-i) |
| REQ-18-31 | Незавершённые загрузки | **PARTIAL** | [I](#ev-i) |
| REQ-18-32 | Удаление неиспользуемых объектов | **PARTIAL** | [I](#ev-i) |
| REQ-18-33 | Resumable Upload | **MISSING** | [I](#ev-i) |
| REQ-18-34 | Антивирусная проверка | **MISSING** | [I](#ev-i) |
| REQ-18-35 | Dead Letter Queue | **MISSING** | [I](#ev-i) |

<a id="section-19"></a>

## 19. Frontend производительность

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-19-01 | LCP | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-02 | INP | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-03 | CLS | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-04 | FCP | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-05 | TTFB | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-06 | TBT | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-07 | Long Tasks | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-08 | Main Thread Blocking | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-09 | Rendering Performance | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-10 | Frame Time | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-11 | Bundle Analysis | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-12 | Tree Shaking | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-13 | Code Splitting | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-14 | Dynamic Imports | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-15 | Lazy Loading | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-16 | Dead Code Elimination | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-17 | Minification | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-18 | Compression | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-19 | Polyfills | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-20 | Дубли библиотек | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-21 | Тяжёлые библиотеки | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-22 | Parsing/Compilation | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-23 | Initial JS | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-24 | Web Workers | **N/A** | [XOPT](#ev-xopt). Отдельные вычислительные JS workers не участвуют в текущем потоке. Имеющийся Service Worker проверяется отдельно. |
| REQ-19-25 | CSS Containment | **N/A** | [XOPT](#ev-xopt). Приём CSS применяется при подтверждённом узком месте layout и проверенной навигации. |
| REQ-19-26 | content-visibility | **N/A** | [XOPT](#ev-xopt). Приём CSS применяется при подтверждённом узком месте layout и проверенной навигации. |
| REQ-19-27 | DOM | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-28 | Layout Thrashing | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-29 | Forced Reflow | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-30 | Repaint | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-31 | Reflow | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-32 | Compositing | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-33 | Transform/Opacity | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-34 | GPU Layers | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-35 | will-change | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-36 | Blur | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-37 | Box Shadow | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-38 | Backdrop Filter | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-39 | Анимации | **NOT MEASURED** | [V](#ev-v) |
| REQ-19-40 | Virtual Scrolling | **N/A** | [XSMALL](#ev-xsmall) |
| REQ-19-41 | AVIF | **PARTIAL** | [UI](#ev-ui) |
| REQ-19-42 | WebP | **PARTIAL** | [UI](#ev-ui) |
| REQ-19-43 | Responsive Images | **PARTIAL** | [UI](#ev-ui) |
| REQ-19-44 | srcset | **PARTIAL** | [UI](#ev-ui) |
| REQ-19-45 | Lazy Loading изображений | **PARTIAL** | [UI](#ev-ui) |
| REQ-19-46 | LCP приоритет | **PARTIAL** | [UI](#ev-ui) |
| REQ-19-47 | Миниатюры | **PARTIAL** | [UI](#ev-ui) |
| REQ-19-48 | Размер изображений | **PARTIAL** | [UI](#ev-ui) |
| REQ-19-49 | Layout Shift | **PARTIAL** | [UI](#ev-ui) |
| REQ-19-50 | WOFF2 | **PARTIAL** | [UI](#ev-ui) |
| REQ-19-51 | Font Subsetting | **PARTIAL** | [UI](#ev-ui) |
| REQ-19-52 | Font Display | **PARTIAL** | [UI](#ev-ui) |
| REQ-19-53 | Начертания | **PARTIAL** | [UI](#ev-ui) |
| REQ-19-54 | Preload | **PARTIAL** | [UI](#ev-ui) |
| REQ-19-55 | Иконки | **PARTIAL** | [UI](#ev-ui) |

<a id="section-20"></a>

## 20. Память

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-20-01 | Memory Leaks | **NOT MEASURED** | [MEM](#ev-mem) |
| REQ-20-02 | Heap Growth | **NOT MEASURED** | [MEM](#ev-mem) |
| REQ-20-03 | Detached DOM Nodes | **NOT MEASURED** | [MEM](#ev-mem) |
| REQ-20-04 | Retained Objects | **NOT MEASURED** | [MEM](#ev-mem) |
| REQ-20-05 | Замыкания | **NOT MEASURED** | [MEM](#ev-mem) |
| REQ-20-06 | Event Listeners | **NOT MEASURED** | [MEM](#ev-mem) |
| REQ-20-07 | Таймеры | **NOT MEASURED** | [MEM](#ev-mem) |
| REQ-20-08 | AudioBuffer | **NOT MEASURED** | [MEM](#ev-mem) |
| REQ-20-09 | AudioNode | **NOT MEASURED** | [MEM](#ev-mem) |
| REQ-20-10 | Blob | **NOT MEASURED** | [MEM](#ev-mem) |
| REQ-20-11 | Декодированные изображения | **NOT MEASURED** | [MEM](#ev-mem) |
| REQ-20-12 | Бинарные данные | **NOT MEASURED** | [MEM](#ev-mem) |
| REQ-20-13 | ArrayBuffer | **NOT MEASURED** | [MEM](#ev-mem) |
| REQ-20-14 | GC | **NOT MEASURED** | [MEM](#ev-mem) |
| REQ-20-15 | Heap Snapshots | **NOT MEASURED** | [MEM](#ev-mem) |
| REQ-20-16 | Allocation Profiling | **NOT MEASURED** | [MEM](#ev-mem) |
| REQ-20-17 | Длительная стабильность | **NOT MEASURED** | [MEM](#ev-mem) |
| REQ-20-18 | Unbounded Collections | **PARTIAL** | [MEM](#ev-mem) |
| REQ-20-19 | Object URL | **PARTIAL** | [MEM](#ev-mem) |
| REQ-20-20 | Размер кеша | **PARTIAL** | [MEM](#ev-mem) |
| REQ-20-21 | История в памяти | **PARTIAL** | [MEM](#ev-mem) |
| REQ-20-22 | Неосвобождённые Web Workers | **N/A** | [XOPT](#ev-xopt). Отдельные вычислительные JS workers не участвуют в текущем потоке. Имеющийся Service Worker проверяется отдельно. |
| REQ-20-23 | Неосвобождённые WebSockets | **N/A** | [XWS](#ev-xws) |

<a id="section-21"></a>

## 21. Энергопотребление

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-21-01 | CPU | **NOT MEASURED** | [EN](#ev-en) |
| REQ-21-02 | GPU | **NOT MEASURED** | [EN](#ev-en) |
| REQ-21-03 | CPU Wakeups | **NOT MEASURED** | [EN](#ev-en) |
| REQ-21-04 | Фоновый рендеринг | **NOT MEASURED** | [EN](#ev-en) |
| REQ-21-05 | requestAnimationFrame | **NOT MEASURED** | [EN](#ev-en) |
| REQ-21-06 | Polling | **NOT MEASURED** | [EN](#ev-en) |
| REQ-21-07 | Фоновые запросы | **NOT MEASURED** | [EN](#ev-en) |
| REQ-21-08 | 60/90/120/144 Гц | **NOT MEASURED** | [EN](#ev-en) |
| REQ-21-09 | Сравнение с HTMLAudioElement | **NOT MEASURED** | [EN](#ev-en) |
| REQ-21-10 | Нативное декодирование | **PASS** | [P](#ev-p) |
| REQ-21-11 | Ненужный DSP | **PARTIAL** | [EN](#ev-en) |
| REQ-21-12 | Page Visibility | **PARTIAL** | [EN](#ev-en) |
| REQ-21-13 | Скрытые анимации | **PARTIAL** | [EN](#ev-en) |
| REQ-21-14 | Скрытые визуализаторы | **PARTIAL** | [EN](#ev-en) |
| REQ-21-15 | Частота прогресс-бара | **PARTIAL** | [EN](#ev-en) |
| REQ-21-16 | Адаптивная предзагрузка | **PARTIAL** | [EN](#ev-en) |
| REQ-21-17 | Reduced Motion | **PARTIAL** | [EN](#ev-en) |
| REQ-21-18 | Ресурсоёмкие эффекты | **PARTIAL** | [EN](#ev-en) |
| REQ-21-19 | Группировка аналитики | **N/A** | [XOPT](#ev-xopt). Выделенной аналитической интеграции в прослеженных потоках нет. Для будущего RUM требуется отдельная политика. |
| REQ-21-20 | Режим экономии энергии | **N/A** | [XOPT](#ev-xopt). Отдельная настройка условна, базовая фоновая экономичность входит в приёмку. |
| REQ-21-21 | Экономия трафика | **MISSING** | [EN](#ev-en) |

<a id="section-22"></a>

## 22. Поиск

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-22-01 | Полнотекстовый поиск | **MISSING** | [S](#ev-s) |
| REQ-22-02 | Fuzzy | **MISSING** | [S](#ev-s) |
| REQ-22-03 | Prefix Search | **MISSING** | [S](#ev-s) |
| REQ-22-04 | Autocomplete каталога | **MISSING** | [S](#ev-s) |
| REQ-22-05 | Typo Tolerance | **MISSING** | [S](#ev-s) |
| REQ-22-06 | Транслитерация | **MISSING** | [S](#ev-s) |
| REQ-22-07 | Исправление раскладки | **MISSING** | [S](#ev-s) |
| REQ-22-08 | Альтернативные названия | **MISSING** | [S](#ev-s) |
| REQ-22-09 | Индексация | **PARTIAL** | [S](#ev-s) |
| REQ-22-10 | Unicode Normalization | **PARTIAL** | [S](#ev-s) |
| REQ-22-11 | Case Folding | **PARTIAL** | [S](#ev-s) |
| REQ-22-12 | Ранжирование | **PARTIAL** | [S](#ev-s) |
| REQ-22-13 | Фильтрация | **PARTIAL** | [S](#ev-s) |
| REQ-22-14 | Сортировка | **PARTIAL** | [S](#ev-s) |
| REQ-22-15 | Pagination | **PARTIAL** | [S](#ev-s) |
| REQ-22-16 | Debounce | **PARTIAL** | [S](#ev-s) |
| REQ-22-17 | Отмена | **PARTIAL** | [S](#ev-s) |
| REQ-22-18 | Гонки результатов | **PARTIAL** | [S](#ev-s) |
| REQ-22-19 | Исключение недоступных результатов | **PARTIAL** | [S](#ev-s) |
| REQ-22-20 | Дедупликация артистов/альбомов/треков | **PARTIAL** | [S](#ev-s) |
| REQ-22-21 | Релизы и версии | **PARTIAL** | [S](#ev-s) |
| REQ-22-22 | Инкрементальная индексация | **N/A** | [XOPT](#ev-xopt). Существующий substring-поиск не ведёт отдельный полнотекстовый индекс. Применимость меняется при выборе поисковой модели. |
| REQ-22-23 | Синхронизация отдельного индекса | **N/A** | [XOPT](#ev-xopt). Существующий substring-поиск не ведёт отдельный полнотекстовый индекс. Применимость меняется при выборе поисковой модели. |
| REQ-22-24 | Большой каталог | **NOT MEASURED** | [S](#ev-s) |

<a id="section-23"></a>

## 23. PWA

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-23-01 | Manifest | **MISSING** | [C](#ev-c) |
| REQ-23-02 | IndexedDB | **MISSING** | [C](#ev-c) |
| REQ-23-03 | Offline Fallback | **MISSING** | [C](#ev-c) |
| REQ-23-04 | Service Worker | **PASS** | [C](#ev-c) |
| REQ-23-05 | Cache Storage | **PASS** | [C](#ev-c) |
| REQ-23-06 | LocalStorage | **PASS** | [C](#ev-c) |
| REQ-23-07 | SessionStorage | **PARTIAL** | [C](#ev-c) |
| REQ-23-08 | Storage Quotas | **PARTIAL** | [C](#ev-c) |
| REQ-23-09 | Storage Eviction | **PARTIAL** | [C](#ev-c) |
| REQ-23-10 | Версии локальных схем | **PARTIAL** | [C](#ev-c) |
| REQ-23-11 | Миграции локальных данных | **PARTIAL** | [C](#ev-c) |
| REQ-23-12 | Offline Mode | **PARTIAL** | [C](#ev-c) |
| REQ-23-13 | Обновление Service Worker | **PARTIAL** | [C](#ev-c) |
| REQ-23-14 | Устаревший кеш | **PARTIAL** | [C](#ev-c) |
| REQ-23-15 | Версии frontend | **PARTIAL** | [C](#ev-c) |
| REQ-23-16 | Безопасность локальных данных | **PARTIAL** | [C](#ev-c) |
| REQ-23-17 | Аккаунты | **PARTIAL** | [C](#ev-c) |
| REQ-23-18 | Очистка на выходе | **PARTIAL** | [C](#ev-c) |
| REQ-23-19 | Предел хранения | **PARTIAL** | [C](#ev-c) |
| REQ-23-20 | QuotaExceeded | **PARTIAL** | [C](#ev-c) |
| REQ-23-21 | Обновление без прерывания музыки | **PARTIAL** | [C](#ev-c) |
| REQ-23-22 | Persistent Storage | **N/A** | [XOPT](#ev-xopt). Применимость зависит от обязательности долговременного offline и поддерживаемых отложенных мутаций. |
| REQ-23-23 | Background Sync | **N/A** | [XOPT](#ev-xopt). Применимость зависит от обязательности долговременного offline и поддерживаемых отложенных мутаций. |

<a id="section-24"></a>

## 24. Синхронизация

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-24-01 | BroadcastChannel | **PASS** | [Q](#ev-q) |
| REQ-24-02 | Optimistic Locking | **PASS** | [Q](#ev-q) |
| REQ-24-03 | Atomic Updates | **PASS** | [Q](#ev-q) |
| REQ-24-04 | Версионирование сущностей | **PASS** | [Q](#ev-q) |
| REQ-24-05 | Синхронизация вкладок | **PARTIAL** | [Q](#ev-q) |
| REQ-24-06 | Повторное подключение | **PARTIAL** | [Q](#ev-q) |
| REQ-24-07 | Синхронизация устройств | **PARTIAL** | [Q](#ev-q) |
| REQ-24-08 | Пользовательские данные | **PARTIAL** | [Q](#ev-q) |
| REQ-24-09 | Очередь | **PARTIAL** | [Q](#ev-q) |
| REQ-24-10 | Позиция | **PARTIAL** | [Q](#ev-q) |
| REQ-24-11 | Конфликты | **PARTIAL** | [Q](#ev-q) |
| REQ-24-12 | Idempotency | **PARTIAL** | [Q](#ev-q) |
| REQ-24-13 | Дедупликация | **PARTIAL** | [Q](#ev-q) |
| REQ-24-14 | Порядок событий | **PARTIAL** | [Q](#ev-q) |
| REQ-24-15 | Lost Updates | **PARTIAL** | [Q](#ev-q) |
| REQ-24-16 | Double Submit | **PARTIAL** | [Q](#ev-q) |
| REQ-24-17 | Повтор запроса | **PARTIAL** | [Q](#ev-q) |
| REQ-24-18 | Устаревшие ответы | **PARTIAL** | [Q](#ev-q) |
| REQ-24-19 | После потери связи | **PARTIAL** | [Q](#ev-q) |
| REQ-24-20 | Одновременное редактирование плейлистов | **PARTIAL** | [Q](#ev-q) |
| REQ-24-21 | WebSocket | **N/A** | [XWS](#ev-xws) |
| REQ-24-22 | SSE | **N/A** | [XWS](#ev-xws) |
| REQ-24-23 | Heartbeat | **N/A** | [XWS](#ev-xws) |

<a id="section-25"></a>

## 25. UI/UX и доступность

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-25-01 | Responsive Design | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-02 | Mobile First | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-03 | Desktop UX | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-04 | Touch | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-05 | Клавиатура | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-06 | Семантика | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-07 | ARIA | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-08 | Focus Management | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-09 | Focus Trap | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-10 | Контраст | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-11 | Масштабирование | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-12 | Reduced Motion | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-13 | Разрешения | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-14 | Ультраширокие экраны | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-15 | High DPI | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-16 | Ориентация | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-17 | Safe Area | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-18 | Мобильная клавиатура | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-19 | Skeleton | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-20 | Empty | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-21 | Error | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-22 | Loading | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-23 | Offline | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-24 | Предотвращение удаления | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-25 | Позиция прокрутки | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-26 | Drag and Drop | **PARTIAL** | [UI](#ev-ui) |
| REQ-25-27 | WCAG 2.2 AA | **UNKNOWN** | [UI](#ev-ui) |
| REQ-25-28 | Screen Reader | **UNKNOWN** | [UI](#ev-ui) |
| REQ-25-29 | Undo | **N/A** | [XOPT](#ev-xopt). Требует согласованной отменяемой операции и политики модерации/удаления. |
| REQ-25-30 | Локализация | **PASS** | [UI](#ev-ui) |
| REQ-25-31 | Интернационализация | **PASS** | [UI](#ev-ui) |
| REQ-25-32 | Дизайн-система | **PASS** | [UI](#ev-ui) |
| REQ-25-33 | Design Tokens | **PASS** | [UI](#ev-ui) |
| REQ-25-34 | Консистентность компонентов | **PARTIAL** | [UI](#ev-ui) |

<a id="section-26"></a>

## 26. Надёжность

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-26-01 | Fault Tolerance | **PARTIAL** | [R](#ev-r) |
| REQ-26-02 | Graceful Degradation | **PARTIAL** | [R](#ev-r) |
| REQ-26-03 | Graceful Shutdown | **PARTIAL** | [R](#ev-r) |
| REQ-26-04 | Fault Isolation | **PARTIAL** | [R](#ev-r) |
| REQ-26-05 | Retry | **PARTIAL** | [R](#ev-r) |
| REQ-26-06 | Exponential Backoff | **PARTIAL** | [R](#ev-r) |
| REQ-26-07 | Jitter | **PARTIAL** | [R](#ev-r) |
| REQ-26-08 | Timeout Policies | **PARTIAL** | [R](#ev-r) |
| REQ-26-09 | Fallback | **PARTIAL** | [R](#ev-r) |
| REQ-26-10 | Backpressure | **PARTIAL** | [R](#ev-r) |
| REQ-26-11 | Load Shedding | **PARTIAL** | [R](#ev-r) |
| REQ-26-12 | Data Consistency | **PARTIAL** | [R](#ev-r) |
| REQ-26-13 | Eventual Consistency | **PARTIAL** | [R](#ev-r) |
| REQ-26-14 | Каскадные отказы | **PARTIAL** | [R](#ev-r) |
| REQ-26-15 | Независимость воспроизведения | **PARTIAL** | [R](#ev-r) |
| REQ-26-16 | High Availability | **MISSING** | [R](#ev-r) |
| REQ-26-17 | Failover | **MISSING** | [R](#ev-r) |
| REQ-26-18 | Redundancy | **MISSING** | [R](#ev-r) |
| REQ-26-19 | Circuit Breaker | **N/A** | [XOPT](#ev-xopt). Отдельный автомат нужен при наблюдаемой каскадной деградации. Уже есть deadlines. |
| REQ-26-20 | Bulkhead как отдельный паттерн | **N/A** | [XOPT](#ev-xopt). Есть отдельные ограничения тяжёлых операций, дополнительная изоляция при измеренном каскадном отказе. |
| REQ-26-21 | DLQ отдельной системой | **N/A** | [XOPT](#ev-xopt). Терминальные результаты записываются в журнал операции. Отдельная очередь зависит от SLA оператора и роста. |
| REQ-26-22 | Health Checks | **PASS** | [H](#ev-h) |
| REQ-26-23 | Readiness | **PASS** | [H](#ev-h) |
| REQ-26-24 | Liveness | **PASS** | [H](#ev-h) |
| REQ-26-25 | Automatic Restart в Compose | **PASS** | [EDGE](#ev-edge) |
| REQ-26-26 | Disaster Recovery | **UNKNOWN** | [R](#ev-r) |
| REQ-26-27 | Восстановление после аварий | **UNKNOWN** | [R](#ev-r) |
| REQ-26-28 | Отсутствие потери подтверждённых данных | **UNKNOWN** | [R](#ev-r) |

<a id="section-27"></a>

## 27. Масштабируемость

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-27-01 | Horizontal Scaling | **RISK** | [R](#ev-r) |
| REQ-27-02 | Stateless Backend | **RISK** | [R](#ev-r) |
| REQ-27-03 | Сессии между репликами | **RISK** | [R](#ev-r) |
| REQ-27-04 | Общий файловый доступ | **RISK** | [R](#ev-r) |
| REQ-27-05 | Vertical Scaling | **NOT MEASURED** | [K](#ev-k) |
| REQ-27-06 | Capacity Planning | **NOT MEASURED** | [K](#ev-k) |
| REQ-27-07 | Максимальная пропускная способность | **NOT MEASURED** | [K](#ev-k) |
| REQ-27-08 | Лимиты инфраструктуры | **NOT MEASURED** | [K](#ev-k) |
| REQ-27-09 | Профиль 10/100/1000/10000/100000 пользователей | **NOT MEASURED** | [K](#ev-k) |
| REQ-27-10 | Каталог 1000/100000/1000000 | **NOT MEASURED** | [K](#ev-k) |
| REQ-27-11 | Плейлист 100/1000/10000/100000 | **NOT MEASURED** | [K](#ev-k) |
| REQ-27-12 | История до миллионов | **NOT MEASURED** | [K](#ev-k) |
| REQ-27-13 | Длительность 1/8/24/72 ч | **NOT MEASURED** | [K](#ev-k) |
| REQ-27-14 | Load Balancing | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-27-15 | CDN | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-27-16 | Edge Delivery | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-27-17 | Connection Pooling | **PARTIAL** | [R](#ev-r) |
| REQ-27-18 | Background Processing | **PARTIAL** | [R](#ev-r) |
| REQ-27-19 | Message Queues | **PARTIAL** | [R](#ev-r) |
| REQ-27-20 | Асинхронная тяжёлая обработка | **PARTIAL** | [R](#ev-r) |
| REQ-27-21 | MongoDB масштабирование | **PARTIAL** | [R](#ev-r) |
| REQ-27-22 | Масштаб хранилища | **PARTIAL** | [R](#ev-r) |
| REQ-27-23 | Поиск | **PARTIAL** | [R](#ev-r) |
| REQ-27-24 | Single Points of Failure | **PARTIAL** | [R](#ev-r) |
| REQ-27-25 | Независимое масштабирование обработки аудио | **MISSING** | [R](#ev-r) |
| REQ-27-26 | Distributed Caching | **N/A** | [XOPT](#ev-xopt). Потребность определяется числом реплик и требованиями к согласованности общего кеша. |
| REQ-27-27 | Event-Driven выделенная архитектура | **N/A** | [XOPT](#ev-xopt). Существующий outbox закрывает обмен тегами, выделенный брокер рассматривается по потребности. |
| REQ-27-28 | Autoscaling | **N/A** | [XOPT](#ev-xopt). Решение зависит от реального пула реплик, SLO и пикового профиля. |
| REQ-27-29 | Масштабирование WebSocket | **N/A** | [XWS](#ev-xws) |

<a id="section-28"></a>

## 28. Наблюдаемость

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-28-01 | Structured Logging | **PARTIAL** | [O](#ev-o) |
| REQ-28-02 | Request ID | **PARTIAL** | [O](#ev-o) |
| REQ-28-03 | Correlation ID | **PARTIAL** | [O](#ev-o) |
| REQ-28-04 | Sensitive Data Redaction | **PARTIAL** | [O](#ev-o) |
| REQ-28-05 | Centralized Logging | **MISSING** | [O](#ev-o) |
| REQ-28-06 | Metrics | **MISSING** | [O](#ev-o) |
| REQ-28-07 | Distributed Tracing | **MISSING** | [O](#ev-o) |
| REQ-28-08 | OpenTelemetry | **MISSING** | [O](#ev-o) |
| REQ-28-09 | Error Tracking | **MISSING** | [O](#ev-o) |
| REQ-28-10 | RUM | **MISSING** | [O](#ev-o) |
| REQ-28-11 | Synthetic Monitoring | **MISSING** | [O](#ev-o) |
| REQ-28-12 | Profiling | **MISSING** | [O](#ev-o) |
| REQ-28-13 | Alerting | **MISSING** | [O](#ev-o) |
| REQ-28-14 | Dashboards | **MISSING** | [O](#ev-o) |
| REQ-28-15 | Log Rotation | **MISSING** | [O](#ev-o) |
| REQ-28-16 | Data Retention | **MISSING** | [O](#ev-o) |
| REQ-28-17 | Security Audit Logs | **MISSING** | [O](#ev-o) |
| REQ-28-18 | CPU | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-19 | RAM | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-20 | Heap | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-21 | Event Loop Lag | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-22 | GC | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-23 | Network Throughput | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-24 | Disk Usage | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-25 | Disk IOPS | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-26 | RPS | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-27 | Latency p50/p95/p99 | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-28 | Error Rate | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-29 | Mongo Query Latency | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-30 | Mongo Connections | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-31 | Cache Hit Ratio | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-32 | Queue Length | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-33 | Active Sessions | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-34 | Concurrent Listeners | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-35 | Playback Start | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-36 | Playback Failure | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-37 | Rebuffering | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-38 | Seek Latency | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-39 | Transition Gap | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-40 | Decode Errors | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-41 | CDN Hit Ratio | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-42 | Wasted Prefetch Bytes | **NOT MEASURED** | [O](#ev-o) |
| REQ-28-43 | Стоимость listener-hour | **NOT MEASURED** | [O](#ev-o) |

<a id="section-29"></a>

## 29. Инфраструктура

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-29-01 | Разделение окружений | **PARTIAL** | [EDGE](#ev-edge) |
| REQ-29-02 | Environment Validation | **PARTIAL** | [EDGE](#ev-edge) |
| REQ-29-03 | Secret Management | **PARTIAL** | [EDGE](#ev-edge) |
| REQ-29-04 | IaC | **PARTIAL** | [EDGE](#ev-edge) |
| REQ-29-05 | Reproducible Builds | **PARTIAL** | [EDGE](#ev-edge) |
| REQ-29-06 | Immutable Infrastructure | **PARTIAL** | [EDGE](#ev-edge) |
| REQ-29-07 | Минимальные runtime-образы | **PARTIAL** | [EDGE](#ev-edge) |
| REQ-29-08 | Network Isolation | **PARTIAL** | [EDGE](#ev-edge) |
| REQ-29-09 | Закрытые внутренние порты | **PARTIAL** | [EDGE](#ev-edge) |
| REQ-29-10 | Debug Mode | **PARTIAL** | [EDGE](#ev-edge) |
| REQ-29-11 | Graceful Shutdown | **PARTIAL** | [EDGE](#ev-edge) |
| REQ-29-12 | Environment Variables | **PASS** | [EDGE](#ev-edge) |
| REQ-29-13 | Docker | **PASS** | [EDGE](#ev-edge) |
| REQ-29-14 | Multi-Stage Build | **PASS** | [EDGE](#ev-edge) |
| REQ-29-15 | Непривилегированный пользователь | **PASS** | [EDGE](#ev-edge) |
| REQ-29-16 | Production Build | **PASS** | [EDGE](#ev-edge) |
| REQ-29-17 | Read-only Filesystem | **MISSING** | [EDGE](#ev-edge) |
| REQ-29-18 | CPU Limits | **MISSING** | [EDGE](#ev-edge) |
| REQ-29-19 | Memory Limits | **MISSING** | [EDGE](#ev-edge) |
| REQ-29-20 | PID Limits | **MISSING** | [EDGE](#ev-edge) |
| REQ-29-21 | Reverse Proxy в поставке | **MISSING** | [EDGE](#ev-edge) |
| REQ-29-22 | Ротация логов | **MISSING** | [EDGE](#ev-edge) |
| REQ-29-23 | Дисковый контроль | **MISSING** | [EDGE](#ev-edge) |
| REQ-29-24 | Container Isolation | **PARTIAL** | [EDGE](#ev-edge) |
| REQ-29-25 | Firewall | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-29-26 | WAF | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-29-27 | DDoS Protection | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-29-28 | TLS Termination | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-29-29 | Доступ к production | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-29-30 | Сертификаты | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-29-31 | Настройка ОС | **UNKNOWN** | [EDGE](#ev-edge) |
| REQ-29-32 | Zero Downtime | **UNKNOWN** | [EDGE](#ev-edge) |

<a id="section-30"></a>

## 30. CI/CD

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-30-01 | Проверка форматирования | **MISSING** | [CI](#ev-ci) |
| REQ-30-02 | Dependency Scanning в CI | **MISSING** | [CI](#ev-ci) |
| REQ-30-03 | Secret Scanning | **MISSING** | [CI](#ev-ci) |
| REQ-30-04 | SAST security gate | **MISSING** | [CI](#ev-ci) |
| REQ-30-05 | SCA в CI | **MISSING** | [CI](#ev-ci) |
| REQ-30-06 | Container Scanning | **MISSING** | [CI](#ev-ci) |
| REQ-30-07 | SBOM | **MISSING** | [CI](#ev-ci) |
| REQ-30-08 | Проверка устаревших пакетов | **MISSING** | [CI](#ev-ci) |
| REQ-30-09 | Проверка неподдерживаемых пакетов | **MISSING** | [CI](#ev-ci) |
| REQ-30-10 | Проверка транзитивных зависимостей в CI | **MISSING** | [CI](#ev-ci) |
| REQ-30-11 | Лицензии | **MISSING** | [CI](#ev-ci) |
| REQ-30-12 | Artifact Signing | **MISSING** | [CI](#ev-ci) |
| REQ-30-13 | Build Provenance | **MISSING** | [CI](#ev-ci) |
| REQ-30-14 | Lint | **PASS** | [CI](#ev-ci) |
| REQ-30-15 | Type Checking | **PASS** | [CI](#ev-ci) |
| REQ-30-16 | Unit | **PASS** | [CI](#ev-ci) |
| REQ-30-17 | Integration | **PASS** | [CI](#ev-ci) |
| REQ-30-18 | E2E | **PASS** | [CI](#ev-ci) |
| REQ-30-19 | Production Build | **PASS** | [CI](#ev-ci) |
| REQ-30-20 | Lockfile | **PASS** | [CI](#ev-ci) |
| REQ-30-21 | Целостность lock | **PASS** | [CI](#ev-ci) |
| REQ-30-22 | Release Versioning | **PASS** | [CI](#ev-ci) |
| REQ-30-23 | Lifecycle Scripts | **PARTIAL** | [CI](#ev-ci) |
| REQ-30-24 | Минимальные права | **PARTIAL** | [CI](#ev-ci) |
| REQ-30-25 | Production секреты | **PARTIAL** | [CI](#ev-ci) |
| REQ-30-26 | Changelog | **PARTIAL** | [CI](#ev-ci) |
| REQ-30-27 | Rollback | **PARTIAL** | [CI](#ev-ci) |
| REQ-30-28 | Feature Flags | **PARTIAL** | [CI](#ev-ci) |
| REQ-30-29 | Branch Protection | **UNKNOWN** | [CI](#ev-ci) |
| REQ-30-30 | DAST в изолированном окружении | **MISSING** | [CI](#ev-ci). В workflow нет такого задания. Приёмка ASVS учитывает отдельно утверждённые проверки. |
| REQ-30-31 | Canary | **N/A** | [XOPT](#ev-xopt). Стратегию частичного выпуска или двух окружений выбирают по совместимости схемы, размеру аудитории и допустимому простою. |
| REQ-30-32 | Blue-Green | **N/A** | [XOPT](#ev-xopt). Стратегию частичного выпуска или двух окружений выбирают по совместимости схемы, размеру аудитории и допустимому простою. |

<a id="section-31"></a>

## 31. Backup и восстановление

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-31-01 | Backup Strategy | **PARTIAL** | [DR](#ev-dr) |
| REQ-31-02 | Резервирование MongoDB | **PARTIAL** | [DR](#ev-dr) |
| REQ-31-03 | Full Backups | **PARTIAL** | [DR](#ev-dr) |
| REQ-31-04 | 3-2-1 | **UNKNOWN** | [DR](#ev-dr) |
| REQ-31-05 | Immutable | **UNKNOWN** | [DR](#ev-dr) |
| REQ-31-06 | Offsite | **UNKNOWN** | [DR](#ev-dr) |
| REQ-31-07 | Encrypted | **UNKNOWN** | [DR](#ev-dr) |
| REQ-31-08 | Automated | **UNKNOWN** | [DR](#ev-dr) |
| REQ-31-09 | Incremental | **UNKNOWN** | [DR](#ev-dr) |
| REQ-31-10 | PITR | **UNKNOWN** | [DR](#ev-dr) |
| REQ-31-11 | Резервирование аудио | **UNKNOWN** | [DR](#ev-dr) |
| REQ-31-12 | Конфигурация | **UNKNOWN** | [DR](#ev-dr) |
| REQ-31-13 | Ключи | **UNKNOWN** | [DR](#ev-dr) |
| REQ-31-14 | Целостность | **UNKNOWN** | [DR](#ev-dr) |
| REQ-31-15 | Retention | **UNKNOWN** | [DR](#ev-dr) |
| REQ-31-16 | Защита удаления | **UNKNOWN** | [DR](#ev-dr) |
| REQ-31-17 | Восстановление | **UNKNOWN** | [DR](#ev-dr) |
| REQ-31-18 | DRP | **UNKNOWN** | [DR](#ev-dr) |
| REQ-31-19 | Полная потеря сервера | **UNKNOWN** | [DR](#ev-dr) |
| REQ-31-20 | RPO | **NOT MEASURED** | [DR](#ev-dr) |
| REQ-31-21 | RTO | **NOT MEASURED** | [DR](#ev-dr) |

<a id="section-32"></a>

## 32. Приватность и права

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-32-01 | Data Minimization | **PARTIAL** | [PR](#ev-pr) |
| REQ-32-02 | Data Classification | **PARTIAL** | [PR](#ev-pr) |
| REQ-32-03 | Privacy by Design | **PARTIAL** | [PR](#ev-pr) |
| REQ-32-04 | Privacy by Default | **PARTIAL** | [PR](#ev-pr) |
| REQ-32-05 | Приватность профиля | **PARTIAL** | [PR](#ev-pr) |
| REQ-32-06 | История | **PARTIAL** | [PR](#ev-pr) |
| REQ-32-07 | Плейлисты | **PARTIAL** | [PR](#ev-pr) |
| REQ-32-08 | Жалобы | **PARTIAL** | [PR](#ev-pr) |
| REQ-32-09 | Снятие контента | **PARTIAL** | [PR](#ev-pr) |
| REQ-32-10 | Data Retention | **MISSING** | [PR](#ev-pr) |
| REQ-32-11 | Data Export | **MISSING** | [PR](#ev-pr) |
| REQ-32-12 | Account Deletion | **MISSING** | [PR](#ev-pr) |
| REQ-32-13 | Data Deletion | **MISSING** | [PR](#ev-pr) |
| REQ-32-14 | Portability | **MISSING** | [PR](#ev-pr) |
| REQ-32-15 | Consent Management | **MISSING** | [PR](#ev-pr) |
| REQ-32-16 | Cookie Policy | **MISSING** | [PR](#ev-pr) |
| REQ-32-17 | Privacy Policy | **MISSING** | [PR](#ev-pr) |
| REQ-32-18 | Terms of Service | **MISSING** | [PR](#ev-pr) |
| REQ-32-19 | Приватный режим | **MISSING** | [PR](#ev-pr) |
| REQ-32-20 | Отключение персонализации | **MISSING** | [PR](#ev-pr) |
| REQ-32-21 | Удаление из кешей/индексов | **MISSING** | [PR](#ev-pr) |
| REQ-32-22 | Регламент утечек | **MISSING** | [PR](#ev-pr) |
| REQ-32-23 | Территориальные ограничения | **MISSING** | [PR](#ev-pr) |
| REQ-32-24 | Сроки лицензий | **MISSING** | [PR](#ev-pr) |
| REQ-32-25 | Применимое право | **UNKNOWN** | [PR](#ev-pr) |
| REQ-32-26 | Права на аудио | **UNKNOWN** | [PR](#ev-pr) |
| REQ-32-27 | Права на обложки | **UNKNOWN** | [PR](#ev-pr) |
| REQ-32-28 | Права на тексты | **UNKNOWN** | [PR](#ev-pr) |
| REQ-32-29 | Анонимизация аналитики | **N/A** | [XOPT](#ev-xopt). Выделенной аналитической интеграции в прослеженных потоках нет. Для будущего RUM требуется отдельная политика. |
| REQ-32-30 | Сторонняя аналитика | **N/A** | [XOPT](#ev-xopt). Выделенной аналитической интеграции в прослеженных потоках нет. Для будущего RUM требуется отдельная политика. |
| REQ-32-31 | Платежи | **N/A** | [XPAY](#ev-xpay) |
| REQ-32-32 | Токенизация | **N/A** | [XPAY](#ev-xpay) |
| REQ-32-33 | Платёжные webhooks | **N/A** | [XPAY](#ev-xpay) |
| REQ-32-34 | Идемпотентность платежей | **N/A** | [XPAY](#ev-xpay) |
| REQ-32-35 | Возвраты | **N/A** | [XPAY](#ev-xpay) |
| REQ-32-36 | Права по подписке | **N/A** | [XPAY](#ev-xpay) |

<a id="section-33"></a>

## 33. Тестирование

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-33-01 | Unit | **PASS** | [QA](#ev-qa) |
| REQ-33-02 | Integration | **PASS** | [QA](#ev-qa) |
| REQ-33-03 | Regression | **PASS** | [QA](#ev-qa) |
| REQ-33-04 | Contract | **PASS** | [QA](#ev-qa) |
| REQ-33-05 | Boundary | **PASS** | [QA](#ev-qa) |
| REQ-33-06 | Negative | **PASS** | [QA](#ev-qa) |
| REQ-33-07 | E2E | **PARTIAL** | [QA](#ev-qa) |
| REQ-33-08 | Security Regression | **PARTIAL** | [QA](#ev-qa) |
| REQ-33-09 | Offline Testing | **PARTIAL** | [QA](#ev-qa) |
| REQ-33-10 | Recovery Testing | **PARTIAL** | [QA](#ev-qa) |
| REQ-33-11 | Chromium | **PARTIAL** | [QA](#ev-qa) |
| REQ-33-12 | Истечение токенов | **PARTIAL** | [QA](#ev-qa) |
| REQ-33-13 | Несколько вкладок | **PARTIAL** | [QA](#ev-qa) |
| REQ-33-14 | Недоступность MongoDB | **PARTIAL** | [QA](#ev-qa) |
| REQ-33-15 | Недоступность хранилища | **PARTIAL** | [QA](#ev-qa) |
| REQ-33-16 | Повреждённые аудио | **PARTIAL** | [QA](#ev-qa) |
| REQ-33-17 | Property-Based | **MISSING** | [QA](#ev-qa) |
| REQ-33-18 | Load | **MISSING** | [QA](#ev-qa) |
| REQ-33-19 | Stress | **MISSING** | [QA](#ev-qa) |
| REQ-33-20 | Spike | **MISSING** | [QA](#ev-qa) |
| REQ-33-21 | Soak | **MISSING** | [QA](#ev-qa) |
| REQ-33-22 | Performance | **MISSING** | [QA](#ev-qa) |
| REQ-33-23 | Memory Leak | **MISSING** | [QA](#ev-qa) |
| REQ-33-24 | Accessibility полный | **MISSING** | [QA](#ev-qa) |
| REQ-33-25 | Visual Regression screenshots | **MISSING** | [QA](#ev-qa) |
| REQ-33-26 | Cross-Browser матрица | **MISSING** | [QA](#ev-qa) |
| REQ-33-27 | Audio Quality | **MISSING** | [QA](#ev-qa) |
| REQ-33-28 | Mutation Testing | **N/A** | [XOPT](#ev-xopt). Применимость зависит от незакрытых регрессий в критических ветвях. |
| REQ-33-29 | Chaos Testing | **N/A** | [XOPT](#ev-xopt). Сначала воспроизводимые offline/restore и failover на изолированной копии. |
| REQ-33-30 | Chrome | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-31 | Firefox | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-32 | Firefox ESR | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-33 | Edge | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-34 | Safari | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-35 | Brave | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-36 | Chrome Android | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-37 | Safari iOS | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-38 | Firefox Android | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-39 | Windows | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-40 | Linux целевая установка | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-41 | macOS | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-42 | Android | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-43 | iOS | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-44 | Медленная сеть | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-45 | Высокая задержка | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-46 | Потери пакетов | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-47 | Полный offline | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-48 | Смена сети | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-49 | Недостаток RAM | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-50 | Полный диск | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-51 | Полная браузерная квота | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-52 | Отключённые Cookies | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-53 | Ограничения браузера | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-54 | Несколько устройств | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-55 | Перезапуск backend | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-56 | Недоступность CDN | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-57 | Непрерывное 24–72 ч | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-58 | Тысячи треков | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-59 | Тысячи перемоток | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-60 | Блокировка экрана | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-61 | Bluetooth | **UNKNOWN** | [QA](#ev-qa) |
| REQ-33-62 | Истечение подписанных URL | **N/A** | [XMEDIA](#ev-xmedia) |

<a id="section-34"></a>

## 34. Экономика

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-34-01 | Инфраструктура | **NOT MEASURED** | [K](#ev-k) |
| REQ-34-02 | Исходящий трафик | **NOT MEASURED** | [K](#ev-k) |
| REQ-34-03 | Хранение аудио | **NOT MEASURED** | [K](#ev-k) |
| REQ-34-04 | CDN | **NOT MEASURED** | [K](#ev-k) |
| REQ-34-05 | MongoDB | **NOT MEASURED** | [K](#ev-k) |
| REQ-34-06 | Резервные копии | **NOT MEASURED** | [K](#ev-k) |
| REQ-34-07 | Транскодирование | **NOT MEASURED** | [K](#ev-k) |
| REQ-34-08 | Дополнительные сервисы | **NOT MEASURED** | [K](#ev-k) |
| REQ-34-09 | Стоимость активного пользователя | **NOT MEASURED** | [K](#ev-k) |
| REQ-34-10 | Стоимость часа | **NOT MEASURED** | [K](#ev-k) |
| REQ-34-11 | Дедупликация файлов | **PASS** | [I](#ev-i) |
| REQ-34-12 | Разные качества | **N/A** | [XOPT](#ev-xopt). Текущая публикация выдаёт один совместимый профиль MP3. |
| REQ-34-13 | Transcoding on Demand | **N/A** | [XOPT](#ev-xopt). Текущая публикация выдаёт один совместимый профиль MP3. |
| REQ-34-14 | Cold Storage | **N/A** | [XOPT](#ev-xopt). Зависит от утверждённых сроков архивов и восстановительной ёмкости. |
| REQ-34-15 | Оптимизация аналитических событий | **N/A** | [XOPT](#ev-xopt). Выделенной аналитической интеграции в прослеженных потоках нет. Для будущего RUM требуется отдельная политика. |
| REQ-34-16 | Количество запросов | **PARTIAL** | [K](#ev-k) |
| REQ-34-17 | Объём логов | **PARTIAL** | [K](#ev-k) |
| REQ-34-18 | Рост расходов | **PARTIAL** | [K](#ev-k) |
| REQ-34-19 | Vendor Lock-in | **PARTIAL** | [K](#ev-k) |
| REQ-34-20 | Бюджетные лимиты | **UNKNOWN** | [K](#ev-k) |
| REQ-34-21 | Самостоятельное развёртывание | **PASS** | [EDGE](#ev-edge) |

<a id="section-35"></a>

## 35. Целевые метрики

| ID | Требование | Статус | Основание |
|---|---|---|---|
| REQ-35-01 | Availability 99,95% | **NOT MEASURED** | [V](#ev-v) |
| REQ-35-02 | Playback Availability 99,99% | **NOT MEASURED** | [V](#ev-v) |
| REQ-35-03 | API p95 150 мс | **NOT MEASURED** | [V](#ev-v) |
| REQ-35-04 | API p99 500 мс | **NOT MEASURED** | [V](#ev-v) |
| REQ-35-05 | Search p95 200 мс | **NOT MEASURED** | [V](#ev-v) |
| REQ-35-06 | LCP 2,5 с | **NOT MEASURED** | [V](#ev-v) |
| REQ-35-07 | INP 200 мс | **NOT MEASURED** | [V](#ev-v) |
| REQ-35-08 | CLS 0,1 | **NOT MEASURED** | [V](#ev-v) |
| REQ-35-09 | Playback Start p95 1 с | **NOT MEASURED** | [V](#ev-v) |
| REQ-35-10 | Предзагруженный p95 200 мс | **NOT MEASURED** | [V](#ev-v) |
| REQ-35-11 | Seek p95 500 мс | **NOT MEASURED** | [V](#ev-v) |
| REQ-35-12 | Rebuffering менее 0,5% | **NOT MEASURED** | [V](#ev-v) |
| REQ-35-13 | API 5xx менее 0,1% | **NOT MEASURED** | [V](#ev-v) |
| REQ-35-14 | Initial JS Brotli 200 КБ | **NOT MEASURED** | [V](#ev-v) |
| REQ-35-15 | Initial CSS Brotli 50 КБ | **NOT MEASURED** | [V](#ev-v) |
| REQ-35-16 | Память 8 ч ≤10% | **NOT MEASURED** | [V](#ev-v) |
| REQ-35-17 | RPO ≤5 мин | **NOT MEASURED** | [V](#ev-v) |
| REQ-35-18 | RTO ≤30 мин | **NOT MEASURED** | [V](#ev-v) |
| REQ-35-19 | Critical Security Issues 0 | **RISK** | [B02](#ev-b02) |
| REQ-35-20 | High Security Issues 0 | **RISK** | [B02](#ev-b02) |

## Основания

Условия применимости и границы доказательства для каждой группы. Для RISK и PARTIAL карточка описывает проверку и условия закрытия.

<a id="ev-a"></a>

### A

Границы модулей видны по импортам Nest и App Router. Полный контроль циклов и зависимостей оценивается по графу собственных статических импортов. [server/src/app.module.ts:23](../../server/src/app.module.ts#L23) · [client/app/(main)/layout.tsx:15](../../client/app/%28main%29/layout.tsx#L15)

<a id="ev-t"></a>

### T

Сопоставлены tsconfig, линтеры и выполненные статические проверки. Правила без отдельного порога или анализа достижимости требуют проверки по репозиторию. [client/tsconfig.json:1](../../client/tsconfig.json#L1) · [server/tsconfig.json:1](../../server/tsconfig.json#L1) · [client/eslint.config.mjs:1](../../client/eslint.config.mjs#L1) · [server/.oxlintrc.json:1](../../server/.oxlintrc.json#L1)

<a id="ev-g"></a>

### G

Запросы ограничивают выдачу и часто используют проекции, `lean` и пакетное разрешение. Полный объём работы представлен в алгоритмическом разборе. [server/src/track/track.service.ts:386](../../server/src/track/track.service.ts#L386) · [server/src/track/track-read.service.ts:17](../../server/src/track/track-read.service.ts#L17) · [server/src/home/home.service.ts:89](../../server/src/home/home.service.ts#L89)

<a id="ev-e"></a>

### E

Измерение на синтетической коллекции охватывает несколько форм запросов. Полная выборка по всем формам, стадиям и распределениям ещё требует стенда. [server/src/track/track.service.ts:615](../../server/src/track/track.service.ts#L615) · [server/src/track/schemas/track.schema.ts:93](../../server/src/track/schemas/track.schema.ts#L93)

<a id="ev-sec"></a>

### SEC

Защитные границы включают DTO, ограничения файлов, проверки сессии и доступа. Сквозная приёмка ASVS L2 и внешняя конфигурация требуют стенда. [server/src/main.ts:20](../../server/src/main.ts#L20) · [server/src/auth/session.guard.ts:1](../../server/src/auth/session.guard.ts#L1) · [server/src/common/api-error.filter.ts:1](../../server/src/common/api-error.filter.ts#L1)

<a id="ev-edge"></a>

### EDGE

Репозиторий поставляет локальный Compose и контейнеры, итог зависит от публичного ingress и площадки. PASS относится к явно видимому свойству поставки. [deploy/compose.yml:2](../../deploy/compose.yml#L2) · [deploy/Dockerfile.api:1](../../deploy/Dockerfile.api#L1) · [deploy/Dockerfile.client:1](../../deploy/Dockerfile.client#L1) · [client/next.config.ts:3](../../client/next.config.ts#L3)

<a id="ev-sess"></a>

### SESS

Непрозрачная отзывная сессия хранится в Mongo, BFF ставит cookie с флагами, а API принимает Bearer в своём контуре. [server/src/auth/session.service.ts:131](../../server/src/auth/session.service.ts#L131) · [server/src/auth/permission.service.ts:1](../../server/src/auth/permission.service.ts#L1) · [client/lib/server/session.ts:5](../../client/lib/server/session.ts#L5)

<a id="ev-cs"></a>

### CS

Предусловия мутаций реализованы в BFF, возврат проверяется локальным маршрутом. [client/lib/server/csrf.ts:4](../../client/lib/server/csrf.ts#L4) · [client/features/auth/return-path.test.ts:1](../../client/features/auth/return-path.test.ts#L1) · [client/lib/server/session-boundary.test.ts:1](../../client/lib/server/session-boundary.test.ts#L1)

<a id="ev-cr"></a>

### CR

Примитивы Node и реализация scrypt просмотрены как инженерное применение. Эксплуатационная стоимость требует проверки целевого железа. [server/src/auth/password.service.ts:1](../../server/src/auth/password.service.ts#L1) · [server/src/auth/session.service.ts:131](../../server/src/auth/session.service.ts#L131) · [server/src/auth/boundary-throttler.guard.ts:12](../../server/src/auth/boundary-throttler.guard.ts#L12) · [server/src/file/audio-fingerprint.service.ts:168](../../server/src/file/audio-fingerprint.service.ts#L168)

<a id="ev-f"></a>

### F

В API есть DTO, ограничения и транспортный адаптер. Различия политик, ошибки границы и время выполнения оцениваются по конкретным путям. [server/src/main.ts:11](../../server/src/main.ts#L11) · [server/src/common/body-parsers.ts:1](../../server/src/common/body-parsers.ts#L1) · [client/lib/server/backend.ts:60](../../client/lib/server/backend.ts#L60) · [server/openapi.json:1](../../server/openapi.json#L1)

<a id="ev-n"></a>

### N

Используется App Router, серверный layout, BFF и кешируемые публичные функции. Структура маршрутов подтверждена производственной сборкой снимка. [client/next.config.ts:3](../../client/next.config.ts#L3) · [client/app/(main)/layout.tsx:15](../../client/app/%28main%29/layout.tsx#L15) · [client/lib/server/session.ts:1](../../client/lib/server/session.ts#L1) · [client/app/api/tracks/route.ts:1](../../client/app/api/tracks/route.ts#L1)

<a id="ev-c"></a>

### C

Кеш Next, локальный lookup cache, Cache Storage, состояние React и браузерные хранилища имеют разные правила. Общая политика отзыва и ёмкости требует проверки. [client/lib/server/home-public.ts:10](../../client/lib/server/home-public.ts#L10) · [client/public/audio-cache-worker.js:5](../../client/public/audio-cache-worker.js#L5) · [server/src/metadata/lookup-cache.ts:1](../../server/src/metadata/lookup-cache.ts#L1) · [client/features/queue/guestAdapter.ts:57](../../client/features/queue/guestAdapter.ts#L57)

<a id="ev-h"></a>

### H

Существуют отдельные live и ready. Проверка готовности требует primary, индексы и миграции. [server/src/health/health.controller.ts:25](../../server/src/health/health.controller.ts#L25) · [server/test/tracks.pagination.e2e-spec.ts:125](../../server/test/tracks.pagination.e2e-spec.ts#L125)

<a id="ev-d"></a>

### D

Есть Mongoose schema, индексы и миграции. Опции подключения, реальные права, планы и DDL оцениваются дополнительно. [server/src/app.module.ts:36](../../server/src/app.module.ts#L36) · [server/src/track/schemas/track.schema.ts:92](../../server/src/track/schemas/track.schema.ts#L92) · [server/src/scripts/migrations/registry.ts:1](../../server/src/scripts/migrations/registry.ts#L1) · [server/src/account/listen.schema.ts:13](../../server/src/account/listen.schema.ts#L13)

<a id="ev-p"></a>

### P

HTML audio живёт в layout, React координирует транспорт, состояния и слушателей. Пограничное браузерное поведение требует сценарных проверок. [client/app/(main)/layout.tsx:20](../../client/app/%28main%29/layout.tsx#L20) · [client/features/player/PlayerProvider.tsx:115](../../client/features/player/PlayerProvider.tsx#L115) · [client/features/player/PlayerProvider.tsx:345](../../client/features/player/PlayerProvider.tsx#L345)

<a id="ev-q"></a>

### Q

Есть ревизии и пакетный resolve, лимит очереди, локальная синхронизация и атомарные операции. Сценарий первичной ревизии требует исправления по AUDIT-001. [server/src/queue/queue.service.ts:25](../../server/src/queue/queue.service.ts#L25) · [server/src/playlists/playlists.service.ts:40](../../server/src/playlists/playlists.service.ts#L40) · [client/features/queue/adapters.ts:12](../../client/features/queue/adapters.ts#L12) · [client/features/queue/guestAdapter.ts:77](../../client/features/queue/guestAdapter.ts#L77)

<a id="ev-wave"></a>

### WAVE

OfflineAudioContext применяется для вычисления peaks с ограниченным кешем. Lifecycle и стоимость декодированного буфера проверять отдельно. [client/features/player/waveform.ts:1](../../client/features/player/waveform.ts#L1)

<a id="ev-sound"></a>

### SOUND

FFmpeg публикует нормализованный по формату MP3, staging очищается. Форматные факты подтверждает код, акустические свойства измеряются отдельно. [server/src/file/media-validator.service.ts:43](../../server/src/file/media-validator.service.ts#L43) · [server/src/track/track.service.ts:156](../../server/src/track/track.service.ts#L156) · [server/src/maintenance/maintenance.service.ts:276](../../server/src/maintenance/maintenance.service.ts#L276)

<a id="ev-m"></a>

### M

Выдача делегирована статическому обработчику при активной записи. Worker использует Range, HEAD и проверяет метаданные. Итоговые заголовки через ingress требуют теста. [server/src/app.module.ts:37](../../server/src/app.module.ts#L37) · [server/src/file/media-access.middleware.ts:12](../../server/src/file/media-access.middleware.ts#L12) · [client/public/audio-cache-worker.js:28](../../client/public/audio-cache-worker.js#L28)

<a id="ev-i"></a>

### I

Потоковый multipart и staging, валидация, квоты и аренда задач присутствуют. Поведение при полном исчерпании ресурсов и повторах проверять по фазам. [client/app/api/tracks/route.ts:9](../../client/app/api/tracks/route.ts#L9) · [server/src/file/media-validator.service.ts:43](../../server/src/file/media-validator.service.ts#L43) · [server/src/maintenance/maintenance.service.ts:148](../../server/src/maintenance/maintenance.service.ts#L148)

<a id="ev-v"></a>

### V

Целевой профиль p75/p95, объём ресурсов и UX под нагрузкой требуют полевых или лабораторных данных. [32-production-metrics.md](32-production-metrics.md) · [client/next.config.ts:3](../../client/next.config.ts#L3)

<a id="ev-mem"></a>

### MEM

Точки удержания и временных пиков установлены статически. Нужны heap, RSS, external, браузерный allocation profile и сценарии очистки. [client/features/player/waveform.ts:1](../../client/features/player/waveform.ts#L1) · [client/public/audio-cache-worker.js:5](../../client/public/audio-cache-worker.js#L5) · [client/features/tracks/components/UploadTrackForm.tsx:1](../../client/features/tracks/components/UploadTrackForm.tsx#L1)

<a id="ev-en"></a>

### EN

Нативное audio, фоновые эффекты, Cache Storage и периодическое сохранение определяют профиль расходов. Соответствие целевому бюджету требует измерений. [client/features/player/PlayerProvider.tsx:384](../../client/features/player/PlayerProvider.tsx#L384) · [client/app/globals.css:46](../../client/app/globals.css#L46) · [client/public/audio-cache-worker.js:62](../../client/public/audio-cache-worker.js#L62)

<a id="ev-s"></a>

### S

Каталог использует ограниченные literal regex и курсоры. Внешний поиск метаданных использует отдельное ранжирование и кеш. [server/src/track/track.service.ts:615](../../server/src/track/track.service.ts#L615) · [server/src/metadata/ranking.ts:98](../../server/src/metadata/ranking.ts#L98) · [server/src/metadata/lookup-cache.ts:1](../../server/src/metadata/lookup-cache.ts#L1)

<a id="ev-meta"></a>

### META

Провайдеры используют заранее заданные внешние сервисы и стандартный HTTPS fetch. Нужны подтверждения среды и контрактов провайдеров. [server/src/metadata/provider-http.ts:1](../../server/src/metadata/provider-http.ts#L1) · [server/src/metadata/artwork.provider.ts:1](../../server/src/metadata/artwork.provider.ts#L1)

<a id="ev-ui"></a>

### UI

Видны отдельные ARIA, focus, локализация, тема и responsive правила. Проверка служебных технологий и состояний выполняется по матрице приложения. [client/app/globals.css:38](../../client/app/globals.css#L38) · [client/features/queue/components/QueuePanel.tsx:68](../../client/features/queue/components/QueuePanel.tsx#L68) · [client/theme/tokens.ts:1](../../client/theme/tokens.ts#L1)

<a id="ev-r"></a>

### R

Транзакции, повторы/аренда и graceful hooks сосуществуют с поставляемой одноузловой топологией. Требуется репетиция восстановления и распределённого поведения. [deploy/compose.yml:2](../../deploy/compose.yml#L2) · [server/src/maintenance/maintenance.service.ts:75](../../server/src/maintenance/maintenance.service.ts#L75) · [server/src/main.ts:13](../../server/src/main.ts#L13)

<a id="ev-k"></a>

### K

Оценка ёмкости и стоимости зависит от битрейта, активности, файлов и цен. Бюджет и измерения перечислены в разделе экономики. [24-scalability.md](24-scalability.md) · [31-cost-optimization.md](31-cost-optimization.md)

<a id="ev-o"></a>

### O

Есть health, request ID и частичное структурированное логирование. Метрики/SLO в эксплуатации требуют доказательной среды. [server/src/common/request-id.middleware.ts:1](../../server/src/common/request-id.middleware.ts#L1) · [server/src/common/api-error.filter.ts:1](../../server/src/common/api-error.filter.ts#L1) · [server/src/health/health.controller.ts:25](../../server/src/health/health.controller.ts#L25)

<a id="ev-ci"></a>

### CI

Версионные workflow и lock-файлы дают статические и runtime проверки. Политика защиты веток, security gates и production доставка требуют отдельных доказательств. [.github/workflows/ci.yml:1](../../.github/workflows/ci.yml#L1) · [.github/workflows/install-release.yml:1](../../.github/workflows/install-release.yml#L1) · [server/package-lock.json:1](../../server/package-lock.json#L1)

<a id="ev-dr"></a>

### DR

Локальный backup-скрипт охватывает Mongo. Общий restore привязан к двум томам и изменениям схемы. [scripts/dev-db.mjs:1](../../scripts/dev-db.mjs#L1) · [deploy/compose.yml:87](../../deploy/compose.yml#L87) · [28-backup-recovery.md](28-backup-recovery.md)

<a id="ev-pr"></a>

### PR

Видны персональные данные, закрытые account endpoints и механизмы жалоб. Правовой и операторский контуры целевой площадки требуют решения владельца. [server/src/account/account.controller.ts:1](../../server/src/account/account.controller.ts#L1) · [server/src/auth/schemas/user.schema.ts:1](../../server/src/auth/schemas/user.schema.ts#L1) · [server/src/track/track.controller.ts:1](../../server/src/track/track.controller.ts#L1)

<a id="ev-qa"></a>

### QA

Unit, локальная Mongo и fixture Chromium различаются по границам покрытия. Физические устройства, production и длительные сценарии требуют отдельной приёмки. [client/playwright.config.ts:1](../../client/playwright.config.ts#L1) · [scripts/test-db.mjs:120](../../scripts/test-db.mjs#L120) · [30-testing.md](30-testing.md)

<a id="ev-xauth"></a>

### XAUTH

Приложение использует пароль, непрозрачный серверный идентификатор и отзываемую сессию. OAuth/OIDC, JWT и refresh/access пара в выбранной модели отсутствуют. [server/src/auth/session.service.ts:131](../../server/src/auth/session.service.ts#L131) · [client/lib/server/session.ts:5](../../client/lib/server/session.ts#L5)

<a id="ev-xws"></a>

### XWS

Транспорт приложения HTTP fetch и BroadcastChannel. Постоянного канала WS/SSE требуемый сценарий сейчас не использует. [client/features/queue/adapters.ts:12](../../client/features/queue/adapters.ts#L12) · [client/lib/server/backend.ts:60](../../client/lib/server/backend.ts#L60)

<a id="ev-xpro"></a>

### XPRO

Базовая доставка — совместимый MP3 через HTML audio. Функция относится к иному профилю обработки, DSP или потоковой доставки, для которого нужен продуктовый сценарий. [server/src/file/media-validator.service.ts:44](../../server/src/file/media-validator.service.ts#L44) · [client/features/player/PlayerProvider.tsx:432](../../client/features/player/PlayerProvider.tsx#L432)

<a id="ev-xopt"></a>

### XOPT

Техника условна. Для текущей публичной цели необходимы результат или эквивалент по сценарию. Отдельная техника применяется по утверждённому сценарию, модели угроз или измерению. [37-implementation-roadmap.md](37-implementation-roadmap.md) · [32-production-metrics.md](32-production-metrics.md)

<a id="ev-xmedia"></a>

### XMEDIA

Прослушивание активных треков публичное. Источники до публикации размещаются в staging, приватность плейлиста не делает трек приватным. Частная доставка потребует отдельного контракта. [server/src/file/media-access.middleware.ts:12](../../server/src/file/media-access.middleware.ts#L12) · [server/src/track/track.service.ts:101](../../server/src/track/track.service.ts#L101) · [server/src/playlists/playlists.service.ts:34](../../server/src/playlists/playlists.service.ts#L34)

<a id="ev-xsmall"></a>

### XSMALL

Размер доступной очереди/плейлиста ограничен 100 элементами, каталог постраничный. Применимость проверяется при превышении бюджета рендера или росте лимита. [server/src/playlists/playlists.contract.ts:6](../../server/src/playlists/playlists.contract.ts#L6) · [server/src/queue/queue-policy.ts:1](../../server/src/queue/queue-policy.ts#L1)

<a id="ev-xaction"></a>

### XACTION

Мутации проходят через HTTP Route Handlers и отдельный Nest. В продуктовой цепочке нет Server Actions. [client/app/api/tracks/route.ts:1](../../client/app/api/tracks/route.ts#L1) · [server/src/track/track.controller.ts:1](../../server/src/track/track.controller.ts#L1)

<a id="ev-ximage"></a>

### XIMAGE

Приложение использует собственное получение размеров и thumbnail-ветку медиа. Параметры оптимизатора Next нужны при его внедрении. [client/features/player/artworkSource.ts:1](../../client/features/player/artworkSource.ts#L1) · [server/src/file/media-access.middleware.ts:57](../../server/src/file/media-access.middleware.ts#L57)

<a id="ev-xpop"></a>

### XPOP

Ссылки разрешаются пакетным запросом с проекцией, Map и агрегациями. Mongoose populate в проверенных маршрутах не применяется. [server/src/track/track-read.service.ts:17](../../server/src/track/track-read.service.ts#L17) · [server/src/home/home.service.ts:89](../../server/src/home/home.service.ts#L89)

<a id="ev-xpay"></a>

### XPAY

Платёжные маршруты и платёжные подписки не входят в наблюдаемый контракт приложения. [server/openapi.json:1](../../server/openapi.json#L1) · [server/src/app.module.ts:23](../../server/src/app.module.ts#L23)

<a id="ev-b01"></a>

### B01

Рабочее дерево содержит изменения поверх 75510675. Ссылка origin/main была на 10 коммитов впереди. В изолированной копии интеграционная проверка очереди ожидает 0 при фактической ревизии 1. Прежний отчёт фиксирует независимый сбой пререндера на другом снимке. [AUDIT-001](33-risk-register.md#audit-001)

<a id="ev-b02"></a>

### B02

Свежий npm audit --omit=dev вернул client 1 moderate, server 2 critical (mongodb, mongoose), 1 high (multer), 1 moderate (semver). Библиотеки используются Mongo-подключением и multipart. Числа отражают записи по пакетам. [AUDIT-002](33-risk-register.md#audit-002)

<a id="ev-b03"></a>

### B03

Compose привязывает клиент и API к loopback, задаёт HTTP localhost и внутренний HTTP. Next config содержит параметры cache и Turbopack. Проверка Origin в BFF зависит от APP_ORIGIN. [AUDIT-003](33-risk-register.md#audit-003)

<a id="ev-b04"></a>

### B04

Deploy использует два отдельных тома. dev-скрипт ориентирован на Mongo. В существующем плане нет свидетельства сквозного восстановления по выбранной ревизии. [AUDIT-004](33-risk-register.md#audit-004)

<a id="ev-b05"></a>

### B05

Есть 11 определений миграций, startup DDL в отдельных сервисах при autoIndex:false, readiness сверяет журналы и индексы. Установщик предназначен для инициализации. [AUDIT-005](33-risk-register.md#audit-005)

<a id="ev-b06"></a>

### B06

Реализованы загрузка и публичная выдача активных медиа, снятие при модерации предусмотрено. Подтверждения лицензий, территорий и применимого права в снимке нет. [AUDIT-006](33-risk-register.md#audit-006)

<a id="ev-b07"></a>

### B07

Новый случайный токен при входе, 7-дневный срок, проверка отзыва, одноразовое восстановление и cookie есть. Управление устройствами и MFA отсутствуют, доставка условна. [AUDIT-007](33-risk-register.md#audit-007)

<a id="ev-b08"></a>

### B08

Playlists фильтрует владельца и хеш ссылки, Account проверяет актёра. Публичная карточка трека сериализует ownerId. Единая матрица полей и результатов проверки всего контура отсутствует. [AUDIT-008](33-risk-register.md#audit-008)

<a id="ev-b09"></a>

### B09

Есть in-process Throttler, BFF deadline и лимиты multipart, квоты в Mongo. Режим ingress и общие лимиты двух процессов не проверены. [AUDIT-009](33-risk-register.md#audit-009)

<a id="ev-b10"></a>

### B10

Медиа проверяют magic bytes и параметры, FFmpeg запускается без shell и с prlimit. Sharp и jobs соседствуют с API, интеграции имеют локальные ограничения. [AUDIT-010](33-risk-register.md#audit-010)

<a id="ev-b11"></a>

### B11

Есть request ID, отдельные структурированные ошибки, liveness и readiness. Экспорт метрик и расчёт пользовательской доступности в репозитории отсутствуют. [AUDIT-011](33-risk-register.md#audit-011)

<a id="ev-b12"></a>

### B12

Есть устойчивый 202, файлы и операция синхронизируются до ответа, аренда, проверки, транзакция и cleanup. Полная репетиция границ нескольких узлов не доказана. [AUDIT-012](33-risk-register.md#audit-012)

<a id="ev-b13"></a>

### B13

Оба пути create публикуют MP3 192 кбит/с, 44,1 кГц, stereo. Исходный файл служит входом staging, который очищается. Политики долговременного хранения оригинала нет. [AUDIT-013](33-risk-register.md#audit-013)

<a id="ev-b14"></a>

### B14

Express выполняет статическую выдачу после двух проверок видимости, отдельно download и thumbnails. Worker зависит от заголовков Byte Range. Тест прокси и конечного хостинга отсутствует. [AUDIT-014](33-risk-register.md#audit-014)

<a id="ev-b15"></a>

### B15

Compose один Mongo и по одной реплике веб/API, файлы на локальном томе. Реализованы hooks и readiness, workflow выпускает установщик. [AUDIT-015](33-risk-register.md#audit-015)

<a id="ev-b16"></a>

### B16

У worker общий limit 16 МиБ и проверка доступности, сохраняются identity-scoped настройки, очередь и отдельные локальные данные. Общий тест очистки и согласования реплик отсутствует. [AUDIT-016](33-risk-register.md#audit-016)

<a id="ev-b17"></a>

### B17

Есть literal substring regexp, страничный предел, активный фильтр, популярность группирует неделю событий, лента объединяет и сортирует два источника. [AUDIT-017](33-risk-register.md#audit-017)

<a id="ev-b18"></a>

### B18

Очередь и записи плейлиста ограничены 100. Список плейлистов и список IDs избранного без пагинации, статистика агрегирует события, история постраничная. [AUDIT-018](33-risk-register.md#audit-018)

<a id="ev-b19"></a>

### B19

Репозиторий содержит историю, предпочтения, email, частные заметки и социальные связи. Контрактов экспорта и удаления аккаунта в OpenAPI нет. [AUDIT-019](33-risk-register.md#audit-019)

<a id="ev-b20"></a>

### B20

Chromium e2e опирается на API-фикстуру, Mongo интеграция использует отдельный аутентифицированный replica set. Есть самостоятельный HTTPS smoke. [AUDIT-020](33-risk-register.md#audit-020)

<a id="ev-b21"></a>

### B21

Provider работает в основном layout, HTML audio один. Логика использует состояние React, refs и эффекты. Значение контекста пересобирает очередь. [AUDIT-021](33-risk-register.md#audit-021)

<a id="ev-b22"></a>

### B22

Waveform читает до 12 МиБ, копирует в массив и декодирует PCM локально. Кеш короткий, но peak зависит от длительности. Worker делает HEAD и Range. Эффекты могут нагружать GPU. [AUDIT-022](33-risk-register.md#audit-022)

<a id="ev-b23"></a>

### B23

Включены Cache Components и PPR, основной layout делает connection(), публичные функции use cache. Сборка рабочей копии без API завершилась. [AUDIT-023](33-risk-register.md#audit-023)

<a id="ev-b24"></a>

### B24

Есть focus-visible, skip link, reduced motion, ARIA, MUI диалоги и EN/RU. Доказательства ручного WCAG и дикторов отсутствуют. [AUDIT-024](33-risk-register.md#audit-024)

<a id="ev-b25"></a>

### B25

Секреты вводятся через env, существуют проверка формы и редактирование ошибок. Подтверждения управляемой ротации, KMS/эквивалента и шифрования томов нет. [AUDIT-025](33-risk-register.md#audit-025)

<a id="ev-b26"></a>

### B26

TrackService 688 строк объединяет сценарии. Оба TS проекта strict, дополнительных флагов индексированного доступа нет. Некоторые BFF ответы получают JSON без runtime схемы. [AUDIT-026](33-risk-register.md#audit-026)

<a id="ev-b27"></a>

### B27

Есть локальная ФС, in-process обработчики, байтовое окно прогрева. Текущих замеров мощности, счетов и утверждённого профиля в снимке нет. [AUDIT-027](33-risk-register.md#audit-027)

<a id="ev-b28"></a>

### B28

Exact hashes и нормализованное имя индексируются. Длительность ограничивает поток кандидатов, поиск legacy и повторные проверки остаются. [AUDIT-028](33-risk-register.md#audit-028)

<a id="ev-b29"></a>

### B29

Worker предназначен для кусочного кеша. Нет installable manifest, альтернативных потоков и продвинутого DSP. [AUDIT-029](33-risk-register.md#audit-029)
