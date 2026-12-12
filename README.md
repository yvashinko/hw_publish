# Olga English Tutor · Homework

Два Cloudflare Worker используют один приватный R2-бакет. Через MCP преподаватель публикует готовый HTML. Ученик открывает страницу без регистрации. Пример и основа для новых заданий находятся в [examples/a2-grammar.html](examples/a2-grammar.html).

## Локальная разработка

Из корня проекта в Bash с Node.js 24, npm и OpenSSL выполните

```bash
npm ci
if [ ! -e workers/hw-mcp/.dev.vars ]; then
  (set -eC; umask 077; key=$(openssl rand -hex 32); printf 'MCP_PATH_SECRET=%s\n' "$key" > workers/hw-mcp/.dev.vars)
fi
npm test
```

Команда запускает TypeScript, сборку обоих Workers через Wrangler в режиме dry-run и тесты Node с Miniflare и официальным MCP-клиентом. Для дополнительной проверки на ширине 360 и 1280 px используйте системный Chromium или установленные браузеры Playwright.

```bash
BROWSER=chromium BROWSER_PATH=/usr/bin/chromium npm test
# При доступе к CDN Playwright
npx playwright install firefox
BROWSER=firefox npm test
```

Запустите из корня в отдельных терминалах сначала `npm run dev:pages` (8787), затем `npm run dev:mcp` (8798). Локальное хранилище общее, в `.wrangler/state`. В третьем терминале выполните

```bash
node --env-file=workers/hw-mcp/.dev.vars tests/smoke.mjs
```

Ожидается `Local publication verified`. Каждый запуск создаёт одну локальную страницу и сравнивает её с исходником. Для ручной проверки откройте путь /<id> на порту 8787 с ID из локального R2 (имя объекта без pages/ и .html). При работе в облачной среде используйте переменные из сохранённых инструкций запуска.

## Контракт и границы доверия

- Stateless Streamable HTTP, POST /<secret>/mcp. Секрет состоит из 64 строчных hex-символов. При наличии Origin разрешены собственный origin и https://chatgpt.com. Нет SSE и открытого CORS.
- `ping({})` возвращает состояние сервиса. `publish_html({title, level?, html})` создаёт страницу только по явной просьбе преподавателя. Название до 200 символов, уровень до 40. Лимиты HTML и запроса составляют 512 КиБ и 4 МиБ. Результат содержит success, id, url и метаданные. После сетевого сбоя проверьте R2 до повторного вызова.
- Каждый ID содержит 128 случайных бит. Условная запись защищает от перезаписи. Лимит 10 публикаций в минуту действует на локацию Cloudflare, глобальной квоты нет. До запуска проверьте уникальность namespace_id 63218, установите оповещения о расходах и лимиты запросов на уровне зоны.
- hw-pages принимает только GET/HEAD /<32 lowercase hex>. Привязка R2 технически допускает запись, код раздачи использует только get/head.
- Проверка структуры HTML поверхностная. CSP ограничивает сетевые запросы, но возможна навигация верхнего окна. Принимайте только проверенные материалы преподавателя. Используйте host-only cookies. Любой обладатель ссылки видит задание и ключи в исходнике. Не размещайте персональные данные.
- При генерации следуйте примеру A2. Нужны UTF-8, viewport, подпись, уровень, доступные поля, автономные inline CSS/JS, проверка ответов по упражнениям, общий балл и сброс. Для свободного текста показывайте образец. Исключите внешние зависимости и передачу результатов.

## Выход в Cloudflare только после согласования

Проверьте аккаунт, тариф, billing R2, DNS, отсутствие конфликтов маршрутов и журналирование URL у всех посредников. Не меняйте корневой домен. Для staging используйте отдельные имена Workers, бакет, namespace и секрет. Приведённые конфиги предназначены для production при удалённом запуске.

```bash
npx wrangler login
npx wrangler whoami
npx wrangler r2 bucket create homework-pages
npx wrangler deploy --config workers/hw-pages/wrangler.toml
npx wrangler deploy --config workers/hw-mcp/wrangler.toml
npx wrangler secret put MCP_PATH_SECRET --config workers/hw-mcp/wrangler.toml
```

Создавайте бакет только если он отсутствует. Оставьте r2.dev и публичные домены бакета отключёнными. До установки секрета MCP возвращает 404. Используйте новый случайный секрет из 32 байт в hex из менеджера паролей, вводите через интерактивный запрос Wrangler. Не копируйте локальный ключ. Для ротации повторите secret put, обновите подключение и убедитесь, что старый путь возвращает 404. Исключите URL из логов и трассировок. Перед расширением доступа внедрите OAuth.

В Dashboard → Workers → Settings → Domains & Routes добавьте Custom Domain для каждого Worker. Для hw-pages используйте hw.olga-english-tutor.com, для hw-mcp используйте mcp.olga-english-tutor.com. Проверьте TLS, неизменность лендинга, отключение workers.dev и preview URLs.

Для разрешённой ручной проверки R2 сохраните сгенерированный ID до очистки.

```bash
id=$(openssl rand -hex 16)
npx wrangler r2 object put "homework-pages/pages/$id.html" --remote --file examples/a2-grammar.html --content-type 'text/html; charset=utf-8'
curl -fsSI "https://hw.olga-english-tutor.com/$id"
# Только после проверки конкретного тестового объекта и согласования удаления
npx wrangler r2 object delete "homework-pages/pages/$id.html" --remote
```

В ChatGPT → Plugins → Add custom MCP server выберите Server URL, укажите https://mcp.olga-english-tutor.com/<secret>/mcp с подстановкой секрета только в интерфейсе подключения. Выберите No authentication. Секретный путь временно выполняет роль bearer-токена. Проверьте обнаружение обоих инструментов и вызов ping. Попросите создать и опубликовать задание A2, подтвердите запись и откройте фактический URL в независимом браузере. Если клиент запрещает запись, зафиксируйте сообщение без URL и секретов. До успешной проверки доступность публикации через ChatGPT Plus остаётся неподтверждённой.
