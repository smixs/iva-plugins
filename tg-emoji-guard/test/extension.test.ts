import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { join } from "node:path";
import { pluginRoot } from "./iva-core.ts";

test("Extension declares the real outboundText capability", () => {
  const source = readFileSync(
    join(pluginRoot, "sh.iva/extension/extension.ts"),
    "utf8",
  );
  assert.match(source, /export \{ repairTgEmojiTags \}/u);
  assert.match(source, /outboundText: OutboundTextHandler/u);
  assert.match(source, /outboundText,/u);
  assert.doesNotMatch(
    source,
    /outboundHook: false|defineHook|events\s*:|message\.sent|sendThroughOutbox/u,
  );
});

test("Extension package publish surface excludes test and integration materials", () => {
  const pkg = JSON.parse(
    readFileSync(join(pluginRoot, "sh.iva/package.json"), "utf8"),
  ) as { files?: unknown; eve?: { extension?: unknown } };
  assert.deepEqual(pkg.files, ["extension", "dist"]);
  assert.deepEqual(pkg.eve?.extension, {
    source: "./extension",
    dist: "./dist/extension",
  });
});
