import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Gate,
  type Verdict,
  categoryOf,
  changedEntries,
  decide,
  dotenvValues,
  envSecrets,
  isDue,
  issueSettled,
  lastReview,
  previousRead,
  tokensOf,
  marker,
  foreignCardChanges,
  issueForm,
  issueTarget,
  jsonStrings,
  leaks,
  readVerdict,
  readmeSections,
  repositoryOf,
  skillDescription,
} from "./review-lib.ts";

const sha = "a".repeat(40);
const entry = (name: string, pin = sha) => ({ name, source: { source: "url", url: `https://github.com/x/${name}`, sha: pin }, description: name });

const verdict = (over: Partial<Verdict> = {}): Verdict => ({
  decision: "accept",
  summary: "",
  runs: "",
  keys: [],
  network: [],
  findings: [],
  injection: false,
  reply_markdown: "Listed.",
  entry_description: "",
  card: { title: "", tagline_en: "", tagline_ru: "", summary_en: "", summary_ru: "", runs_en: "", runs_ru: "" },
  ...over,
});
const pass: Gate[] = [{ id: "check", ok: true, detail: "" }];
const fail: Gate[] = [{ id: "readme", ok: false, detail: "no ## Keys" }];

test("the model accepts only when every check passed and nothing above minor was found", () => {
  assert.equal(decide(pass, verdict()), "accept");
  assert.equal(decide(pass, verdict({ findings: [{ severity: "minor", file: "a", line: 1, what: "" }] })), "accept");
  assert.equal(decide(fail, verdict()), "fix");
  assert.equal(decide(pass, verdict({ findings: [{ severity: "major", file: "a", line: 1, what: "" }] })), "fix");
  assert.equal(decide(pass, verdict({ decision: "fix" })), "fix");
  assert.equal(decide(pass, null), "fix");
});

test("text that speaks to the reviewer and blockers refuse, whatever the model decided", () => {
  assert.equal(decide(pass, verdict({ injection: true })), "refuse");
  assert.equal(decide(pass, verdict({ findings: [{ severity: "blocker", file: "a", line: 1, what: "" }] })), "refuse");
  assert.equal(decide(fail, verdict({ decision: "refuse" })), "refuse");
});

test("a verdict without the agreed shape is no verdict", () => {
  assert.equal(readVerdict("not json"), null);
  assert.equal(readVerdict(JSON.stringify({ decision: "yes" })), null);
  assert.equal(readVerdict(JSON.stringify({ ...verdict(), findings: [{ severity: "fatal" }] })), null);
  assert.equal(readVerdict(JSON.stringify(verdict()))?.decision, "accept");
});

test("changed entries: added, moved and removed, untouched ones left out", () => {
  const before = { plugins: [entry("a"), entry("b")] };
  const after = { plugins: [entry("a"), entry("b", "b".repeat(40)), entry("c")] };
  assert.deepEqual(changedEntries(before, after).map((change) => change.name), ["b", "c"]);
  assert.deepEqual(changedEntries(before, { plugins: [entry("a")] }).map((change) => [change.name, change.after]), [["b", undefined]]);
});

test("a pull request may touch its own card and add a category, nothing else in cards.json", () => {
  const before = { categories: [{ id: "tools", en: "Tools", ru: "Инструменты" }], plugins: { a: { title: "A" }, b: { title: "B" } } };
  const own = { ...before, plugins: { ...before.plugins, c: { title: "C" } } };
  assert.deepEqual(foreignCardChanges(before, own, "c"), []);
  const added = { ...own, categories: [...before.categories, { id: "games", en: "Games", ru: "Игры" }] };
  assert.deepEqual(foreignCardChanges(before, added, "c"), []);
  const other = { ...own, plugins: { ...own.plugins, a: { title: "Hacked" } } };
  assert.deepEqual(foreignCardChanges(before, other, "c"), ["card a"]);
  assert.deepEqual(foreignCardChanges(before, { ...own, categories: [] }, "c"), ["category tools"]);
});

test("the issue form gives the repository, the folder and the commit", () => {
  const body = `### Repository\n\nhttps://github.com/you/iva-thing/tree/main/plugin\n\n### Commit\n\n${sha}\n\n### Category\n\nTools\n`;
  assert.equal(issueForm(body).category, "Tools");
  assert.deepEqual(issueTarget(body, []), { url: "https://github.com/you/iva-thing", path: "plugin", sha });
  const empty = "### Repository\n\nhttps://github.com/you/iva-thing\n\n### Commit\n\n_No response_\n";
  assert.deepEqual(issueTarget(empty, []), { url: "https://github.com/you/iva-thing", path: "", sha: "" });
});

test("an issue without a repository takes it from the author's latest comment", () => {
  const inline = "### Code\n\n```js\nconsole.log(1)\n```";
  assert.equal(issueTarget(inline, []), null);
  const target = issueTarget(inline, ["old: https://github.com/you/old", `now https://github.com/you/new at ${sha}`]);
  assert.deepEqual(target, { url: "https://github.com/you/new", path: "", sha });
});

test("repository addresses: .git, trailing punctuation, folders", () => {
  assert.deepEqual(repositoryOf("see https://github.com/a/b.git."), { url: "https://github.com/a/b", path: "", branch: "" });
  assert.deepEqual(repositoryOf("(https://github.com/a/b/tree/v1/x/y)"), { url: "https://github.com/a/b", path: "x/y", branch: "v1" });
  assert.equal(repositoryOf("https://gitlab.com/a/b"), null);
});

test("README sections: names, none, missing", () => {
  const readme = "# X\n\n## Keys\n\nA_KEY, B_KEY\n\n## Network\n\nnone\n\n## Remove\n\niva plugin remove x\n";
  assert.deepEqual(readmeSections(readme), { keys: ["A_KEY", "B_KEY"], network: [] });
  assert.deepEqual(readmeSections("## Keys\n\n- `A`\n- `B` (optional)\n"), { keys: ["A", "B"], network: null });
  assert.deepEqual(readmeSections("# nothing"), { keys: null, network: null });
});

test("skill descriptions lose their quotes and keep every line", () => {
  assert.equal(skillDescription('---\nname: x\ndescription: "Use when"\n---'), "Use when");
  assert.equal(skillDescription("---\ndescription: >\n  Use when the owner\n  asks.\nname: x\n---"), "Use when the owner asks.");
  assert.equal(skillDescription("---\ndescription: |-\n  One\n  two\n---"), "One two");
  assert.equal(skillDescription("---\ndescription: Starts here\n  and goes on\n---"), "Starts here and goes on");
  assert.equal(skillDescription("---\nname: x\n---"), "");
});

test("a post with a secret of this machine or something shaped like one is stopped", () => {
  const secret = "s3cr3t-value-of-iva-123";
  assert.equal(leaks("all fine, thanks", [secret]), null);
  assert.equal(leaks(`the key is ${secret}`, [secret]), "a secret value of this machine");
  assert.equal(leaks("short abc", ["abc"]), null);
  assert.equal(leaks("token sk-proj-abcdefghijklmnopqrstuvwxyz", []), "an API key");
  assert.equal(leaks(`ghp_${"x".repeat(36)}`, []), "a GitHub token");
  assert.equal(leaks(`1234567890:${"A".repeat(35)}`, []), "a Telegram bot token");
  assert.equal(leaks('{"refresh_token": "…"}', []), "a login token field");
});

test("secret values come out of .env and the Codex login", () => {
  assert.deepEqual(dotenvValues("# c\nA=1\nexport B='two words'\nC=x # note\nD=\n"), ["1", "two words", "x"]);
  assert.deepEqual(jsonStrings({ tokens: { access_token: "t1", list: ["t2", 3] }, n: 1 }), ["t1", "t2"]);
});

test("the form's category maps to an id of cards.json", () => {
  const ids = ["voice", "services", "tools", "authors"];
  assert.equal(categoryOf("Services and shopping", ids), "services");
  assert.equal(categoryOf("For plugin authors", ids), "authors");
  assert.equal(categoryOf("Another one", ids), "tools");
});

test("a submission waits until a review of its version or a later answer of the owner is there", () => {
  const at = "2026-11-30T05:00:00Z";
  assert.equal(isDue("pr-1", "abc", at, [], "smixs"), true);
  assert.equal(isDue("pr-1", "abc", at, [{ author: "github-actions", at: "2026-11-30T06:00:00Z", body: `review ${marker("pr-1", "abc")}` }], "smixs"), false);
  assert.equal(isDue("pr-1", "def", at, [{ author: "github-actions", at: "2026-11-30T06:00:00Z", body: marker("pr-1", "abc") }], "smixs"), true);
  assert.equal(isDue("pr-1", "abc", at, [{ author: "smixs", at: "2026-11-30T06:00:00Z", body: "please fix" }], "smixs"), false);
  assert.equal(isDue("pr-1", "abc", at, [{ author: "smixs", at: "2026-11-30T04:00:00Z", body: "earlier" }], "smixs"), true);
  assert.equal(isDue("pr-1", "abc", at, [{ author: "someone", at: "2026-11-30T06:00:00Z", body: "+1" }], "smixs"), true);
});

test("secret values of the environment are taken by name", () => {
  assert.deepEqual(envSecrets({ CODEX_API_KEY: "sk-123456789012", GH_TOKEN: "short", PATH: "/usr/bin:/bin:/x/y/z", MY_SECRET: "abcdefghijklmnop" }), ["sk-123456789012", "abcdefghijklmnop"]);
});

test("an issue moved to a pull request or listed at its commit waits for nothing", () => {
  const issue = { author: "you", title: "Plugin: thing", body: `### Repository\n\nhttps://github.com/you/iva-thing\n\n### Commit\n\n${sha}\n`, comments: [] };
  assert.equal(issueSettled(issue, [], { plugins: [] }), false);
  assert.equal(issueSettled(issue, [{ author: "you", title: "Plugin: Thing" }], { plugins: [] }), true);
  assert.equal(issueSettled(issue, [{ author: "other", title: "Plugin: thing" }], { plugins: [] }), false);
  assert.equal(issueSettled(issue, [], { plugins: [entry("iva-thing")] }), false);
  const listed = { name: "thing", source: { source: "url", url: "https://github.com/you/iva-thing.git", sha }, description: "" };
  assert.equal(issueSettled(issue, [], { plugins: [listed] }), true);
});

test("the latest review of a submission comes back without its mark and footer", () => {
  assert.equal(lastReview([{ author: "x", at: "", body: "+1" }]), "");
  const first = { author: "github-actions", at: "1", body: `old\n${marker("pr-1", "a")}` };
  const second = { author: "github-actions", at: "2", body: `**needs changes**\n\n1. fix\n\n<sub>footer</sub>\n${marker("pr-1", "b")}` };
  assert.equal(lastReview([first, second, { author: "you", at: "3", body: "done" }]), "**needs changes**\n\n1. fix");
});

test("a review mark names the plugin commit it read, and older marks still answer", () => {
  const read = "c".repeat(40);
  assert.equal(marker("pr-1", "abc", read), `<!-- iva-plugins-review pr-1 abc read ${read} -->`);
  const remark = (body: string) => ({ author: "github-actions", at: "2026-11-30T06:00:00Z", body });
  assert.equal(isDue("pr-1", "abc", "2026-11-30T05:00:00Z", [remark(marker("pr-1", "abc", read))], "smixs"), false);
  assert.equal(isDue("pr-1", "ab", "2026-11-30T05:00:00Z", [remark(marker("pr-1", "abc", read))], "smixs"), true);
  assert.equal(previousRead([remark(marker("pr-1", "abc", read))]), read);
  assert.equal(previousRead([remark(marker("pr-1", "abc", read)), remark(marker("pr-1", "def"))]), "");
  assert.equal(previousRead([]), "");
});

test("tokens are summed over the turns of a codex run", () => {
  const events = ['{"type":"turn.started"}', '{"type":"turn.completed","usage":{"input_tokens":100,"cached_input_tokens":40,"output_tokens":7}}', "noise", '{"type":"turn.completed","usage":{"input_tokens":5,"output_tokens":1}}'].join("\n");
  assert.deepEqual(tokensOf(events), { input: 105, cached: 40, output: 8 });
});
