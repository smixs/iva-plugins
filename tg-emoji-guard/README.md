# tg-emoji-guard

Детерминированный локальный плагин Ивы, который чинит незакрытые и оборванные Telegram custom-emoji теги до рендера и отправки в Telegram:

```html
<tg-emoji emoji-id="123">👍 дальше слова
```

превращается в:

```html
<tg-emoji emoji-id="123">👍</tg-emoji> дальше слова
```

Без починки защитный проход HTML закрывал бы тег только в конце абзаца, и весь хвост сообщения попадал внутрь `<tg-emoji>`.

## Что делает плагин

Обработчик `outboundText` вызывает чистую синхронную функцию `repairTgEmojiTags(input)` (`repair.ts`):

- закрывает незакрытый канонический `<tg-emoji emoji-id="…">` сразу после одной emoji-графемы;
- понимает VS16, ZWJ-последовательности, флаги, модификаторы тона кожи и keycap через `Intl.Segmenter`;
- чинит несколько тегов в одном сообщении;
- оставляет уже валидный текст байт в байт;
- не трогает fenced code, inline code, `<code>`, `<pre>`, `tg-widget`, целиком `tg-button-row`/`tg-button` (включая подпись кнопки) и значения атрибутов;
- не трогает экранированные примеры `&lt;tg-emoji …&gt;`;
- в неоднозначных случаях убирает сырую разметку и оставляет обычный эмодзи/текст;
- незавершённый открывающий тег без `>` удаляет только до конца строки, конца текста или начала следующего `<`, сохраняя эмодзи и текст той же строки;
- идемпотентен: `repair(repair(x)) === repair(x)`;
- без внешних зависимостей, без сети, без ключей, без записи файлов и без логирования текста сообщений.

## Требования к ядру Ивы

Нужно ядро Ивы с механизмом доверенной обработки исходящего текста (`outboundText`, ADR-0037) — начиная с ветки `beta` на коммите `0b092f5d` и новее.

**Поведение на старом ядре (проверено на `v0.5.17`, коммит `84e3dd3e`):**
сборка и установка проходят без ошибки и без вреда для Ивы, но плагин молчит. В `v0.5.17` `eve extension build` собирает только `tools: {}` и не подключает `sh.iva/extension/extension.ts`, а в `outbox.ts` нет вызова `outboundText` — исходящие сообщения уходят без изменений до обновления Ивы на ядро с `outboundText`.

## Установка и включение

Из терминала сервера Ивы:

```bash
iva plugin add tg-emoji-guard
iva plugin trust tg-emoji-guard
```

Или через Telegram (`/menu → 🧩 Плагины → ➕ Установить из списка → Telegram Emoji Guard → ⬇️ Установить и доверять`, либо по кнопке «Установить» от `iva plugin propose <папка>`), а затем подтвердить доверие в терминале:

```bash
iva plugin trust tg-emoji-guard
```

Почему нужен шаг `iva plugin trust tg-emoji-guard`: ядро вызывает `outboundText` только для плагина в режиме `enabled && trusted` (`full`), и перечитывает `data/custom/plugins.json` на каждую отправку. При установке плагина без MCP-серверов, сервисов и `menu.json` флаг `trusted` остаётся `false` даже после `--trust` или кнопки установки; `iva plugin trust tg-emoji-guard` включает его мгновенно, без повторной пересборки и без перезапуска.

## Выключение и удаление

- Мгновенно приостановить обработку без пересборки и перезапуска:

```bash
iva plugin untrust tg-emoji-guard
```

- Выключить плагин (пересоберёт версию без расширения):

```bash
iva plugin disable tg-emoji-guard
```

- Полностью удалить плагин:

```bash
iva plugin remove tg-emoji-guard
```

## Состав

```text
plugin.json                    Agent Plugins 1.0.0 manifest, extensions["sh.iva"]
repair.ts                      чистый модуль repair без зависимостей
sh.iva/package.json            пакет eve Extension; files = ["extension", "dist"]
sh.iva/tsconfig.json           tsconfig для сборки деклараций eve
sh.iva/extension/extension.ts  объявление Extension с outboundText: true
test/                          node:test тесты, только синтетические данные
INTEGRATION.md                 контракт подключения к ядру и покрытые пути
LICENSE                        MIT
```

## Проверка локально

Юнит-тесты без зависимостей и без ядра:

```bash
node --test test/*.test.ts
```

Полный прогон (включая реальную сборку `eve extension build`, `readPlugin`, `telegram-format` и `sendThroughOutbox` на синтетическом транспорте) против чекаута `iva-agent`:

```bash
IVA_REPO=/path/to/iva-agent node --test test/*.test.ts
```

## Keys

none

## Network

none
