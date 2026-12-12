import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { repairTgEmojiTags } from "../repair.ts";
import {
  buildStagedExtension,
  cleanupDir,
  fileUrl,
  ivaRepo,
  pluginRoot,
  skipWithoutIva,
} from "./iva-core.ts";

test("iva-agent telegram-format: repair fixes the safety-pass balance", { skip: skipWithoutIva }, async () => {
  const format = await import(fileUrl(join(ivaRepo, "agent/lib/telegram-format.ts")));

  const broken = 'Проверка <tg-emoji emoji-id="123">👍 дальше слова';
  const repaired = repairTgEmojiTags(broken);

  assert.equal(
    format.sanitizeTelegramHtml(broken),
    'Проверка <tg-emoji emoji-id="123">👍 дальше слова</tg-emoji>',
    "control: without repair the safety pass puts the tail inside the tag",
  );
  assert.equal(
    format.sanitizeTelegramHtml(repaired),
    'Проверка <tg-emoji emoji-id="123">👍</tg-emoji> дальше слова',
  );
  assert.equal(format.needsRichMessage(repaired), true);

  const chunks = format.toTelegramHtmlChunks(repaired, 4096);
  assert.ok(chunks.length > 0);
  assert.ok(chunks.every((chunk: string) => chunk.length <= 4096));
});

test("iva-agent telegram-format: valid input and stripped ambiguous input stay stable", { skip: skipWithoutIva }, async () => {
  const format = await import(fileUrl(join(ivaRepo, "agent/lib/telegram-format.ts")));

  const valid = 'A <tg-emoji emoji-id="123">👍</tg-emoji> B';
  assert.equal(repairTgEmojiTags(valid), valid);
  assert.doesNotThrow(() => format.toTelegramHtmlChunks(valid));

  const ambiguous = '<tg-emoji emoji-id="123">plain text';
  const stripped = repairTgEmojiTags(ambiguous);
  assert.equal(stripped, "plain text");
  assert.equal(format.needsRichMessage(stripped), false);
  assert.deepEqual(format.toTelegramHtmlChunks(stripped), ["plain text"]);
});

test("iva-agent plugin-reader and plugin-build accept this folder without diagnostics", { skip: skipWithoutIva }, async () => {
  const reader = await import(fileUrl(join(ivaRepo, "agent/lib/plugin-reader.ts")));
  const build = await import(fileUrl(join(ivaRepo, "scripts/lib/plugin-build.ts")));

  const report = await reader.readPlugin(pluginRoot);
  assert.equal(report.manifest?.name, "tg-emoji-guard");
  assert.equal(report.manifest?.version, "0.1.0");
  assert.equal(report.code, true);
  assert.deepEqual(report.manifest?.extensions["sh.iva"], {});
  assert.deepEqual(report.diagnostics, []);
  assert.equal(build.pluginCodeProblem(pluginRoot, "tg-emoji-guard"), null);
});

test("iva-agent eve extension build produces a working outboundText handler", { skip: skipWithoutIva }, async (t) => {
  const { dir, codeDir } = buildStagedExtension();
  t.after(() => cleanupDir(dir));

  const entry = join(codeDir, "dist/index.mjs");
  assert.equal(existsSync(entry), true);
  assert.equal(existsSync(join(codeDir, "dist/extension/_manifest.json")), true);

  const built = await import(fileUrl(entry));
  const ext = built.default({});
  assert.equal(typeof ext.outboundText, "function");
  assert.equal(
    ext.outboundText('Готово <tg-emoji emoji-id="42">✅ хвост', { path: "chat", mode: "rich" }),
    'Готово <tg-emoji emoji-id="42">✅</tg-emoji> хвост',
  );
});
