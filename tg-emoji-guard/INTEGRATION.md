# INTEGRATION: подключение к ядру Ивы

Ядро Ивы начиная с `beta` (`0b092f5d`) предоставляет eve Extension capability **Outbound text transform** (ADR-0037): доверенный плагин получает исходящий текст до рендера, разбиения на части и outbound-Gate.

## Контракт Extension

`sh.iva/extension/extension.ts` объявляет:

```ts
import { defineExtension, type OutboundTextHandler } from "eve/extension";
import { repairTgEmojiTags } from "../../repair.ts";

const outboundText: OutboundTextHandler = (text) => repairTgEmojiTags(text);

export default defineExtension({
  manifest: { name: "tg-emoji-guard", outboundText: true },
  outboundText,
});
```

`eve extension build` сохраняет authored capability в `dist/index.mjs`. В процессе агента сгенерированный `agent/extensions/tg_emoji_guard.ts` вызывает `registerOutboundTextHandler`. Процессы расписаний, которые идут голым Node без eve, перед отправкой поднимают тот же `dist/index.mjs` через `scripts/lib/outbound-plugin-loader.ts`.

## Порядок внутри ядра

```text
текст модели/системы
  -> transformOutboundText
     -> outboundText каждого enabled+trusted плагина, не дольше 1000 мс на обработчик
  -> redactNotice / scanOutbound
  -> render rich/HTML/plain, split, captions, transport
```

Порядок принципиален: гейт проверяет именно тот текст, который реально уйдёт наружу. Если плагин добавил секрет, `scanOutbound` вымарывает его как в любом исходном тексте.

Свойства `repairTgEmojiTags`: pure/sync/deterministic, без файлов, env, сети, часов и random, без бросков наружу, валидный вход возвращается байт в байт, функция идемпотентна и не логирует содержимое.

## Доверие и сбои

Регистрация права не даёт. Ядро перечитывает `data/custom/plugins.json` на каждую отправку и вызывает обработчик только при `enabled && trusted` (`pluginMode(entry) === "full"`). Вторым аргументом обработчик получает `{ path, mode }`: вид пути (`chat`, `schedule`, `caption`, `status`, `notice`) и основной режим (`rich`, `html`, `plain`). Плагин может менять вёрстку, кнопки и ссылки, но не получателя, транспорт или готовый пакет Telegram. `disable` или `untrust` выключает обработку без пересборки и рестарта процесса (для `untrust` — немедленно; `disable` дополнительно пересобирает версию).

Исключение, не-строка или зависание дольше 1000 мс откатывают отправку к исходному тексту. Текст не теряется, ход не падает. Если цепочка состоит из нескольких плагинов, сбой одного не публикует частичный результат предыдущего. В журнал ядро пишет только имя плагина и вид исхода (`threw`, `timeout`, `non-string`), не текст сообщения.

## Покрытые пути ядра (`beta` 0b092f5d+)

| Путь | Точка | Как покрыто |
|---|---|---|
| обычный ответ агента | `agent/lib/outbox.ts:sendThroughOutbox` | transform в начале шва, до `redactNotice` |
| rich-ответ и HTML/plain fallback | `agent/lib/outbox.ts:sendRichFirst`, `deliverText` | оба получают уже преобразованный `message` |
| failureSender и кнопочное сообщение о сбое | `agent/channels/telegram.ts` → `sendThroughOutbox` | тот же шов |
| расписания, reminders, ночные отчёты | `scripts/lib/telegram-send.ts:sendTelegramHtml` → `sendThroughOutbox` | перед швом загружаются plugin mounts bare-Node процесса |
| rich-post | `scripts/lib/telegram-send.ts:sendTelegramRich` → `sendThroughOutbox` | тот же путь |
| режим короткой подписи | `sendTelegramHtml(..., caption: true)` | меняется только лимит; текст идёт тем же швом |
| подпись виджета | `agent/lib/telegram-widget.ts:splitWidgets` внутри `sendThroughOutbox` | весь ответ, включая opening line ```` ```tg-widget <caption> ````, проходит transform до разбиения; сам блок `tg-widget` плагин сохраняет байт-стабильным |
| статусы хода | `agent/lib/outbox.ts:statusHtml` | transform до `redactNotice` и перед conversion в первый status chunk |
| простые служебные notice | `agent/lib/outbox.ts:noticeSender` | transform до `redactNotice` |
| подписи к файлам/фото | `agent/tools/send_file.ts:postToTelegram` | caption проходит transform до `redactNotice` и попадания в `FormData` |

## Что остаётся вне механизма и почему

| Путь | Точка файл:функция | Причина |
|---|---|---|
| экраны меню, визардов и update | `scripts/lib/telegram-buttons.ts:screenPayload`; потребители `sendTelegramScreen`, `tg-flow.ts:screenWithResult`, `poller/transport.ts:edit`, `telegram-status.ts:finish` | это статический UI ядра/визардов, а не текст модели; ADR-0037 умышленно не даёт плагину переписывать системную навигацию и кнопки |

## Совместимость со старым ядром (`v0.5.17`)

На `v0.5.17` (`84e3dd3e`) нет `registerOutboundTextHandler`, а `packages/iva-core/bin/eve.js` при сборке расширения не подключает `sh.iva/extension/extension.ts`. Сборка и установка плагина проходят с кодом выхода 0 и не ломают Иву; загруженное расширение имеет пустой `tools: {}` без `outboundText`, и плагин остаётся неактивным до обновления ядра Ивы.
