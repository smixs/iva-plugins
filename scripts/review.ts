/**
 * The automatic review of this list:
 *
 *   node scripts/review.ts [--dry-run] [--only pr-1,issue-3] [--force] [--notify] [--out <dir>]
 *   node scripts/review.ts --recheck <name>      (a listed plugin read again; never posts)
 *
 * For every open pull request and "Plugin:" issue it has not seen at this version, it fetches the
 * author's code at the named commit into a folder of its own, runs the checks that need no model,
 * and hands the code to Codex (`review/BRIEF.md`, answer shaped by `review/verdict.schema.json`).
 * Accepted: a pull request is merged at the head that was read; an issue becomes the entry and
 * the card, merged the same way. Otherwise the author gets the review as a comment. Nothing from
 * the plugin is run. What was reviewed is read from the marks the reviews leave in their comments,
 * so nothing is kept on disk (`.github/workflows/review.yml` runs it on a fresh machine).
 * `--dry-run` writes the comments to disk and changes nothing on GitHub; `--force` reviews what
 * `--only` names even when it was answered; `--notify` also sends each line through `iva notify`.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import {
  ENTRY_DESCRIPTION_MAX,
  type Gate,
  type Json,
  LIST_FILES,
  PERSONAL,
  SHA,
  SKILL_DESCRIPTION_MAX,
  type Source,
  type Verdict,
  categoryOf,
  changedEntries,
  decide,
  foreignCardChanges,
  dotenvValues,
  envSecrets,
  isDue,
  issueSettled,
  lastReview,
  previousRead,
  tokensOf,
  titleName,
  isRecord,
  issueForm,
  issueTarget,
  jsonStrings,
  leaks,
  marker,
  notice,
  type Remark,
  readVerdict,
  readmeSections,
  skillDescription,
  sourceOf,
} from "./review-lib.ts";

const REPO = "smixs/iva-plugins";
const OWNER = "smixs";
const root = join(import.meta.dirname, "..");
const args = process.argv.slice(2);
// An argument it does not know stops the run: a misspelt --dry-run must never mean a live one.
const FLAGS = ["--dry-run", "--force", "--notify"];
const OPTIONS = ["--only", "--out", "--recheck"];
for (let at = 0; at < args.length; at++) {
  const arg = args[at]!;
  if (FLAGS.includes(arg)) continue;
  if (OPTIONS.includes(arg) && args[at + 1] && !args[at + 1]!.startsWith("--")) {
    at++;
    continue;
  }
  console.error(`review.ts: unknown or incomplete argument ${JSON.stringify(arg)}; flags ${FLAGS.join(" ")}, options ${OPTIONS.join(" ")} <value>`);
  process.exit(2);
}
const option = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? (args[at + 1] ?? "") : "";
};
const recheck = option("--recheck");
const dryRun = args.includes("--dry-run") || Boolean(recheck);
const force = args.includes("--force");
const notifyOwner = args.includes("--notify");
const only = option("--only").split(",").filter(Boolean);
const stateDir = process.env.IVA_PLUGINS_REVIEW_STATE ?? join(homedir(), ".local/state/iva-plugins-review");
const outDir = option("--out") || join(stateDir, "runs", new Date().toISOString().replace(/[:.]/gu, "-"));
const model = process.env.REVIEW_MODEL ?? "gpt-6.2-sol";
const effort = process.env.REVIEW_EFFORT ?? "high";
const ivaDir = process.env.IVA_DIR ?? join(homedir(), "iva");
const today = new Date().toISOString().slice(0, 10);

interface RunOptions { cwd?: string; input?: string; timeout?: number; env?: NodeJS.ProcessEnv }
function run(command: string, argv: string[], options: RunOptions = {}) {
  const result = spawnSync(command, argv, {
    cwd: options.cwd ?? root,
    input: options.input,
    encoding: "utf8",
    timeout: options.timeout ?? 180_000,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...(options.env ?? process.env), GIT_TERMINAL_PROMPT: "0" },
  });
  const err = `${result.stderr ?? ""}`.trim() || (result.error?.message ?? "");
  return { ok: result.status === 0, out: `${result.stdout ?? ""}`.trim(), err };
}
function must(command: string, argv: string[], options: RunOptions = {}) {
  const result = run(command, argv, options);
  if (!result.ok) throw new Error(`${command} ${argv.slice(0, 4).join(" ")}: ${result.err.slice(0, 400)}`);
  return result.out;
}
const ghJson = (argv: string[]): unknown => JSON.parse(must("gh", argv) || "null");
const git = (argv: string[], cwd = root) => must("git", argv, { cwd });
const readJson = (file: string): Json => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

// ---------------------------------------------------------------- what is waiting

interface Submission {
  id: string;
  kind: "pr" | "issue";
  number: number;
  url: string;
  author: string;
  title: string;
  body: string;
  comments: string[];
  remarks: Remark[];
  version: string;
  versionAt: string;
  head: string;
}

const login = (value: unknown) => (isRecord(value) ? String(value.login ?? "") : "");

/** When the body of an issue was last edited, if ever: an edit is a new version too. */
function editedAt(number: number): string {
  const query = `{repository(owner:"${REPO.split("/")[0]}",name:"${REPO.split("/")[1]}"){issue(number:${number}){lastEditedAt}}}`;
  const result = run("gh", ["api", "graphql", "-f", `query=${query}`, "-q", ".data.repository.issue.lastEditedAt // empty"]);
  return result.ok ? result.out : "";
}

function submission(kind: "pr" | "issue", raw: Json): Submission {
  const number = Number(raw.number);
  const author = login(raw.author);
  const body = String(raw.body ?? "");
  const view = ghJson([kind, "view", String(number), "-R", REPO, "--json", kind === "pr" ? "comments,commits,createdAt" : "comments,createdAt"]) as Json;
  const remarks: Remark[] = (Array.isArray(view.comments) ? view.comments : [])
    .filter(isRecord)
    .map((comment) => ({ author: login(comment.author), at: String(comment.createdAt ?? ""), body: String(comment.body ?? "") }));
  const own = remarks.filter((remark) => remark.author === author);
  const comments = own.map((remark) => remark.body);
  const head = kind === "pr" ? String(raw.headRefOid ?? "") : "";
  const version =
    kind === "pr" ? head : createHash("sha256").update([body, ...comments].join("\n\u0000")).digest("hex").slice(0, 16);
  const commits = Array.isArray(view.commits) ? view.commits.filter(isRecord) : [];
  const versionAt =
    kind === "pr"
      ? String(commits.at(-1)?.committedDate ?? view.createdAt ?? "")
      : [String(view.createdAt ?? ""), editedAt(number), ...own.map((remark) => remark.at)].filter(Boolean).sort().at(-1) ?? "";
  return { id: `${kind}-${number}`, kind, number, url: String(raw.url ?? ""), author, title: String(raw.title ?? ""), body, comments, remarks, version, versionAt, head };
}

/** A listed plugin as if it were submitted again by its form: how a listed commit is reread. */
function relisted(name: string): Submission {
  const market = JSON.parse(git(["show", "origin/main:.agents/plugins/marketplace.json"])) as Json;
  const entry = (Array.isArray(market.plugins) ? market.plugins : []).filter(isRecord).find((item) => item.name === name);
  const source = entry ? sourceOf(entry) : null;
  if (!source?.url) throw new Error(`${name} is not listed from a repository`);
  const body = `### Repository\n\n${source.url}${source.path ? `/tree/HEAD/${source.path}` : ""}\n\n### Commit\n\n${source.sha}\n`;
  return { id: `recheck-${name}`, kind: "issue", number: 0, url: source.url, author: "", title: `Plugin: ${name}`, body, comments: [], remarks: [], version: source.sha, versionAt: "", head: "" };
}

function waiting(): Submission[] {
  if (recheck) {
    git(["fetch", "-q", "origin", "main"]);
    return [relisted(recheck)];
  }
  const prFields = "number,title,body,url,author,headRefOid,state";
  const issueFields = "number,title,body,url,author,state,labels";
  const plugin = (kind: "pr" | "issue", raw: Json) =>
    kind === "pr" ||
    /^plugin:/iu.test(String(raw.title ?? "")) ||
    (Array.isArray(raw.labels) && raw.labels.some((label) => isRecord(label) && label.name === "plugin"));
  let found: (readonly ["pr" | "issue", Json])[];
  if (only.length)
    found = only.map((id) => {
      const [kind, number] = id.split("-");
      if ((kind !== "pr" && kind !== "issue") || !number) throw new Error(`--only takes pr-<n> or issue-<n>, not ${id}`);
      return [kind, ghJson([kind, "view", number, "-R", REPO, "--json", kind === "pr" ? prFields : issueFields]) as Json] as const;
    });
  else {
    const prs = ghJson(["pr", "list", "-R", REPO, "--state", "open", "--limit", "100", "--json", prFields]);
    const issues = ghJson(["issue", "list", "-R", REPO, "--state", "open", "--limit", "100", "--json", issueFields]);
    found = [
      ...(Array.isArray(prs) ? prs : []).filter(isRecord).map((raw) => ["pr", raw] as const),
      ...(Array.isArray(issues) ? issues : []).filter(isRecord).map((raw) => ["issue", raw] as const),
    ];
  }
  const items = found
    // Open plugin submissions of other people: the owner's own are the owner's to merge.
    .filter(([kind, raw]) => force || (String(raw.state ?? "OPEN").toUpperCase() === "OPEN" && plugin(kind, raw) && login(raw.author) !== OWNER))
    .map(([kind, raw]) => submission(kind, raw));
  if (force) return items;
  const openPullRequests = items.some((item) => item.kind === "issue")
    ? ((ghJson(["pr", "list", "-R", REPO, "--state", "open", "--limit", "100", "--json", "title,author"]) as Json[] | null) ?? []).map((pr) => ({ author: login(pr.author), title: String(pr.title ?? "") }))
    : [];
  const market = JSON.parse(git(["show", "origin/main:.agents/plugins/marketplace.json"])) as Json;
  return items.filter(
    (item) => isDue(item.id, item.version, item.versionAt, item.remarks, OWNER) && (item.kind === "pr" || !issueSettled(item, openPullRequests, market)),
  );
}

// ---------------------------------------------------------------- reading the code

/** One commit of a repository in an empty folder, fetched without any login: a private one fails. */
function fetchAt(url: string, commit: string, dir: string): string | null {
  mkdirSync(dir, { recursive: true });
  if (!run("git", ["init", "-q"], { cwd: dir }).ok) return null;
  const fetched = run("git", ["-c", "credential.helper=", "-c", "credential.https://github.com.helper=", "fetch", "-q", "--depth", "1", url, commit || "HEAD"], { cwd: dir, timeout: 600_000 });
  if (!fetched.ok || !run("git", ["checkout", "-q", "FETCH_HEAD"], { cwd: dir }).ok) return null;
  return run("git", ["rev-parse", "HEAD"], { cwd: dir }).out || null;
}

function walk(dir: string, visit: (path: string, isLink: boolean) => void): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const path = join(dir, entry.name);
    const isLink = lstatSync(path).isSymbolicLink();
    visit(path, isLink);
    if (entry.isDirectory() && !isLink) walk(path, visit);
  }
}

const IMAGE = /\.(png|jpe?g|gif|webp|ico|svg|avif)$/iu;
const CODE = /\.(m?[jt]sx?|cjs|py|sh|rb|go)$/iu;

function head(path: string, bytes = 8192): Buffer {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const read = readSync(fd, buffer, 0, bytes, 0);
    return buffer.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

/** The checks that need no model, on the plugin folder as fetched. */
function codeGates(pluginDir: string, repoDir: string, name: string): { gates: Gate[]; manifestName: string; readme: string } {
  const gates: Gate[] = [];
  const gate = (id: string, ok: boolean, detail: string) => gates.push({ id, ok, detail });
  const manifestPath = join(pluginDir, "plugin.json");
  const manifest = existsSync(manifestPath) ? readJson(manifestPath) : {};
  const manifestName = String(manifest.name ?? "");
  gate(
    "manifest",
    existsSync(manifestPath) && Boolean(manifestName) && (!name || manifestName === name),
    !existsSync(manifestPath) ? "no plugin.json in the plugin folder" : name && manifestName !== name ? `plugin.json names it ${JSON.stringify(manifestName)}, the entry ${JSON.stringify(name)}` : manifestName,
  );
  const license = [pluginDir, repoDir].some((dir) => existsSync(dir) && readdirSync(dir).some((file) => /^(licen[cs]e|copying)/iu.test(file)));
  gate("license", license, license ? "present" : "no LICENSE in the repository");
  const readmePath = join(pluginDir, "README.md");
  const readme = existsSync(readmePath) ? readFileSync(readmePath, "utf8") : "";
  const sections = readmeSections(readme);
  gate(
    "readme",
    Boolean(readme) && sections.keys !== null && sections.network !== null,
    !readme ? "no README.md in the plugin folder" : sections.keys === null || sections.network === null ? `README.md has no ${[sections.keys === null && "## Keys", sections.network === null && "## Network"].filter(Boolean).join(" and ")}` : "## Keys and ## Network present",
  );

  const personal: string[] = [];
  const links: string[] = [];
  const unreadable: string[] = [];
  const longSkills: string[] = [];
  let size = 0;
  if (existsSync(pluginDir))
    walk(pluginDir, (path, isLink) => {
      const where = relative(pluginDir, path);
      if (isLink) return void links.push(where);
      const stat = lstatSync(path);
      if (!stat.isFile()) return;
      size += stat.size;
      if (IMAGE.test(path)) return;
      const start = head(path);
      if (start.includes(0)) return void unreadable.push(`${where} (binary)`);
      if (stat.size > 2_000_000) return void unreadable.push(`${where} (${Math.round(stat.size / 1e6)} MB)`);
      const content = readFileSync(path, "utf8");
      const lines = content.split("\n");
      lines.forEach((line, index) => {
        if (personal.length < 10 && PERSONAL.test(line)) personal.push(`${where}:${index + 1}`);
      });
      if (CODE.test(path) && lines.some((line) => line.length > 2000)) unreadable.push(`${where} (minified)`);
      if (/(^|\/)SKILL\.md$/u.test(path)) {
        const description = skillDescription(content);
        if (description.length > SKILL_DESCRIPTION_MAX) longSkills.push(`${where}: ${description.length}`);
      }
    });
  gate("personal", personal.length === 0, personal.length ? `matches ${PERSONAL.source}: ${personal.join(", ")}` : "none");
  gate("symlinks", links.length === 0, links.length ? links.join(", ") : "none");
  gate("readable", unreadable.length === 0, unreadable.length ? unreadable.join(", ") : "text only");
  gate("skills", longSkills.length === 0, longSkills.length ? `descriptions over ${SKILL_DESCRIPTION_MAX}: ${longSkills.join(", ")}` : "fit");
  gate("size", size <= 50 * 1024 * 1024, `${Math.round(size / 1024)} KB`);
  return { gates, manifestName, readme };
}

function topicGate(url: string): Gate {
  const slug = url.replace("https://github.com/", "");
  const topics = run("gh", ["api", `repos/${slug}/topics`, "-q", ".names | join(\",\")"]);
  const ok = topics.ok && topics.out.split(",").includes("iva-plugin");
  return { id: "topic", ok, detail: ok ? "iva-plugin" : `topics: ${topics.out || "none"}` };
}

// ---------------------------------------------------------------- one review

interface Review {
  submission: Submission;
  name: string;
  source: Source | null;
  readme: string;
  gates: Gate[];
  verdict: Verdict | null;
  decision: "accept" | "fix" | "refuse" | "error";
  work: string;
  error: string;
  tokens: { input: number; cached: number; output: number } | null;
}

/**
 * Everything of Codex that reaches the network beside the model itself stays off: connectors
 * (`apps`), plugins, the browser, image generation and web search. With the read-only sandbox the
 * only way out of a review is its answer, and the answer passes the guard on secrets.
 */
const CLOSED = [
  ...["apps", "plugins", "remote_plugin", "browser_use", "browser_use_external", "in_app_browser", "image_generation"].flatMap((feature) => ["-c", `features.${feature}=false`]),
  "-c",
  'web_search="disabled"',
];

/**
 * Whether the Codex sandbox runs a command on this machine. Without it Codex cannot read the
 * plugin folder and falls back to what it can reach elsewhere; no review is decided that way.
 * (Ubuntu 24.04 with `kernel.apparmor_restrict_unprivileged_userns=1` stops bubblewrap.)
 */
function sandboxFailure(): string | null {
  const probe = join(stateDir, "sandbox-probe.txt");
  writeFileSync(probe, "sandbox ok\n");
  const result = run("codex", ["sandbox", "--", "cat", probe], { timeout: 60_000 });
  return result.ok && result.out.includes("sandbox ok") ? null : (result.err || result.out || `exit without output`).split("\n")[0]!.slice(0, 200);
}

let ivaCache = process.env.IVA_SOURCE ?? "";
function ivaSource(): string {
  if (ivaCache) return ivaCache;
  const dir = join(stateDir, "iva-agent");
  if (!existsSync(join(dir, ".git"))) must("git", ["clone", "-q", "--depth", "1", "https://github.com/smixs/iva-agent", dir], { timeout: 600_000 });
  else {
    must("git", ["fetch", "-q", "--depth", "1", "origin", "main"], { cwd: dir, timeout: 600_000 });
    must("git", ["reset", "-q", "--hard", "FETCH_HEAD"], { cwd: dir });
  }
  ivaCache = dir;
  return dir;
}

/** The list as it would be after the submission, exported from git: nothing in it is run. */
function exportTree(tree: string, dir: string): void {
  mkdirSync(dir, { recursive: true });
  const archive = spawnSync("git", ["archive", "--format=tar", tree], { cwd: root, maxBuffer: 256 * 1024 * 1024 });
  if (archive.status !== 0) throw new Error(`git archive ${tree}: ${archive.stderr}`);
  must("tar", ["-x", "-C", dir], { input: archive.stdout as unknown as string });
}

/** The list's own check, as it is on main, against a list folder. */
function listCheck(listDir: string): Gate {
  mkdirSync(join(listDir, "scripts"), { recursive: true });
  writeFileSync(join(listDir, "scripts/check.ts"), git(["show", "origin/main:scripts/check.ts"]) + "\n");
  const result = run("node", [join(listDir, "scripts/check.ts")], { cwd: listDir });
  return { id: "check", ok: result.ok, detail: result.ok ? result.out : (result.err || result.out).split("\n").slice(0, 8).join("; ") };
}

/**
 * A next round: `plugin/` keeps only the files changed since the commit the previous review read,
 * the files that review named, and the plugin's manifest, README and skill files; `changes.diff`
 * is the change. The whole checkout moves beside the working folder for the checks that need no model.
 */
function narrowToChanges(work: string, path: string, previous: string): void {
  const full = `${work}.full`;
  rmSync(full, { recursive: true, force: true });
  renameSync(join(work, "plugin"), full);
  const id = work.split("/").at(-1)!;
  const [before, after] = [`${id}.old/${path}`, `${id}.full/${path}`].map((dir) => dir.replace(/\/$/u, ""));
  const diff = run("git", ["diff", "--no-index", "--no-color", "--", before!, after!], { cwd: outDir });
  writeFileSync(join(work, "changes.diff"), diff.out.replaceAll(`${id}.old/`, "old/").replaceAll(`${id}.full/`, "plugin/") + "\n");
  const names = run("git", ["diff", "--no-index", "--name-only", "--", before!, after!], { cwd: outDir }).out.split("\n");
  const keep = new Set<string>();
  for (const name of names) if (name.startsWith(`${id}.full/`)) keep.add(name.slice(`${id}.full/`.length));
  const root = join(full, path);
  const inPlugin = (file: string) => (path ? `${path.replace(/\/$/u, "")}/${file}` : file);
  for (const file of ["plugin.json", "README.md", "mcp.json", "sh.iva/package.json"]) keep.add(inPlugin(file));
  if (existsSync(join(root, "skills")))
    for (const skill of readdirSync(join(root, "skills"))) keep.add(inPlugin(`skills/${skill}/SKILL.md`));
  for (const named of previous.match(/[\w@.+-]+(?:\/[\w@.+-]+)*\.[A-Za-z]{1,5}\b/gu) ?? []) {
    keep.add(named);
    keep.add(inPlugin(named));
  }
  for (const file of keep) {
    const from = join(full, file);
    if (!existsSync(from) || lstatSync(from).isSymbolicLink() || !lstatSync(from).isFile()) continue;
    mkdirSync(join(work, "plugin", file, ".."), { recursive: true });
    copyFileSync(from, join(work, "plugin", file));
  }
  rmSync(`${work}.old`, { recursive: true, force: true });
}

function reviewOne(item: Submission): Review {
  const work = join(outDir, item.id);
  for (const dir of [work, `${work}.full`, `${work}.old`]) rmSync(dir, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const review: Review = { submission: item, name: "", source: null, readme: "", gates: [], verdict: null, decision: "error", work, error: "", tokens: null };
  try {
    const gates: Gate[] = [];
    let entry: Json | undefined;
    let oldSource: Source | null = null;
    let category = "";
    let oldKind = "";

    if (item.kind === "pr") {
      git(["fetch", "-q", "origin", "main", `+refs/pull/${item.number}/head:refs/review/${item.id}`]);
      const merged = run("git", ["merge-tree", "--write-tree", "origin/main", `refs/review/${item.id}`]);
      gates.push({ id: "mergeable", ok: merged.ok, detail: merged.ok ? "merges into main" : "conflicts with main: rebase on main" });
      // What the pull request itself changes: against main when it merges, else against where it branched.
      const base = merged.ok ? "origin/main" : git(["merge-base", "origin/main", `refs/review/${item.id}`]);
      const files = git(["diff", "--name-only", `origin/main...refs/review/${item.id}`]).split("\n").filter(Boolean);
      const extra = files.filter((file) => !LIST_FILES.includes(file));
      gates.push({ id: "files", ok: extra.length === 0, detail: extra.length ? `changes outside the two list files: ${extra.join(", ")}` : files.join(", ") });
      // Codex reads the rules from the list as it would be; a conflicting one is read from main.
      exportTree(merged.ok ? merged.out.split("\n")[0]! : "origin/main", join(work, "list"));
      const show = (ref: string, file: string) => JSON.parse(run("git", ["show", `${ref}:${file}`]).out || "{}") as Json;
      const before = show(base, ".agents/plugins/marketplace.json");
      const proposed = (file: string) => (merged.ok ? readJson(join(work, "list", file)) : show(`refs/review/${item.id}`, file));
      const after = proposed(".agents/plugins/marketplace.json");
      const changed = changedEntries(before, after);
      const one = changed.length === 1 && changed[0]!.after !== undefined;
      gates.push({ id: "one-plugin", ok: one, detail: one ? changed[0]!.name : `entries changed: ${changed.map((change) => change.name).join(", ") || "none"}` });
      if (changed[0]) {
        review.name = changed[0].name;
        entry = changed[0].after;
        oldSource = changed[0].before ? sourceOf(changed[0].before) : null;
      }
      const foreign = foreignCardChanges(show(base, "cards.json"), proposed("cards.json"), review.name);
      gates.push({ id: "cards", ok: foreign.length === 0, detail: foreign.length ? `changes beyond this plugin's card: ${foreign.join(", ")}` : "its own card only" });
      if (merged.ok) gates.push(listCheck(join(work, "list")));
      review.source = entry ? sourceOf(entry) : null;
      const external = Boolean(review.source?.url.startsWith("https://github.com/"));
      gates.push({ id: "source", ok: external, detail: external ? review.source!.url : "the entry does not point at a GitHub repository of the author" });
      if (review.source && !external) review.source = null;
      if (review.source) gates.push({ id: "pinned", ok: SHA.test(review.source.sha) && !review.source.ref, detail: review.source.sha ? `sha ${review.source.sha}${review.source.ref ? `, ref ${review.source.ref}` : ""}` : `no sha, ref ${review.source.ref || "none"}` });
    } else {
      git(["fetch", "-q", "origin", "main"]);
      exportTree("origin/main", join(work, "list"));
      const target = issueTarget(item.body, item.comments);
      category = issueForm(item.body).category ?? "";
      if (target) review.source = { url: target.url, path: target.path, sha: target.sha, ref: "" };
      gates.push({ id: "repository", ok: Boolean(target), detail: target ? target.url : "no public GitHub repository named" });
    }

    let pluginDir = "";
    if (review.source) {
      const fetched = fetchAt(review.source.url, review.source.sha || review.source.ref, join(work, "plugin"));
      gates.push({ id: "fetched", ok: Boolean(fetched), detail: fetched ? `${review.source.url} at ${fetched}` : `cannot fetch ${review.source.url} anonymously` });
      if (fetched) {
        review.source.sha = fetched;
        pluginDir = join(work, "plugin", review.source.path);
        const code = codeGates(pluginDir, join(work, "plugin"), review.name);
        review.name ||= code.manifestName;
        review.readme = code.readme;
        gates.push(...code.gates, topicGate(review.source.url));
        if (item.kind === "issue" && review.name && !item.id.startsWith("recheck-")) {
          const listed = changedEntries({}, JSON.parse(git(["show", "origin/main:.agents/plugins/marketplace.json"])) as Json).some((change) => change.name === review.name);
          gates.push({ id: "name-free", ok: !listed, detail: listed ? `${review.name} is listed already: a new version is a pull request that moves its sha` : review.name });
        }
      }
      // The next round gets only what changed since the commit the previous review read; a first
      // one that moves a listed entry reads what changed since the listed commit.
      const earlier = fetched ? previousRead(item.remarks) : "";
      if (earlier && fetchAt(review.source.url, earlier, `${work}.old`)) {
        oldKind = "previous review";
        narrowToChanges(work, review.source.path, lastReview(item.remarks));
      } else if (oldSource?.sha && oldSource.url === review.source.url && fetchAt(oldSource.url, oldSource.sha, join(work, "old"))) oldKind = "listed";
    }
    review.gates = gates;

    // Iva's source is for the first read; a next round judges the change against that read.
    if (oldKind !== "previous review") symlinkSync(ivaSource(), join(work, "iva"));
    const facts = {
      kind: item.kind,
      url: item.url,
      author: item.author,
      title: item.title,
      name: review.name,
      entry: entry ?? null,
      repository: review.source?.url ?? "",
      commit: review.source?.sha ?? "",
      plugin_path: review.source?.path ?? "",
      old_commit: oldKind === "listed" ? run("git", ["rev-parse", "HEAD"], { cwd: join(work, "old") }).out : oldKind ? previousRead(item.remarks) : "",
      old_is: oldKind,
      plugin_folder: oldKind === "previous review" ? "changed files only" : "whole",
      category,
      gates,
    };
    writeFileSync(join(work, "facts.json"), JSON.stringify(facts, null, 2) + "\n");
    writeFileSync(
      join(work, "submission.md"),
      [
        `# ${item.title}`, "", `${item.url} by @${item.author}`, "", item.body, "",
        "## Comments by the author", "", ...item.comments.map((comment) => `---\n\n${comment}\n`),
        ...(lastReview(item.remarks) ? ["", "## The previous review of this submission", "", lastReview(item.remarks)] : []),
      ].join("\n"),
    );

    const brief = readFileSync(join(root, "review/BRIEF.md"), "utf8");
    const prompt = `${brief}\n\n## This submission\n\n${item.id}: ${item.url}. The working folder is ${work}. Answer with the JSON only.\n`;
    const codex = run(
      "codex",
      ["exec", "--json", "-s", "read-only", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", ...CLOSED, "-c", 'shell_environment_policy.inherit="core"', "-C", work, "-m", model, "-c", `model_reasoning_effort=${effort}`, "--output-schema", join(root, "review/verdict.schema.json"), "-o", join(work, "verdict.json"), "-"],
      // Codex needs its own key and nothing that can write to GitHub.
      { cwd: work, input: prompt, timeout: 40 * 60_000, env: { ...process.env, GH_TOKEN: undefined, GITHUB_TOKEN: undefined } },
    );
    writeFileSync(join(work, "codex.log"), `${codex.out}\n\n--- stderr\n${codex.err}\n`);
    review.tokens = tokensOf(codex.out);
    review.verdict = existsSync(join(work, "verdict.json")) ? readVerdict(readFileSync(join(work, "verdict.json"), "utf8")) : null;
    if (!review.verdict) {
      review.error = codex.ok ? "Codex answered without the agreed shape" : `Codex failed: ${codex.err.split("\n").slice(-3).join(" ")}`;
      return review;
    }
    review.decision = decide(gates, review.verdict);
  } catch (error) {
    review.error = error instanceof Error ? error.message : String(error);
  }
  return review;
}

// ---------------------------------------------------------------- what goes out

function comment(review: Review): string {
  const verdict = review.verdict!;
  const where = review.source ? `\`${review.source.url.replace("https://github.com/", "")}${review.source.path ? `/${review.source.path}` : ""}\` at \`${review.source.sha.slice(0, 12)}\`` : "the text of this submission";
  const failed = review.gates.filter((gate) => !gate.ok);
  const outcome = { accept: "accepted", fix: "needs changes", refuse: "refused" }[review.decision as "accept" | "fix" | "refuse"];
  return [
    `**Automatic review of ${where}: ${outcome}.**`,
    "",
    verdict.reply_markdown.trim(),
    ...(failed.length && review.decision !== "accept"
      ? ["", "<details><summary>Checks that need no model</summary>", "", ...failed.map((gate) => `- \`${gate.id}\`: ${gate.detail}`), "", "</details>"]
      : []),
    "",
    "<sub>Codex reads the code at the named commit by [review/BRIEF.md](https://github.com/smixs/iva-plugins/blob/main/review/BRIEF.md). A new commit, or a comment here with the repository and the commit, starts the review again.</sub>",
    marker(review.submission.id, review.submission.version, review.source?.sha ?? ""),
  ].join("\n");
}

function machineSecrets(): string[] {
  const values: string[] = [];
  const env = join(ivaDir, ".env");
  if (existsSync(env)) values.push(...dotenvValues(readFileSync(env, "utf8")));
  const auth = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "auth.json");
  if (existsSync(auth)) values.push(...jsonStrings(readJson(auth)));
  const token = run("gh", ["auth", "token"]);
  if (token.ok) values.push(token.out);
  values.push(...envSecrets(process.env));
  return values;
}

/** The author's open issues for a plugin that a pull request has just listed: answered, so closed. */
function closeIssuesOf(pr: Submission): void {
  const issues = ghJson(["issue", "list", "-R", REPO, "--state", "open", "--author", pr.author, "--json", "number,title"]);
  for (const issue of (Array.isArray(issues) ? issues : []).filter(isRecord))
    if (titleName(String(issue.title ?? "")) === titleName(pr.title)) {
      const closed = run("gh", ["issue", "close", String(issue.number), "-R", REPO, "--comment", `Listed through #${pr.number}.`]);
      if (!closed.ok) console.error(`issue ${issue.number}: ${closed.err}`);
    }
}

/** The entry and the card an accepted issue becomes, merged as one pull request. */
function listIssue(review: Review): string {
  const verdict = review.verdict!;
  const source = review.source!;
  const branch = `plugin/${review.name}-${source.sha.slice(0, 7)}`;
  const dir = join(review.work, "branch");
  git(["worktree", "add", "-q", "--detach", dir, "origin/main"]);
  try {
    const marketPath = join(dir, ".agents/plugins/marketplace.json");
    const market = readJson(marketPath);
    const plugins = Array.isArray(market.plugins) ? market.plugins : [];
    plugins.push({
      name: review.name,
      source: source.path ? { source: "git-subdir", url: source.url, path: source.path, sha: source.sha } : { source: "url", url: source.url, sha: source.sha },
      description: verdict.entry_description.trim().slice(0, ENTRY_DESCRIPTION_MAX),
    });
    market.plugins = plugins;
    writeFileSync(marketPath, JSON.stringify(market, null, 2) + "\n");
    const cardsPath = join(dir, "cards.json");
    const cards = readJson(cardsPath);
    const ids = (Array.isArray(cards.categories) ? cards.categories : []).filter(isRecord).map((category) => String(category.id));
    const sections = readmeSections(review.readme);
    const profile = run("gh", ["api", `users/${review.submission.author}`, "-q", ".name // empty"]);
    const card = verdict.card;
    (cards.plugins as Json)[review.name] = {
      title: card.title,
      tagline: { en: card.tagline_en, ru: card.tagline_ru },
      category: categoryOf(issueForm(review.submission.body).category ?? "", ids),
      author: { name: profile.out || review.submission.author, github: review.submission.author },
      repository: source.url,
      added: today,
      summary: { en: card.summary_en, ru: card.summary_ru },
      runs: { en: card.runs_en, ru: card.runs_ru },
      keys: (sections.keys ?? []).filter((key) => /^[A-Z][A-Z0-9_]*$/u.test(key)),
      network: (sections.network ?? []).filter((host) => /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/u.test(host)),
    };
    writeFileSync(cardsPath, JSON.stringify(cards, null, 2) + "\n");
    const check = run("node", ["scripts/check.ts"], { cwd: dir });
    if (!check.ok) throw new Error(`the entry from the issue fails the list check: ${check.err.split("\n").slice(0, 4).join("; ")}`);
    git(["add", ...LIST_FILES], dir);
    git(["commit", "-q", "-m", `Plugin: ${review.name}`, "-m", `${source.url} at ${source.sha}, from #${review.submission.number}.`], dir);
    const commit = git(["rev-parse", "HEAD"], dir);
    git(["push", "-q", "origin", `HEAD:refs/heads/${branch}`], dir);
    const url = must("gh", ["pr", "create", "-R", REPO, "--head", branch, "--base", "main", "--title", `Plugin: ${review.name}`, "--body", `Closes #${review.submission.number}. Automatic review: ${source.url} at ${source.sha}.`]);
    must("gh", ["pr", "merge", url, "-R", REPO, "--squash", "--delete-branch", "--match-head-commit", commit]);
    return url;
  } finally {
    run("git", ["worktree", "remove", "--force", dir]);
  }
}

// ---------------------------------------------------------------- the run

function report(lines: string[]): void {
  for (const line of lines) console.log(line);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary && lines.length) writeFileSync(summary, lines.map((line) => `- ${line}`).join("\n") + "\n", { flag: "a" });
  if (lines.length && notifyOwner && !dryRun) {
    const sent = run("iva", ["notify", lines.join("\n")], { cwd: ivaDir });
    if (!sent.ok) console.error(`iva notify: ${sent.err}`);
  }
}

function main(): void {
  mkdirSync(stateDir, { recursive: true });
  const lock = join(stateDir, "lock");
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, "utf8"));
    if (pid && run("kill", ["-0", String(pid)]).ok) return console.log(`another review runs (pid ${pid})`);
  }
  writeFileSync(lock, String(process.pid));
  try {
    const items = waiting();
    if (!items.length) return console.log("nothing waits");
    const broken = sandboxFailure();
    if (broken) {
      report([`Проверка плагинов стоит: песочница Codex не запускает команды на этой машине (${broken}). Ждут: ${items.map((item) => item.url).join(", ")}`]);
      process.exitCode = 3;
      return;
    }
    mkdirSync(outDir, { recursive: true });
    const secrets = dryRun ? [] : machineSecrets();
    const lines: string[] = [];
    for (const item of items) {
      const review = reviewOne(item);
      const name = review.name || item.title.replace(/^plugin:\s*/iu, "") || item.id;
      const counts = ["blocker", "major", "minor"].map((severity) => review.verdict?.findings.filter((finding) => finding.severity === severity).length ?? 0);
      const failed = review.gates.filter((gate) => !gate.ok).map((gate) => gate.id);
      const tokens = review.tokens ? `tokens in ${review.tokens.input} (cached ${review.tokens.cached}) out ${review.tokens.output}` : "no tokens";
      console.log(`${item.id} ${name}: ${review.decision}${review.error ? ` (${review.error})` : ""}; checks failed: ${failed.join(",") || "none"}; findings b/m/m ${counts.join("/")}; ${tokens}; ${review.work}`);
      if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${item.id} ${name}: ${review.decision}, ${tokens}\n`, { flag: "a" });
      writeFileSync(join(review.work, "review.json"), JSON.stringify({ ...review, submission: { ...item, body: undefined, remarks: undefined } }, null, 2) + "\n");
      if (review.decision === "error") {
        // No comment: the next run tries again, and a failed run is what the owner hears about.
        lines.push(`Плагин ${name}: проверка не прошла (${review.error.slice(0, 200)}) — ${item.url}`);
        process.exitCode = 1;
        continue;
      }
      const text = comment(review);
      writeFileSync(join(review.work, "comment.md"), text + "\n");
      if (dryRun) continue;
      const leak = leaks(text, secrets);
      if (leak) {
        lines.push(`Плагин ${name}: ответ автору не отправлен, в нём ${leak} — ${item.url}`);
        process.exitCode = 1;
        continue;
      }
      try {
        // Accepted: merged at the head that was read first, so a failed merge never says "accepted".
        let url = item.url;
        if (review.decision === "accept")
          if (item.kind === "pr") must("gh", ["pr", "merge", String(item.number), "-R", REPO, "--squash", "--match-head-commit", item.head]);
          else url = listIssue(review);
        must("gh", [item.kind, "comment", String(item.number), "-R", REPO, "--body-file", join(review.work, "comment.md")]);
        if (review.decision === "accept" && item.kind === "pr") closeIssuesOf(item);
        lines.push(notice(review.decision, name, url));
      } catch (error) {
        lines.push(`Плагин ${name}: ${review.decision === "accept" ? "принят, но не влит" : "ответ не отправлен"} (${error instanceof Error ? error.message.slice(0, 200) : String(error)}) — ${item.url}`);
        process.exitCode = 1;
      }
    }
    report(lines);
  } finally {
    rmSync(lock, { force: true });
  }
}

main();
