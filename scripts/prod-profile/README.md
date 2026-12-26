# Локальный синтетический профиль PROD-19/20

Набор скриптов для воспроизводимого ограниченного профиля Gurach на изолированном локальном окружении. Он не является производственной нагрузкой, не использует внешние сети и не содержит боевых данных или секретов. Все параметры можно уменьшить; не запускайте длительные или высокие ступени на общей машине без согласования лимитов.

## Состав

- `seed.mjs` — детерминированно создаёт в указанной `MONGODB_URI` синтетические 500 аккаунтов, 2 000 треков, 5 000 комментариев, 12 000 прослушиваний, 2 272 связи, 100 плейлистов по 100 треков, 100 очередей по 100 позиций, 1 000 уведомлений, 300 жалоб, 500 сбросов/заметок и реальные тестовые медиа (8 MP3 + 6 JPEG) в `STATIC_DIR`. Перед запуском должны быть применены миграции `001`–`012`.
- `explain.mjs` — снимает `explain('executionStats')` для поиска треков/пользователей, случайных треков, ленты, счётчика уведомлений, рекомендаций и популярного/релизов.
- `media.mjs` — HTTP-замер миниатюр обложек (повторы и 12 одновременных запросов), Range и полной выдачи MP3.
- `load.mjs` — ограниченный HTTP-профиль: холодный проход, обычная нагрузка P1, пик P2, короткий всплеск P3, восстановление, плато P4, ступени насыщения и параллельные фоновые/синхронные загрузки. Учитывает Range-трафик, CPU/RSS сервера, снимки `docker stats` для Mongo и отсутствие внешних запросов.
- `browser.mjs` — Chromium через Playwright: холодная/тёплая загрузка `/`, `/tracks`, карточки трека и узкого каталога; TTFB, LCP, CLS, long tasks, JS transfer bytes, поиск, первый звук с Range-запросами и загрузка waveform.

## Изолированное окружение и локальные границы

Нужны Node `24.21.0`, Docker, `ffmpeg`/`fpcalc`/`prlimit` и установленные `server/node_modules` и `client/node_modules` из lock-файлов. Для локального прогона использовался отдельный контейнер Mongo `mongo@sha256:0f64db83d5926400d1cbcbaf35fbf2b0dfa6a4eaa71e04a26481a38cd803b27b` с лимитами CPU/памяти, базой `gurach_test_*`, только loopback-портом и случайными паролями в файле с правами `600`.

Скрипты **отказываются работать с внешними адресами**: MongoDB URI обязан быть `mongodb://` на loopback с одноразовой базой `gurach_test_*`; HTTP-адреса load/browser/media допускают только loopback; браузер блокирует все хосты кроме loopback. Генератор требует явный изолированный `--static-dir` вне репозитория (или под игнорируемым `.local/`), синтетический пароль генерируется случайно при запуске и остаётся только в локальном манифесте, а `seed.mjs --reset` очищает только коллекции одноразовой `gurach_test_*` базы, не удаляя файлы самостоятельно. Манифест и медиа не коммитятся.

**Совместимость с PROD-10 (общие счётчики).** На текущей базе `THROTTLE_STORAGE` по умолчанию `mongo`: глобальный throttle и throttle медиа-маршрутов пишут в `_gurach_rate_limits`, а одновременные загрузки используют `_gurach_upload_slots`. Локальный профиль не должен использовать рабочие лимиты/секреты; для измерения ёмкости в изолированной базе допустимо поднять `THROTTLE_LIMIT`/`THROTTLE_LISTEN_LIMIT`, но при этом каждый медиазапрос всё равно проходит общую проверку middleware до кеша миниатюр и БД. Если нужно отделить стоимость общих счётчиков от стоимости приложения, явно задайте `THROTTLE_STORAGE=memory` **только** на одноразовом стенде и отметьте, что межрепликовый лимит в таком прогоне не проверяется. `seed --reset` очищает `_gurach_rate_limits` и `_gurach_upload_slots` только в выбранной тестовой базе.

**Совместимость с PROD-14 (лимиты и декодирование).** Миниатюры создаются только через общий слот Sharp (`withSharpSlot`), с `limitInputPixels`, `limitInputChannels=4`, `sequentialRead` и тайм-аутом декодирования. Кеш миниатюр PROD-20 ограничен `FILE_POLICY.thumbnailCacheEntries=64` и `thumbnailCacheBytes=8 МиБ`, дедуплицирует in-flight по ключу файла и находится внутри этой границы; `MediaAccessMiddleware` по-прежнему проверяет активность/модерацию и общий throttle до вызова. Профиль не ослабляет лимиты загрузок и не запускает внешние провайдеры метаданных.

Пример последовательности (используйте собственный изолированный каталог; не коммитьте манифест, медиа и секреты):

```sh
# 1. Сборка (в окружении с ffmpeg/fpcalc/prlimit и Chromium)
npm run tools:build --prefix server
npm run build --prefix server
npm run build --prefix client

# 2. Изолированный Mongo replica set rs0 (аналогично scripts/test-db.mjs; база gurach_test_*)
#    и применение всех миграций 001..012 в порядке registry.ts с --apply --batch-size 100
#    (для 002 и последующих нужен новый --report в .local/migration-private/).

# 3. Одноразовые каталоги и синтетические данные
PROFILE_DIR="${PROFILE_DIR:-/tmp/opencode/gurach-profile}"
rm -rf "$PROFILE_DIR/static" "$PROFILE_DIR/staging" "$PROFILE_DIR/manifest.json"
mkdir -p "$PROFILE_DIR/static" "$PROFILE_DIR/staging"
chmod 700 "$PROFILE_DIR/staging"
export MONGODB_URI='mongodb://...@127.0.0.1:.../gurach_test_profile?...'
node scripts/prod-profile/seed.mjs --reset \
  --static-dir "$PROFILE_DIR/static" \
  --manifest "$PROFILE_DIR/manifest.json"

# 4. Запуск Nest (production build) и Next на loopback
#    Nest: NODE_ENV=production, MONGODB_URI приложения, STATIC_DIR="$PROFILE_DIR/static",
#    MEDIA_STAGING_DIR="$PROFILE_DIR/staging", PUBLIC_URL=http://127.0.0.1:5100,
#    CORS_ORIGINS=http://127.0.0.1:5200, CACHE_EVENT_URL=http://127.0.0.1:5200/api/internal/cache-events,
#    CACHE_EVENT_SECRET (локальный синтетический), при необходимости явно THROTTLE_STORAGE.
#    Next: API_URL=http://127.0.0.1:5100, APP_ORIGIN=http://127.0.0.1:5200, тот же CACHE_EVENT_SECRET.

# 5. Замеры
MONGODB_URI='mongodb://...@127.0.0.1:.../gurach_test_profile?...' node scripts/prod-profile/explain.mjs \
  --manifest "$PROFILE_DIR/manifest.json" --output "$PROFILE_DIR/explain.json"

node scripts/prod-profile/load.mjs \
  --manifest "$PROFILE_DIR/manifest.json" --output "$PROFILE_DIR/load.json" \
  --server-pid "$(cat "$PROFILE_DIR/server.pid")" \
  --mongo-container "gurach-profile-mongo" --timeout-ms 5000 --max-inflight 100

node scripts/prod-profile/media.mjs \
  --manifest "$PROFILE_DIR/manifest.json" --output "$PROFILE_DIR/media.json"

node scripts/prod-profile/browser.mjs \
  --manifest "$PROFILE_DIR/manifest.json" --output "$PROFILE_DIR/browser.json"

# 6. Остановить приложение и удалить только созданный профилем контейнер Mongo
```

## Ограничения

- Профиль намеренно короче предложений PROD-03: P1 20 с, P2 12 с, P3 8 с, восстановление 12 с, P4 30 с, ступени насыщения по 4 с. Это ограничение для общей машины, а не производственные окна SLO.
- В синтетическом наборе реальные медиафайлы переиспользуются по кругу (8 MP3 + 6 JPEG), поэтому фактический объём диска не равен L1 с уникальными файлами; метаданные и связи соответствуют пропорциям L1.
- Лимиты `@Throttle` на отдельных маршрутах (`POST /tracks/resolve` — 30/мин) не отключаются окружением, поэтому resolve исключён из высокочастотной смеси и проверяется отдельно/в холодном проходе.
- На общем хосте возможны колебания из-за параллельных задач; результаты привязаны к записанным `loadavg`, CPU/RSS и времени прогона.
- Денежные тарифы не заданы (решение `DEC-07` PROD-03); фиксируются натуральные показатели и формула, а не производственная стоимость.
- Профиль не является производственной приёмкой: бюджет, ёмкость и стоимость требуют решений владельца и отдельного согласованного прогона.
