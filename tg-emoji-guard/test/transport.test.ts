import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildStagedExtension,
  cleanupDir,
  fileUrl,
  ivaRepo,
  skipWithoutIva,
} from "./iva-core.ts";

type FakeCall = readonly ["rich" | "html" | "plain", string];

// This file runs in its own node:test process. Remove credentials and machine-specific
// variables while preserving runner variables and IVA_REPO.
const KEEP_ENV =
  /^(?:NODE_|IVA_REPO$|PATH$|HOME$|TMPDIR$|TMP$|TEMP$|SHELL$|LANG$|LC_[A-Z_]+$|TZ$|TERM$|USER$|LOGNAME$|PWD$|OLDPWD$|SHLVL$|_$)/u;
for (const key of Object.keys(process.env)) {
  if (!KEEP_ENV.test(key)) delete process.env[key];
}

function fakeTransport(
  calls: FakeCall[],
  options: { refuseHtml?: boolean; rich?: boolean } = {},
) {
  const base = {
    sendHtml: async (html: string) => {
      calls.push(["html", html] as const);
      return options.refuseHtml
        ? { ok: false as const, error: "synthetic markup refusal", retryPlain: true }
        : { ok: true as const };
    },
    sendPlain: async (text: string) => {
      calls.push(["plain", text] as const);
      return { ok: true as const };
    },
  };
  return options.rich === false
    ? base
    : {
        ...base,
        sendRich: async (markdown: string) => {
          calls.push(["rich", markdown] as const);
          return { ok: true as const };
        },
      };
}

function writePluginsState(
  dataDir: string,
  entry: { readonly enabled: boolean; readonly trusted: boolean },
): void {
  const custom = join(dataDir, "custom");
  mkdirSync(custom, { recursive: true });
  writeFileSync(
    join(custom, "plugins.json"),
    `${JSON.stringify({
      marketplaces: [],
      plugins: [
        {
          name: "tg-emoji-guard",
          source: "synthetic://tg-emoji-guard",
          ref: "",
          sha: "",
          digest: "",
          enabled: entry.enabled,
          trusted: entry.trusted,
          installedAt: "2026-12-13T00:00:00.000Z",
        },
      ],
    })}\n`,
  );
}

test(
  "iva-agent Outbox invokes built tg-emoji-guard when enabled+trusted and skips when untrusted",
  { skip: skipWithoutIva },
  async (t) => {
    const { dir: buildDir, codeDir } = buildStagedExtension();
    const dataDir = mkdtempSync(join(tmpdir(), "tg-emoji-guard-data-"));
    t.after(() => {
      cleanupDir(buildDir);
      cleanupDir(dataDir);
      delete process.env.ASSISTANT_DATA_DIR;
    });

    process.env.ASSISTANT_DATA_DIR = dataDir;
    const built = await import(fileUrl(join(codeDir, "dist/index.mjs")));
    const loaded = built.default({});
    const outbound = await import(fileUrl(join(ivaRepo, "agent/lib/outbound-text.ts")));
    const outbox = await import(fileUrl(join(ivaRepo, "agent/lib/outbox.ts")));
    outbound.registerOutboundTextHandler("tg-emoji-guard", loaded.outboundText);

    const input = 'Проверка <tg-emoji emoji-id="123">👍 дальше слова';

    // Untrusted: handler stays silent and text passes unchanged.
    writePluginsState(dataDir, { enabled: true, trusted: false });
    const untrustedCalls: FakeCall[] = [];
    const untrustedRes = await outbox.sendThroughOutbox(input, fakeTransport(untrustedCalls));
    assert.deepEqual(untrustedRes, { ok: true, delivered: 1, fellBack: false, error: "" });
    assert.deepEqual(untrustedCalls, [["rich", input]]);

    // Trusted + enabled: Outbox calls outboundText automatically before render/fallback.
    writePluginsState(dataDir, { enabled: true, trusted: true });
    const richCalls: FakeCall[] = [];
    const richRes = await outbox.sendThroughOutbox(input, fakeTransport(richCalls));
    assert.deepEqual(richRes, { ok: true, delivered: 1, fellBack: false, error: "" });
    assert.deepEqual(richCalls, [
      ["rich", 'Проверка <tg-emoji emoji-id="123">👍</tg-emoji> дальше слова'],
    ]);

    const htmlInput = '<tg-emoji emoji-id="123">👍 caption words';
    const htmlCalls: FakeCall[] = [];
    const htmlRes = await outbox.sendThroughOutbox(
      htmlInput,
      fakeTransport(htmlCalls, { rich: false }),
      { limit: 1024 },
    );
    assert.equal(htmlRes.ok, true);
    assert.deepEqual(htmlCalls, [
      ["html", '&lt;tg-emoji emoji-id="123"&gt;👍&lt;/tg-emoji&gt; caption words'],
    ]);

    const plainCalls: FakeCall[] = [];
    const plainRes = await outbox.sendThroughOutbox(
      htmlInput,
      fakeTransport(plainCalls, { refuseHtml: true, rich: false }),
      { limit: 1024 },
    );
    assert.equal(plainRes.ok, true);
    assert.equal(plainRes.fellBack, true);
    assert.deepEqual(plainCalls, [
      ["html", '&lt;tg-emoji emoji-id="123"&gt;👍&lt;/tg-emoji&gt; caption words'],
      ["plain", '<tg-emoji emoji-id="123">👍</tg-emoji> caption words'],
    ]);
  },
);
