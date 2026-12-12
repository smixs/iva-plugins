import assert from "node:assert/strict";
import test from "node:test";
import { repairTgEmojiTags, __testing } from "../repair.ts";

test("P1: closes one unclosed tag immediately after one simple emoji grapheme", () => {
  const input = "Готово <tg-emoji emoji-id=\"123\">👍 дальше обычные слова";
  const want = "Готово <tg-emoji emoji-id=\"123\">👍</tg-emoji> дальше обычные слова";
  assert.equal(repairTgEmojiTags(input), want);
});

test("P1: emoji grapheme covers skin tone, ZWJ sequence, flag, VS16 and keycap", () => {
  const cases = [
    ["👍🏽", "skin tone"],
    ["👨‍👩‍👧‍👦", "ZWJ family"],
    ["🇺🇿", "flag"],
    ["❤️", "VS16 heart"],
    ["1️⃣", "keycap"],
  ] as const;
  for (const [emoji, label] of cases) {
    assert.equal(__testing.isEmojiGrapheme(emoji), true, label);
    const input = `<tg-emoji emoji-id="123">${emoji} tail`;
    const want = `<tg-emoji emoji-id="123">${emoji}</tg-emoji> tail`;
    assert.equal(repairTgEmojiTags(input), want, label);
  }
});

test("P1: several unclosed tags in one message are each closed", () => {
  const input = [
    "<tg-emoji emoji-id=\"11\">👍 первый абзац",
    "",
    "<tg-emoji emoji-id=\"22\">🔥 второй абзац",
    "",
    "<tg-emoji emoji-id=\"33\">🚀 третий абзац",
    "",
    "<tg-emoji emoji-id=\"44\">✅ четвёртый абзац",
  ].join("\n");
  const want = [
    "<tg-emoji emoji-id=\"11\">👍</tg-emoji> первый абзац",
    "",
    "<tg-emoji emoji-id=\"22\">🔥</tg-emoji> второй абзац",
    "",
    "<tg-emoji emoji-id=\"33\">🚀</tg-emoji> третий абзац",
    "",
    "<tg-emoji emoji-id=\"44\">✅</tg-emoji> четвёртый абзац",
  ].join("\n");
  assert.equal(repairTgEmojiTags(input), want);
});

test("P1: adjacent unclosed tags do not swallow each other", () => {
  const input = "<tg-emoji emoji-id=\"1\">👍<tg-emoji emoji-id=\"2\">😀 ок";
  const want = "<tg-emoji emoji-id=\"1\">👍</tg-emoji><tg-emoji emoji-id=\"2\">😀</tg-emoji> ок";
  assert.equal(repairTgEmojiTags(input), want);
});

test("P1: already valid tg-emoji markup is byte-for-byte unchanged", () => {
  const input = "A <tg-emoji emoji-id=\"123\">👍</tg-emoji> B";
  assert.equal(repairTgEmojiTags(input), input);
});

test("P1: valid mixed text with buttons and other tags is byte-for-byte unchanged", () => {
  const input = [
    "Вопрос?",
    "<tg-button-row><tg-button type=\"callback_data\" data=\"yes\">Да</tg-button></tg-button-row>",
    "<tg-time unix=\"1789300000\" format=\"wDT\">tomorrow</tg-time>",
    "<tg-emoji emoji-id=\"5368324170671202286\">👍</tg-emoji>",
  ].join("\n");
  assert.equal(repairTgEmojiTags(input), input);
});

test("P1: fenced code examples are verbatim", () => {
  const input = [
    "Пример:",
    "```html",
    "<tg-emoji emoji-id=\"123\">👍 без закрывающего тега",
    "```",
    "После <tg-emoji emoji-id=\"9\">✅ ок",
  ].join("\n");
  const want = [
    "Пример:",
    "```html",
    "<tg-emoji emoji-id=\"123\">👍 без закрывающего тега",
    "```",
    "После <tg-emoji emoji-id=\"9\">✅</tg-emoji> ок",
  ].join("\n");
  assert.equal(repairTgEmojiTags(input), want);
});

test("P1: inline backtick code examples are verbatim", () => {
  const input = "Синтаксис: `<tg-emoji emoji-id=\"123\">👍` — не трогать. Рабочий <tg-emoji emoji-id=\"7\">🔥 дальше";
  const want = "Синтаксис: `<tg-emoji emoji-id=\"123\">👍` — не трогать. Рабочий <tg-emoji emoji-id=\"7\">🔥</tg-emoji> дальше";
  assert.equal(repairTgEmojiTags(input), want);
});

test("P1: raw <code> and <pre> blocks are verbatim", () => {
  const input = [
    "<code><tg-emoji emoji-id=\"1\">👍</code>",
    "<pre>",
    "<tg-emoji emoji-id=\"2\">🔥",
    "</pre>",
    "<tg-emoji emoji-id=\"3\">🚀 ok",
  ].join("\n");
  const want = [
    "<code><tg-emoji emoji-id=\"1\">👍</code>",
    "<pre>",
    "<tg-emoji emoji-id=\"2\">🔥",
    "</pre>",
    "<tg-emoji emoji-id=\"3\">🚀</tg-emoji> ok",
  ].join("\n");
  assert.equal(repairTgEmojiTags(input), want);
});

test("P2: no emoji grapheme after the opener removes only raw markup", () => {
  assert.equal(repairTgEmojiTags("<tg-emoji emoji-id=\"123\">hello"), "hello");
  assert.equal(repairTgEmojiTags("<tg-emoji emoji-id=\"123\"> hello 👍"), " hello 👍");
  assert.equal(repairTgEmojiTags("<tg-emoji emoji-id=\"123\">1️⃣"), "<tg-emoji emoji-id=\"123\">1️⃣</tg-emoji>");
});

test("P2: malformed id and opener at end are removed", () => {
  assert.equal(repairTgEmojiTags("<tg-emoji emoji-id=\"abc\">👍 text"), "👍 text");
  assert.equal(repairTgEmojiTags("<tg-emoji emoji-id=\"\">👍 text"), "👍 text");
  assert.equal(repairTgEmojiTags("tail <tg-emoji emoji-id=\"123\">"), "tail ");
  assert.equal(repairTgEmojiTags("<tg-emoji>👍 text"), "👍 text");
});

test("P2: late or stray closing markup is removed after repair", () => {
  const input = "<tg-emoji emoji-id=\"123\">👍 words </tg-emoji> tail </tg-emoji>";
  const want = "<tg-emoji emoji-id=\"123\">👍</tg-emoji> words  tail ";
  assert.equal(repairTgEmojiTags(input), want);
});

test("P2: non-canonical closing markup is not reused as a valid close", () => {
  const input = "<tg-emoji emoji-id=\"123\">👍</tg-emoji > tail";
  const want = "<tg-emoji emoji-id=\"123\">👍</tg-emoji> tail";
  assert.equal(repairTgEmojiTags(input), want);
});

test("P2: idempotent on repaired, stripped and already valid inputs", () => {
  const inputs = [
    "<tg-emoji emoji-id=\"123\">👍 words",
    "<tg-emoji emoji-id=\"123\">👍</tg-emoji>",
    "<tg-emoji emoji-id=\"abc\">👍 words",
    "<tg-emoji emoji-id=\"123\">hello",
    "no markup",
    "```\n<tg-emoji emoji-id=\"123\">👍\n```",
  ];
  for (const input of inputs) {
    const once = repairTgEmojiTags(input);
    assert.equal(repairTgEmojiTags(once), once, JSON.stringify(input));
  }
});

test("non-string runtime input is stringified without throwing", () => {
  assert.equal(repairTgEmojiTags(null), "null");
  assert.equal(repairTgEmojiTags(42), "42");
});

test("unclosed fenced code and unclosed <pre> keep the rest verbatim", () => {
  const fenced = "```\n<tg-emoji emoji-id=\"1\">👍";
  assert.equal(repairTgEmojiTags(fenced), fenced);
  const pre = "<pre>\n<tg-emoji emoji-id=\"1\">👍";
  assert.equal(repairTgEmojiTags(pre), pre);
});

test("an unmatched backtick is literal, so later markup is still repaired", () => {
  const input = "`unclosed <tg-emoji emoji-id=\"1\">👍";
  assert.equal(
    repairTgEmojiTags(input),
    "`unclosed <tg-emoji emoji-id=\"1\">👍</tg-emoji>",
  );
});

test("a longer backtick run does not close a shorter inline code span early", () => {
  const input = "`` `<tg-emoji emoji-id=\"1\">👍 `` <tg-emoji emoji-id=\"2\">😀 tail";
  const want = "`` `<tg-emoji emoji-id=\"1\">👍 `` <tg-emoji emoji-id=\"2\">😀</tg-emoji> tail";
  assert.equal(repairTgEmojiTags(input), want);
});

test("uppercase tg-emoji markup is not valid Telegram markup and is removed", () => {
  assert.equal(
    repairTgEmojiTags("<TG-EMOJI emoji-id=\"123\">👍 text"),
    "👍 text",
    "uppercase markup is outside the canonical grammar, so the raw opener is removed",
  );
});

const REAL_BROKEN = " real <tg-emoji emoji-id=\"999\">✅ tail";
const REAL_FIXED = " real <tg-emoji emoji-id=\"999\">✅</tg-emoji> tail";
function assertProtectedPrefix(prefix: string): void {
  const input = prefix + REAL_BROKEN;
  assert.equal(repairTgEmojiTags(input), prefix + REAL_FIXED);
}

test("A boundary: tg-button-row is byte-for-byte unchanged while a real tag is repaired", () => {
  assertProtectedPrefix("<tg-button-row align=\"center\"><tg-button type=\"callback_data\" data=\"yes\">Да</tg-button></tg-button-row>");
});

test("A boundary: callback_data tg-button and data attribute are byte-for-byte unchanged", () => {
  assertProtectedPrefix("<tg-button type=\"callback_data\" style=\"danger\" data=\"confirm:<tg-emoji emoji-id=&quot;1&quot;>\">Подтвердить</tg-button>");
});

test("A boundary: url tg-button and url attribute are byte-for-byte unchanged", () => {
  assertProtectedPrefix("<tg-button type=\"url\" url=\"https://example.test/?q=<tg-emoji emoji-id=&quot;1&quot>&r=1\">Open</tg-button>");
});

test("A boundary: copy_text tg-button keeps a literal unclosed tg-emoji in text attribute", () => {
  assertProtectedPrefix("<tg-button type=\"copy_text\" text=\"<tg-emoji emoji-id=\"123\">👍\">Copy</tg-button>");
});

test("A boundary: tg-widget fenced block is byte-for-byte unchanged", () => {
  assertProtectedPrefix("```tg-widget Synthetic caption\n<div><tg-emoji emoji-id=\"123\">👍</div>\n```\n");
});

test("A boundary: escaped tg-emoji examples stay escaped beside a real repaired tag", () => {
  assertProtectedPrefix("Example: &lt;tg-emoji emoji-id=\"123\"&gt;👍 and &lt;/tg-emoji&gt;.");
});

test("B boundary: incomplete opener at end of line does not eat the next line", () => {
  const input = "<tg-emoji emoji-id=\"123\"\nnext <tg-emoji emoji-id=\"999\">✅ tail";
  const want = "\nnext <tg-emoji emoji-id=\"999\">✅</tg-emoji> tail";
  assert.equal(repairTgEmojiTags(input), want);
});

test("B boundary: incomplete opener at end of text is removed after a real tag is repaired", () => {
  const input = "real <tg-emoji emoji-id=\"999\">✅ tail\n<tg-emoji emoji-id=\"123\"";
  const want = "real <tg-emoji emoji-id=\"999\">✅</tg-emoji> tail\n";
  assert.equal(repairTgEmojiTags(input), want);
});

test("B boundary: incomplete opener immediately before another tag does not eat that tag", () => {
  const input = "<tg-emoji emoji-id=\"123\"<tg-emoji emoji-id=\"999\">✅ tail";
  const want = "<tg-emoji emoji-id=\"999\">✅</tg-emoji> tail";
  assert.equal(repairTgEmojiTags(input), want);
});

test("B boundary: incomplete opener with a nested-looking tag does not eat the nested tag", () => {
  const input = "<tg-emoji emoji-id=\"123\" <tg-emoji emoji-id=\"999\">✅ tail";
  const want = "<tg-emoji emoji-id=\"999\">✅</tg-emoji> tail";
  assert.equal(repairTgEmojiTags(input), want);
});


test("J: incomplete opener without > keeps the emoji and words on the same line", () => {
  const input = "<tg-emoji emoji-id=\"123\" ⚠️ Текст строки\nreal <tg-emoji emoji-id=\"999\">✅ tail";
  const want = "⚠️ Текст строки\nreal <tg-emoji emoji-id=\"999\">✅</tg-emoji> tail";
  assert.equal(repairTgEmojiTags(input), want);
});

test("K boundary: tg-button body is byte-for-byte unchanged while a real tag is repaired", () => {
  const button = "<tg-button data=\"x\">a <tg-emoji emoji-id=\"1\">👍 b</tg-button>";
  const input = `${button} real <tg-emoji emoji-id=\"999\">✅ tail`;
  const want = `${button} real <tg-emoji emoji-id=\"999\">✅</tg-emoji> tail`;
  assert.equal(repairTgEmojiTags(input), want);
});

test("K boundary: tg-button-row containing a button body is byte-for-byte unchanged", () => {
  const row = "<tg-button-row><tg-button data=\"x\">a <tg-emoji emoji-id=\"1\">👍 b</tg-button></tg-button-row>";
  const input = `${row} real <tg-emoji emoji-id=\"999\">✅ tail`;
  const want = `${row} real <tg-emoji emoji-id=\"999\">✅</tg-emoji> tail`;
  assert.equal(repairTgEmojiTags(input), want);
});
