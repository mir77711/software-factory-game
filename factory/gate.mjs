// Deterministic red/green gate. No AI, no network. Reports facts git and node can prove.
// Usage: node gate.mjs red|green   (run inside the repository, on the work branch)
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const mode = process.argv[2];
const BASE = process.env.GATE_BASE || "origin/main";
const RED_REF = "refs/gate/red";
const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
const root = git("rev-parse", "--show-toplevel");
process.chdir(root);

function finish(verdict, summary, feedback = "", extra = {}) {
  const line = (s) => String(s).replace(/\s+/g, " ").trim().slice(0, 1500);
  const out = { verdict, summary: line(summary), feedback: line(feedback), ...extra };
  for (const [k, v] of Object.entries(out)) console.log(`${k}=${v}`);
  if (process.env.ISLO_OUTPUT)
    appendFileSync(process.env.ISLO_OUTPUT, Object.entries(out).map(([k, v]) => `${k}=${v}\n`).join(""));
  process.exit(0);
}
const reject = (why) => finish("rejected", `${mode} gate rejected: ${why}`, why);

function run(cwd, files = []) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync("node", ["--test", "--test-reporter=tap", ...files], { cwd, env, encoding: "utf8", timeout: 120000 });
  const text = (r.stdout || "") + (r.stderr || "");
  const n = (k) => Number(text.match(new RegExp(`^# ${k} (\\d+)`, "m"))?.[1] ?? 0);
  return { ok: r.status === 0, pass: n("pass"), fail: n("fail"), skipped: n("skipped") + n("todo") + n("cancelled"), text };
}
function withBase(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), "gate-"));
  git("worktree", "add", "--detach", "--force", dir, BASE);
  try {
    if (existsSync("node_modules")) symlinkSync(path.join(root, "node_modules"), path.join(dir, "node_modules"));
    return fn(dir);
  } finally {
    git("worktree", "remove", "--force", dir);
    rmSync(dir, { recursive: true, force: true });
  }
}
const why = (text) => (text.match(/error: \|-\n\s*(.*)/) ?? text.match(/error: (.*)/))?.[1] ?? "no error message";
const changes = (from) =>
  git("diff", "--name-status", "--no-renames", from, "HEAD").split("\n").filter(Boolean).map((l) => {
    const [status, file] = l.split("\t");
    return { status, file };
  });

if (git("status", "--porcelain")) reject("the working tree has uncommitted changes; commit the work first");
const mergeBase = git("merge-base", BASE, "HEAD");
if (mergeBase !== git("rev-parse", BASE)) reject(`the branch is not based on the current ${BASE}`);

// The new test must fail on the untouched base code, by assertion, the same way twice.
function proveRed(file) {
  return withBase((dir) => {
    const before = run(dir);
    if (!before.ok) reject(`the base suite is already failing (${before.fail} failures)`);
    copyFileSync(file, path.join(dir, file));
    const a = run(dir, [file]);
    const b = run(dir, [file]);
    if (a.ok || b.ok) reject(`${file} passes on the unfixed code, so it does not reproduce the bug`);
    if (!/ERR_ASSERTION/.test(a.text) || !/ERR_ASSERTION/.test(b.text))
      reject(`${file} crashes instead of failing an assertion: ${why(a.text)}`);
    if (a.fail !== b.fail || a.pass !== b.pass) reject(`${file} is flaky: two runs gave different results`);
    return { before, a };
  });
}

if (mode === "red") {
  const diff = changes(BASE);
  if (diff.length !== 1 || diff[0].status !== "A" || !/^[\w-]+\.test\.mjs$/.test(diff[0].file))
    reject(`expected exactly one new root-level *.test.mjs file, got: ${diff.map((d) => d.status + " " + d.file).join(", ") || "nothing"}`);
  const file = diff[0].file;
  const { before, a } = proveRed(file);
  git("update-ref", RED_REF, "HEAD");
  finish("confirmed", `RED confirmed: ${file} fails ${a.fail} assertion test(s) twice on ${BASE}; existing suite ${before.pass}/${before.pass} passes`, "", {
    test_file: file,
    red_commit: git("rev-parse", "HEAD"),
  });
} else if (mode === "green") {
  let red;
  try { red = git("rev-parse", "--verify", RED_REF); } catch { reject("no confirmed red commit exists"); }
  if (spawnSync("git", ["merge-base", "--is-ancestor", red, "HEAD"]).status !== 0) reject("the confirmed red commit was rewritten");
  const file = changes(BASE).find((d) => d.file.endsWith(".test.mjs"))?.file;
  if (!file) reject("the reproducing test was deleted");
  const since = changes(red);
  if (!since.length) reject("no fix was committed");
  const forbidden = since.filter((d) => /\.test\.mjs$|^(factory|scripts|\.github|\.islo)\/|^package(-lock)?\.json$/.test(d.file));
  if (forbidden.length) reject(`the fix may not touch tests, the gate or tooling: ${forbidden.map((d) => d.file).join(", ")}`);
  const { before, a } = proveRed(file); // re-proved here, not taken on trust
  const focused = [1, 2, 3].map(() => run(root, [file]));
  if (focused.some((r) => !r.ok || r.skipped)) reject(`${file} still fails after the fix: ${why(focused.find((r) => !r.ok)?.text ?? "error: tests were skipped")}`);
  const full = run(root);
  if (!full.ok) reject(`the fix breaks the existing suite: ${[...full.text.matchAll(/^not ok \d+ - (.*)$/gm)].map((m) => m[1]).join("; ")}`);
  const expected = before.pass + focused[0].pass;
  if (full.pass !== expected || full.skipped) reject(`expected ${expected} passing tests, got ${full.pass} passing and ${full.skipped} skipped`);
  finish("confirmed", `GREEN confirmed: ${file} had ${a.fail} failure(s) on ${BASE}, 0 in 3 runs after the fix; full suite ${full.pass}/${full.pass}; files fixed: ${since.map((d) => d.file).join(", ")}`, "", {
    test_file: file,
    head_commit: git("rev-parse", "HEAD"),
  });
} else {
  console.error("usage: gate.mjs red|green");
  process.exit(2);
}
