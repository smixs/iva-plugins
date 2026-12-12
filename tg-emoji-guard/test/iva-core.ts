import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const pluginRoot = fileURLToPath(new URL("..", import.meta.url));
export const ivaRepo = process.env.IVA_REPO ? resolve(process.env.IVA_REPO) : "";
export const eveBin = ivaRepo ? join(ivaRepo, "packages/iva-core/bin/eve.js") : "";
export const skipWithoutIva =
  ivaRepo && existsSync(eveBin) && existsSync(join(ivaRepo, "agent/lib/outbox.ts"))
    ? false
    : "set IVA_REPO to an Iva checkout with outboundText support";

export function fileUrl(path: string): string {
  return pathToFileURL(path).href;
}

export function cleanupDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

/** Stage a clean copy of the plugin and build its sh.iva extension with IVA_REPO's eve. */
export function buildStagedExtension(): { readonly dir: string; readonly codeDir: string } {
  const dir = mkdtempSync(join(tmpdir(), "tg-emoji-guard-build-"));
  const pluginCopy = join(dir, "tg-emoji-guard");
  cpSync(pluginRoot, pluginCopy, {
    recursive: true,
    filter: (source) => !/(^|[\\/])(node_modules|dist)$/u.test(source),
  });
  mkdirSync(join(dir, "node_modules"), { recursive: true });
  symlinkSync(join(ivaRepo, "packages/iva-core"), join(dir, "node_modules/eve"), "dir");
  const codeDir = join(pluginCopy, "sh.iva");
  execFileSync(process.execPath, [eveBin, "extension", "build"], {
    cwd: codeDir,
    stdio: "pipe",
  });
  return { dir, codeDir };
}
