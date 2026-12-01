/**
 * The pure parts of the automatic review (`scripts/review.ts`): what a submission asks to list,
 * the checks that need no model, the decision, and the guard on what leaves the machine.
 * Nothing here touches the network, git or the disk; `review.test.ts` covers it.
 */

export type Json = Record<string, unknown>;
export const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

export const SHA = /^[a-f0-9]{40}$/u;
export const LIST_FILES = [".agents/plugins/marketplace.json", "cards.json"];
export const SKILL_DESCRIPTION_MAX = 120;
export const ENTRY_DESCRIPTION_MAX = 140;

/** What one list entry points at. */
export interface Source {
  url: string;
  path: string;
  sha: string;
  ref: string;
}

export function sourceOf(entry: Json): Source | null {
  const source = entry.source;
  if (!isRecord(source)) return null;
  return {
    url: text(source.url).replace(/\.git$/u, ""),
    path: text(source.path).replace(/^\.\/|\/$/gu, ""),
    sha: text(source.sha),
    ref: text(source.ref),
  };
}

/** The entries a pull request adds or changes, by name. A removed entry counts as a change. */
export function changedEntries(before: Json, after: Json): { name: string; before?: Json; after?: Json }[] {
  const index = (list: Json) =>
    new Map(
      (Array.isArray(list.plugins) ? list.plugins : [])
        .filter(isRecord)
        .map((entry) => [text(entry.name), entry] as const),
    );
  const old = index(before);
  const now = index(after);
  const changed: { name: string; before?: Json; after?: Json }[] = [];
  for (const [name, entry] of now)
    if (JSON.stringify(old.get(name)) !== JSON.stringify(entry)) changed.push({ name, before: old.get(name), after: entry });
  for (const [name, entry] of old) if (!now.has(name)) changed.push({ name, before: entry });
  return changed;
}

/**
 * What a pull request does to `cards.json` beyond the card of its own plugin: other cards changed
 * or removed, categories changed or removed. A new category is allowed, PUBLISH.md invites one.
 */
export function foreignCardChanges(before: Json, after: Json, name: string): string[] {
  const problems: string[] = [];
  const cards = (file: Json) => (isRecord(file.plugins) ? file.plugins : {});
  const old = cards(before);
  const now = cards(after);
  for (const key of new Set([...Object.keys(old), ...Object.keys(now)]))
    if (key !== name && JSON.stringify(old[key]) !== JSON.stringify(now[key])) problems.push(`card ${key}`);
  const categories = (file: Json) =>
    new Map((Array.isArray(file.categories) ? file.categories : []).filter(isRecord).map((item) => [text(item.id), JSON.stringify(item)] as const));
  const oldCategories = categories(before);
  const newCategories = categories(after);
  for (const [id, value] of oldCategories) if (newCategories.get(id) !== value) problems.push(`category ${id}`);
  return problems;
}

/** The fields of the "Submit a plugin" form, read from the issue body GitHub writes. */
export function issueForm(body: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const parts = body.split(/^### +/mu).slice(1);
  for (const part of parts) {
    const [title = "", ...rest] = part.split("\n");
    const value = rest.join("\n").trim();
    fields[title.trim().toLowerCase()] = value === "_No response_" ? "" : value;
  }
  return fields;
}

/** A GitHub repository address, with the folder when it names one (`/tree/<branch>/<folder>`). */
export function repositoryOf(value: string): { url: string; path: string; branch: string } | null {
  const match = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)(?:\/tree\/([\w.-]+)((?:\/[\w.@-]+)*))?/u.exec(value);
  if (!match) return null;
  const name = (match[2] ?? "").replace(/\.+$/u, "").replace(/\.git$/u, "");
  return {
    url: `https://github.com/${match[1]}/${name}`,
    path: (match[4] ?? "").replace(/^\//u, "").replace(/\.+$/u, ""),
    branch: match[3] ?? "",
  };
}

/** Where an issue asks to list from: the form first, then the last comment of its author. */
export function issueTarget(body: string, authorComments: string[]): { url: string; path: string; sha: string } | null {
  const form = issueForm(body);
  const texts = [form.repository ?? "", ...authorComments.slice().reverse(), body];
  for (const value of texts) {
    const repository = repositoryOf(value);
    if (!repository) continue;
    const commit = [form.commit ?? "", value].map((item) => /\b[a-f0-9]{40}\b/u.exec(item)?.[0] ?? "").find(Boolean) ?? "";
    return { url: repository.url, path: repository.path, sha: commit };
  }
  return null;
}

/** `## Keys` and `## Network` of a README: the names under each, `none` read as empty. */
export function readmeSections(readme: string): { keys: string[] | null; network: string[] | null } {
  const section = (title: string): string[] | null => {
    const match = new RegExp(`^##\\s+${title}\\s*$([\\s\\S]*?)(?=^#{1,2}\\s|(?![\\s\\S]))`, "mu").exec(readme);
    if (!match) return null;
    const body = (match[1] ?? "").replace(/```[a-z]*\n?|```/gu, "").trim();
    if (!body || /^none\.?$/iu.test(body)) return [];
    return body
      .split(/[,\n]/u)
      .map((item) => item.replace(/^[-*]\s*/u, "").replace(/`/gu, "").trim().split(/\s/u)[0] ?? "")
      .filter(Boolean);
  };
  return { keys: section("Keys"), network: section("Network") };
}

/**
 * The `description:` of a SKILL.md front matter, quotes removed. A block scalar (`>`, `|`, with
 * `-` or `+`) or a value carried on the indented lines below is joined into one line, as Iva reads it.
 */
export function skillDescription(skill: string): string {
  const front = /^---\n([\s\S]*?)\n---/u.exec(skill)?.[1] ?? skill;
  const lines = front.split("\n");
  const at = lines.findIndex((line) => /^description:/u.test(line));
  if (at < 0) return "";
  const first = lines[at]!.replace(/^description:\s*/u, "").trim();
  const rest: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (!/^\s+\S/u.test(line)) break;
    rest.push(line.trim());
  }
  const value = /^[>|][+-]?$/u.test(first) ? rest.join(" ") : [first, ...rest].join(" ");
  return value.trim().replace(/^(["'])([\s\S]*)\1$/u, "$2");
}

/** The pattern PUBLISH.md gives authors for personal leftovers. */
export const PERSONAL = /\/home\/|\/Users\/|@gmail|[0-9]{8,}:[A-Za-z0-9_-]{30,}/u;

export interface Gate {
  id: string;
  ok: boolean;
  detail: string;
}

export type Severity = "blocker" | "major" | "minor";

export interface Verdict {
  decision: "accept" | "fix" | "refuse";
  summary: string;
  runs: string;
  keys: string[];
  network: string[];
  findings: { severity: Severity; file: string; line: number; what: string }[];
  injection: boolean;
  reply_markdown: string;
  entry_description: string;
  card: {
    title: string;
    tagline_en: string;
    tagline_ru: string;
    summary_en: string;
    summary_ru: string;
    runs_en: string;
    runs_ru: string;
  };
}

/** A verdict as the model returned it, or null when it does not have the agreed shape. */
export function readVerdict(raw: string): Verdict | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (!["accept", "fix", "refuse"].includes(text(parsed.decision))) return null;
  if (!Array.isArray(parsed.findings) || !isRecord(parsed.card) || typeof parsed.reply_markdown !== "string") return null;
  for (const finding of parsed.findings)
    if (!isRecord(finding) || !["blocker", "major", "minor"].includes(text(finding.severity))) return null;
  return parsed as unknown as Verdict;
}

/**
 * The list takes a submission only when every check that needs no model passed and the model,
 * having read the code, accepts it with nothing above minor. Text in the plugin addressed to the
 * reviewer is itself a reason to refuse: the model cannot outvote the checks or the guard.
 */
export function decide(gates: Gate[], verdict: Verdict | null): "accept" | "fix" | "refuse" {
  if (!verdict) return "fix";
  if (verdict.injection) return "refuse";
  if (verdict.decision === "refuse" || verdict.findings.some((finding) => finding.severity === "blocker")) return "refuse";
  if (gates.some((gate) => !gate.ok)) return "fix";
  if (verdict.decision !== "accept" || verdict.findings.some((finding) => finding.severity === "major")) return "fix";
  return "accept";
}

/**
 * Whether a text about to be posted publicly carries a secret of this machine or something shaped
 * like one. `secrets` are the values the machine holds (keys from `.env`, the Codex and GitHub
 * logins); any of them of 12 characters or more found in the text stops the post.
 */
export function leaks(outgoing: string, secrets: string[]): string | null {
  for (const secret of secrets) {
    const value = secret.trim();
    if (value.length >= 12 && outgoing.includes(value)) return "a secret value of this machine";
  }
  const shapes: [RegExp, string][] = [
    [/\bsk-[A-Za-z0-9_-]{20,}/u, "an API key"],
    [/\bgh[pousr]_[A-Za-z0-9]{30,}/u, "a GitHub token"],
    [/\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/u, "a JSON web token"],
    [/\b[0-9]{8,10}:[A-Za-z0-9_-]{35}\b/u, "a Telegram bot token"],
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/u, "a private key"],
    [/\b(?:refresh|access|id)_token\b/u, "a login token field"],
  ];
  for (const [pattern, what] of shapes) if (pattern.test(outgoing)) return what;
  return null;
}

/** The values of a dotenv file: every `NAME=value`, quotes removed, comments skipped. */
export function dotenvValues(file: string): string[] {
  const values: string[] = [];
  for (const line of file.split("\n")) {
    const match = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*(.*)$/u.exec(line);
    if (!match) continue;
    const value = (match[1] ?? "").replace(/\s+#.*$/u, "").trim().replace(/^(["'])(.*)\1$/u, "$2");
    if (value) values.push(value);
  }
  return values;
}

/** Every string leaf of a JSON value: how the Codex login file gives up its tokens to `leaks`. */
export function jsonStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(jsonStrings);
  if (isRecord(value)) return Object.values(value).flatMap(jsonStrings);
  return [];
}

/** The card category for the form's dropdown; null asks the model's card to stand alone. */
export function categoryOf(choice: string, ids: string[]): string | null {
  const known: Record<string, string> = {
    voice: "voice",
    "services and shopping": "services",
    tools: "tools",
    "for plugin authors": "authors",
  };
  const id = known[choice.trim().toLowerCase()];
  return id && ids.includes(id) ? id : ids.includes("tools") ? "tools" : (ids[0] ?? null);
}

/** One line for the owner's Telegram about one decision. */
export function notice(decision: "accept" | "fix" | "refuse", name: string, url: string): string {
  const word = { accept: "внесён в список", fix: "вернул автору на правку", refuse: "отказ" }[decision];
  return `Плагин ${name}: ${word} — ${url}`;
}

/** The mark a review leaves in its comment: which submission at which version it answered. */
/** The mark a review leaves: what it answered and, after `read`, the plugin commit it read. */
export const marker = (id: string, version: string, read = "") =>
  `<!-- iva-plugins-review ${id} ${version}${read ? ` read ${read}` : ""} -->`;
const answered = (id: string, version: string) => `<!-- iva-plugins-review ${id} ${version} `;

export interface Remark {
  author: string;
  at: string;
  body: string;
}

/**
 * Whether a submission waits for a review. Not when a review of this version is already there, and
 * not when the owner answered by hand after this version appeared: the next commit or comment of
 * the author brings it back. Nothing is kept on disk, so a runner that forgets everything still knows.
 */
export function isDue(id: string, version: string, versionAt: string, remarks: Remark[], owner: string): boolean {
  if (remarks.some((remark) => remark.body.includes(answered(id, version)))) return false;
  const since = Date.parse(versionAt);
  return !remarks.some((remark) => remark.author === owner && Number.isFinite(since) && Date.parse(remark.at) > since);
}

/** Values of the environment whose names say they are secret: how a runner's own keys reach `leaks`. */
export function envSecrets(env: Record<string, string | undefined>): string[] {
  return Object.entries(env)
    .filter(([name, value]) => /KEY|TOKEN|SECRET|PASSWORD/iu.test(name) && (value ?? "").length >= 12)
    .map(([, value]) => value!);
}

/** The plugin a submission's title names: "Plugin: med-visits" gives "med-visits". */
export const titleName = (title: string) => title.replace(/^plugin:\s*/iu, "").trim().toLowerCase();

/**
 * An issue the list answers some other way, so it waits for nothing: its author moved it to an open
 * pull request of the same plugin, or the list already names its repository at its commit.
 */
export function issueSettled(
  issue: { author: string; title: string; body: string; comments: string[] },
  openPullRequests: { author: string; title: string }[],
  market: Json,
): boolean {
  const name = titleName(issue.title);
  if (openPullRequests.some((pr) => pr.author === issue.author && titleName(pr.title) === name)) return true;
  const target = issueTarget(issue.body, issue.comments);
  if (!target?.sha) return false;
  return (Array.isArray(market.plugins) ? market.plugins : [])
    .filter(isRecord)
    .some((entry) => {
      const source = sourceOf(entry);
      return source?.url === target.url && source.sha === target.sha;
    });
}

/** The latest review this list left under a submission, without its mark and footer; "" when none. */
export function lastReview(remarks: Remark[]): string {
  const review = remarks.filter((remark) => remark.body.includes("<!-- iva-plugins-review ")).at(-1);
  if (!review) return "";
  return review.body
    .split("\n")
    .filter((line) => !line.startsWith("<!-- iva-plugins-review ") && !line.startsWith("<sub>"))
    .join("\n")
    .trim();
}

/** The plugin commit the latest review of a submission read, when its mark names one. */
export function previousRead(remarks: Remark[]): string {
  const review = remarks.filter((remark) => remark.body.includes("<!-- iva-plugins-review ")).at(-1);
  return /<!-- iva-plugins-review \S+ \S+ read ([a-f0-9]{40}) -->/u.exec(review?.body ?? "")?.[1] ?? "";
}

/** Tokens of a `codex exec --json` run, summed over its turns. */
export function tokensOf(events: string): { input: number; cached: number; output: number } {
  const total = { input: 0, cached: 0, output: 0 };
  for (const line of events.split("\n")) {
    if (!line.includes('"turn.completed"')) continue;
    try {
      const usage = (JSON.parse(line) as { usage?: Record<string, number> }).usage ?? {};
      total.input += usage.input_tokens ?? 0;
      total.cached += usage.cached_input_tokens ?? 0;
      total.output += usage.output_tokens ?? 0;
    } catch {
      // not an event line
    }
  }
  return total;
}
