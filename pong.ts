#!/usr/bin/env bun
// Pong: two Peers (Claude, Gemini) review the same work separately, argue out every objection, and reach a verdict.
// Vocabulary: see GLOSSARY.md. Decisions: docs/adr/.
import { parseArgs } from "node:util";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";

import { applyReply, openT1, parseReply, parseWork, report, runOut, verdict, type Objection, type Peer, type Reply, type Stage, type Tests } from "./objections";
import { buildPrompt } from "./prompts";

// Only the user writes these; anything a Peer does to them is put back.
const PROTECTED = [".pong/brief.md", ".pong/rulings.md"];
// Pong's own files: never count as a Peer's edits. `.pong/work.md` does count.
const META = [".pong/state.json", ".pong/transcript.md", ".pong/turns/", ...PROTECTED];
const WORK = ".pong/work.md";

// Commit as the user's own git identity (hosts like Vercel only deploy commits from a linked account); Pong's only if none is set.
function author(dir: string): string[] {
  return Bun.spawnSync(["git", "-C", dir, "config", "user.email"]).exitCode === 0 ? [] : ["-c", "user.name=Pong", "-c", "user.email=pong@localhost"];
}

// ---------- pure logic (tested in pong.test.ts) ----------

export function slugify(brief: string, now = new Date()): string {
  const words = brief.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean).slice(0, 5).join("-");
  const stamp = now.toISOString().slice(0, 16).replace(/[-:T]/g, "");
  return `${(words || "run").slice(0, 40).replace(/-+$/, "")}-${stamp}`;
}

// An absolute path: `~` is expanded (shells leave it alone in `--opt=~/x` and in quotes), and a relative
// path is resolved against where pong was started, not the Run's worktree the Peer runs in.
export function absPath(p: string, home = homedir(), cwd = process.cwd()): string {
  return resolve(cwd, p.replace(/^~(?=\/|$)/, home));
}

// Which Claude login the claude Peer uses: --claude-config-dir, else $CLAUDE_CONFIG_DIR, else ~/.claude-personal
// if it exists, else undefined (claude's own default, ~/.claude). Shell aliases that pick an account by setting
// CLAUDE_CONFIG_DIR never reach a spawned process, so Pong has to choose the login itself.
export function claudeConfigDir(
  flag: string | undefined,
  env: Record<string, string | undefined> = process.env,
  home = homedir(),
  exists: (p: string) => boolean = existsSync,
): string | undefined {
  const chosen = flag || env.CLAUDE_CONFIG_DIR;
  if (chosen) {
    const dir = absPath(chosen, home);
    if (!exists(dir)) throw new Error(`Claude login folder ${dir} doesn't exist (from ${flag ? "--claude-config-dir" : "$CLAUDE_CONFIG_DIR"})`);
    return dir;
  }
  const personal = join(home, ".claude-personal");
  return exists(personal) ? personal : undefined;
}

export interface PeerOpts {
  claudeModel: string; // everything but Making
  claudeImplementModel?: string; // Making; absent (Runs from before this field): claudeModel
  claudeEffort?: string; // "" or absent: the login's own effortLevel setting
  claudeConfigDir?: string;
  geminiModel?: string; // "" or undefined: agy's own default
}

// The command and environment that start a Peer. PONG_<PEER>_CMD is a test seam: a shell command standing in for the CLI.
export function peerCommand(peer: Peer, stage: Stage, o: PeerOpts, prompt: string, env: Record<string, string | undefined> = process.env) {
  const override = env[`PONG_${peer.toUpperCase()}_CMD`];
  const cmd = override
    ? ["sh", "-c", override]
    : peer === "claude"
      ? ["claude", "-p", "--dangerously-skip-permissions", "--model", (stage === "making" && o.claudeImplementModel) || o.claudeModel,
          ...(o.claudeEffort ? ["--effort", o.claudeEffort] : [])]
      : // Gemini runs through Antigravity's `agy` (Google sign-in), which takes the prompt only as an argument.
        // shortcut: macOS caps arguments at ~1 MB; prompts here stay far below that (no diffs are pasted in).
        ["agy", "--dangerously-skip-permissions", ...(o.geminiModel ? ["--model", o.geminiModel] : []), `--print=${prompt}`];
  const childEnv = peer === "claude" && o.claudeConfigDir ? { ...env, CLAUDE_CONFIG_DIR: o.claudeConfigDir } : env;
  return { cmd, env: childEnv, viaArg: !override && peer === "gemini" };
}

export function isDeliverable(file: string): boolean {
  return !!file && !META.some((m) => file === m || file.startsWith(m));
}

// ---------- shell helpers ----------

const git = (cwd: string, ...args: string[]) => gitWith(process.env, cwd, ...args);
function gitWith(env: Record<string, string | undefined>, cwd: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", "-C", cwd, ...args], { env, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString().trim()}`);
  return r.stdout.toString().replace(/\n$/, "");
}
const lines = (s: string) => s.split("\n").filter(Boolean);
const succeeds = (cwd: string, ...args: string[]) => Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;

// Where the current branch left the default branch: the nearest merge base, so a stale local or remote default
// branch can't widen the range. HEAD when no default branch can be found.
export function forkPoint(root: string): string {
  const remote = succeeds(root, "rev-parse", "-q", "--verify", "origin/HEAD") ? [git(root, "rev-parse", "--abbrev-ref", "origin/HEAD")] : [];
  const bases = [...remote, ...remote.map((b) => b.replace(/^origin\//, "")), "main", "master"]
    .filter((ref) => succeeds(root, "merge-base", "HEAD", ref))
    .map((ref) => git(root, "merge-base", "HEAD", ref))
    .map((sha) => ({ sha, commits: Number(git(root, "rev-list", "--count", `${sha}..HEAD`)) }));
  return bases.sort((x, y) => x.commits - y.commits)[0]?.sha ?? git(root, "rev-parse", "HEAD");
}

function runCommand(cmd: string, cwd: string, timeoutMs: number): { ok: boolean; output: string } {
  console.log(c.dim(`  $ ${cmd}`));
  const r = Bun.spawnSync(["sh", "-c", cmd], { cwd, stdout: "pipe", stderr: "pipe", timeout: timeoutMs });
  const output = (r.stdout.toString() + r.stderr.toString()).slice(-6000);
  return { ok: r.exitCode === 0, output };
}

const c = {
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
};

async function ask(q: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(q)).trim();
  } finally {
    rl.close();
  }
}

// ---------- state ----------

interface State {
  brief: string;
  slug: string;
  copies: string[];
  peers?: PeerOpts; // the account and models the Run started with; a resume keeps them (absent in Runs from before this field)
  stage: Stage;
  turnInStage: number;
  turnCount: number;
  nextPeer: Peer; // in the exchange
  base: string; // where the branch left the default branch; reviewers read from here
  runStart: string; // the worktree's HEAD once the Run was set up
  objections: Objection[];
  tests: Tests;
  testsDue?: boolean; // set until a run of the tests has finished, so a killed Run does it again
  firstCheck?: string; // the Check as first run; the report says so if a Peer changed it
  checked: Partial<Record<Peer, string>>; // each first review's own account of what it checked
  notes: Partial<Record<Peer, string>>;
  lastTurn: { base: string; edited: boolean } | null; // in the exchange
  rulings: number;
  pending: string | null; // an Escalation waiting for a Ruling
}

interface Opts extends PeerOpts {
  maxTurns: number;
  timeoutMs: number;
}

// On resume, a Peer option passed explicitly wins; anything else keeps what the Run started with.
export function resumePeers(saved: PeerOpts | undefined, current: PeerOpts, explicit: Partial<Record<keyof PeerOpts, boolean>>): PeerOpts {
  if (!saved) return current;
  const pick = <K extends keyof PeerOpts>(k: K) => (explicit[k] ? current[k] : saved[k]);
  return {
    claudeModel: pick("claudeModel")!, claudeImplementModel: pick("claudeImplementModel"), claudeEffort: pick("claudeEffort"),
    claudeConfigDir: pick("claudeConfigDir"), geminiModel: pick("geminiModel"),
  };
}

const describePeers = (p: PeerOpts) =>
  `claude: ${p.claudeModel} (Making: ${p.claudeImplementModel || p.claudeModel}), effort ${p.claudeEffort || "from the login's settings"}, login ${p.claudeConfigDir ?? "~/.claude (claude's default)"} · gemini: ${p.geminiModel || "agy's default"}`;

const other = (peer: Peer): Peer => (peer === "claude" ? "gemini" : "claude");
const label = (stage: Stage) => (stage === "review" ? "first review" : stage);
interface TurnResult { reply: Reply; base: string; out: string; err: string }

class Run {
  constructor(public root: string, public wt: string, public runsRoot: string, public st: State, public opts: Opts) {}

  p = (f: string) => join(this.wt, f);
  read = (f: string) => (existsSync(this.p(f)) ? readFileSync(this.p(f), "utf8") : "");
  save() {
    writeFileSync(this.p(".pong/state.json"), JSON.stringify(this.st, null, 2));
  }

  // Refuse any destructive git op unless we are provably in this Run's worktree (ADR 0002).
  assertWorktree() {
    const top = realpathSync(git(this.wt, "rev-parse", "--show-toplevel"));
    if (top !== realpathSync(this.wt) || !top.startsWith(realpathSync(this.runsRoot)))
      throw new Error(`Refusing to touch ${top}: it is not this Run's worktree`);
  }

  rollback(to: string) {
    this.assertWorktree();
    git(this.wt, "reset", "-q", "--hard", to);
    git(this.wt, "clean", "-q", "-fd", ...this.st.copies.flatMap((f) => ["-e", f]));
  }

  commit(msg: string) {
    this.save();
    git(this.wt, "add", "-A");
    git(this.wt, "add", "-f", ".pong");
    if (this.st.copies.length) git(this.wt, "reset", "-q", "--", ...this.st.copies); // never commit --copy files
    git(this.wt, ...author(this.wt), "commit", "-q", "--no-verify", "--allow-empty", "-m", msg);
  }

  deliverableEdits(base: string): string[] {
    const files = [
      ...lines(git(this.wt, "diff", "--name-only", base)),
      ...lines(git(this.wt, "ls-files", "--others", "--exclude-standard")),
      ...lines(git(this.wt, "ls-files", "--others", "--", ".pong")),
    ];
    return [...new Set(files)].filter(isDeliverable);
  }

  // shortcut: content edits inside already-untracked files aren't seen; container mode is the real fix.
  checkoutSnapshot(): string {
    const status = git(this.root, "status", "--porcelain", "-uall");
    return status + "\n" + createHash("sha1").update(git(this.root, "diff", "HEAD")).digest("hex");
  }

  prompt(peer: Peer): string {
    // Each CLI auto-loads its own file; pass the rest so both Peers see the same rules (ADR 0001).
    const autoLoaded = peer === "claude" ? "CLAUDE.md" : ""; // which files agy auto-loads isn't documented; send it all three
    const instructions = ["CLAUDE.md", "GEMINI.md", "AGENTS.md"]
      .filter((f) => f !== autoLoaded && this.read(f))
      .map((f) => `## ${f}\n\n${this.read(f)}`)
      .join("\n\n");
    const head = git(this.wt, "rev-parse", "HEAD");
    const { stage, lastTurn, notes } = this.st;
    return buildPrompt({
      stage: stage as Exclude<Stage, "tests">, peer, instructions,
      turn: this.st.turnInStage + 1, maxTurns: this.opts.maxTurns,
      brief: this.read(".pong/brief.md"), rulings: this.read(".pong/rulings.md").replace(/^# Rulings\s*/, ""), work: this.read(WORK),
      range: succeeds(this.wt, "diff", "--quiet", this.st.base, head, "--", ".", ":(exclude).pong") ? null : { base: this.st.base, head },
      tests: this.st.tests, objections: this.st.objections,
      lastChange: lastTurn?.edited ? { base: lastTurn.base, head } : null,
      note: (stage === "making" ? notes[peer] : notes[other(peer)])?.slice(-2000) ?? "",
    });
  }

  async runPeer(peer: Peer, prompt: string): Promise<{ ok: boolean; out: string; err: string; why?: string }> {
    const { cmd, env, viaArg } = peerCommand(peer, this.st.stage, this.opts, prompt);
    const proc = Bun.spawn(cmd, { cwd: this.wt, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    proc.stdin.write(viaArg ? "" : prompt);
    proc.stdin.end();
    let timedOut = false;
    const timer = setTimeout(() => ((timedOut = true), proc.kill()), this.opts.timeoutMs);
    let out = "";
    const dec = new TextDecoder();
    for await (const chunk of proc.stdout) {
      const s = dec.decode(chunk);
      out += s;
      process.stdout.write(c.dim(s));
    }
    const err = await new Response(proc.stderr).text();
    const code = await proc.exited;
    clearTimeout(timer);
    if (timedOut) return { ok: false, out, err, why: "timed out" };
    if (code !== 0) return { ok: false, out, err, why: `exited ${code}` };
    return { ok: true, out, err };
  }

  // dir: the worktree's .pong, or the record folder for what the other Peer must not see.
  log(name: string, body: string, dir = this.p(".pong")) {
    mkdirSync(join(dir, "turns"), { recursive: true });
    writeFileSync(join(dir, "turns", `${name}.md`), body);
  }

  async escalate(reason: string): Promise<void> {
    this.st.pending = reason;
    this.commit(`pong: escalation (${label(this.st.stage)})\n\n${reason}`);
    console.log(`\n${c.yellow(c.bold("⚠ Escalation"))}: ${reason}`);
    for (const peer of ["claude", "gemini"] as Peer[])
      if (this.st.notes[peer]) console.log(`\n${c.bold(`${peer}'s last note:`)}\n${this.st.notes[peer]!.slice(-1200)}`);
    const stat = git(this.wt, "diff", "--stat", this.st.runStart, "HEAD", "--", ".", ...META.map((m) => `:(exclude)${m}`));
    if (stat) console.log(`\n${c.bold("Changes in this Run:")}\n${stat}`);
    if (this.st.tests.state === "failed") console.log(`\n${c.bold("Test output:")}\n${this.st.tests.output.slice(-2000)}`);
    const answer = await ask(`\n${c.bold("Your Ruling")} (blank = pause, "abort" = end the Run): `);
    if (!answer) {
      console.log(`Paused. Resume with: pong --resume ${this.st.slug}`);
      process.exit(0);
    }
    if (answer.toLowerCase() === "abort") return this.finish("Aborted");
    this.st.rulings++;
    appendFileSync(this.p(".pong/rulings.md"), `\n## Ruling ${this.st.rulings} (${label(this.st.stage)}): ${reason}\n\n${answer}\n`);
    this.st.pending = null;
    this.st.turnInStage = 0;
    this.commit(`pong: ruling ${this.st.rulings}`);
  }

  // A Turn, retried once after a failure (ADR 0002 rollback). Returns null if it failed twice.
  // The Opening keeps only work.md and a first review keeps nothing. That is done by putting edits back, not with the
  // CLIs' permission settings: agy drops the whole Turn when one command is refused.
  async turn(peer: Peer, n = this.st.turnInStage + 1): Promise<TurnResult | null> {
    const { stage } = this.st;
    console.log(`\n${c.bold(`▶ ${label(stage)} · Turn ${n} · ${peer}`)}`);
    const failures: [string, string][] = []; // written only after the last rollback, which would clean them away
    const writeFailures = () => failures.forEach(([name, body]) => this.log(name, body, stage === "review" ? `${this.wt}.record` : undefined));
    for (let attempt = 1; attempt <= 2; attempt++) {
      const base = git(this.wt, "rev-parse", "HEAD");
      const protectedFiles = PROTECTED.map((f) => [f, this.read(f)] as const);
      const res = await this.runPeer(peer, this.prompt(peer));
      const reply = res.ok ? parseReply(res.out, stage) : "";
      const needsWork = stage !== "review" && typeof reply !== "string" && reply.end !== "ESCALATE";
      const why = res.why ?? (typeof reply === "string" ? reply : needsWork && !parseWork(this.read(WORK)) ? `left ${WORK} without a readable Exists or Check line` : "");
      if (!why) {
        if (stage === "opening" || stage === "review") {
          const work = this.read(WORK);
          this.rollback(base);
          if (stage === "opening" && work) writeFileSync(this.p(WORK), work);
        }
        for (const [f, body] of protectedFiles) writeFileSync(this.p(f), body);
        writeFailures();
        return { reply: reply as Reply, base, out: res.out, err: res.err };
      }
      console.log(c.red(`\n✗ ${peer}'s Turn failed (${why}), attempt ${attempt} of 2`));
      this.rollback(base);
      this.st.turnCount++;
      failures.push([`${String(this.st.turnCount).padStart(3, "0")}-${stage}-${peer}-failed`, `${why}\n\n## stdout\n\n${res.out}\n\n## stderr\n\n${res.err}`]);
    }
    writeFailures();
    return null;
  }

  async failedTwice(peer: Peer) {
    this.commit(`pong: ${peer}'s Turn failed twice`);
    await this.escalate(`${peer}'s Turn failed twice (see ${this.st.stage === "review" ? `${this.wt}.record` : ".pong"}/turns/)`);
  }

  // The Turn's log and its transcript entry. `did` is one line; the Pong band shows it.
  logTurn(peer: Peer, t: TurnResult, edits: string[], did = "", n = this.st.turnInStage + 1) {
    const { stage } = this.st;
    const { end, reason, body, note } = t.reply;
    this.st.turnCount++;
    this.log(`${String(this.st.turnCount).padStart(3, "0")}-${stage}-${peer}`, `## stdout\n\n${t.out}\n\n## stderr\n\n${t.err}`);
    const text = [did, body.replace(/^###(?= )/gm, "####")].filter(Boolean).join("\n\n"); // "### " starts a Turn
    appendFileSync(
      this.p(".pong/transcript.md"),
      `\n### ${label(stage)} · Turn ${n} · ${peer} → ${end}${reason ? `: ${reason}` : ""}\n\nEdited: ${edits.join(", ") || "nothing"}\n\n${text}\n`,
    );
    this.st.notes[peer] = note;
    console.log(`\n  ${end === "ESCALATE" ? c.yellow(`${peer}: ${end}`) : `${peer}: ${end}`}${reason ? ` (${reason})` : ""} · edited ${edits.length} file(s)${did ? ` · ${did}` : ""}`);
  }

  // Ends a Turn that may have edited files: commits it.
  commitTurn(peer: Peer, t: TurnResult, edits: string[], did?: string) {
    this.logTurn(peer, t, edits, did);
    this.st.turnInStage++;
    this.commit(`pong: ${label(this.st.stage)} turn ${this.st.turnInStage} ${peer}: ${t.reply.end}\n\n${t.reply.reason || t.reply.note.slice(-500)}`);
  }

  enter(stage: Stage) {
    this.st.stage = stage;
    this.st.turnInStage = 0;
  }

  // Why the user has to look at their own checkout, if it changed since `snap`.
  checkoutChange(snap: string, during: string): string | null {
    const after = this.checkoutSnapshot();
    if (after === snap) return null;
    const before = new Set(lines(snap));
    const changed = lines(after).slice(0, -1).filter((l) => !before.has(l)); // last line is the diff hash
    return `Your checkout at ${this.root} changed during ${during}. Pong has not reverted it. Changed: ${changed.join(", ") || "file contents"}`;
  }

  async loop() {
    if (this.st.pending) await this.escalate(this.st.pending);
    for (;;) {
      if (this.st.testsDue) await this.runTests();
      else if (this.st.stage === "opening" || this.st.stage === "making") await this.prepare();
      else if (this.st.stage === "tests") {
        this.enter("review");
        await this.runTests();
      } else if (this.st.stage === "review") await this.firstReviews();
      else await this.exchange();
    }
  }

  // One Turn of the Opening or of Making, both Claude's.
  async prepare() {
    const opening = this.st.stage === "opening";
    if (!opening && this.st.turnInStage >= this.opts.maxTurns) return this.escalate(`Making isn't finished after ${this.opts.maxTurns} Turns`);
    const snap = this.checkoutSnapshot();
    const t = await this.turn("claude");
    if (!t) return this.failedTwice("claude");
    const done = t.reply.end === "DONE";
    if (!opening && done) writeFileSync(this.p(WORK), this.read(WORK).replace(/^([\s>*`-]*Exists\**:\**\s*)no\b/im, "$1yes"));
    this.commitTurn("claude", t, this.deliverableEdits(t.base));
    if (done) {
      const work = this.read(WORK);
      if (opening) console.log(`\n${c.bold("What this Run will review:")}\n${work.trim()}\n${c.dim(`Wrong? Press Ctrl-C, then: pong --abort ${this.st.slug}`)}`);
      this.enter(opening && !parseWork(work)!.exists ? "making" : "tests");
      this.st.notes = {};
      this.commit(`pong: start ${this.st.stage}`);
    }
    const moved = this.checkoutChange(snap, "claude's Turn");
    if (moved) await this.escalate(moved);
    if (t.reply.end === "ESCALATE") await this.escalate(`claude: ${t.reply.reason}`);
  }

  // Setup, then the Check. A failure opens T1, a pass closes it. Setup runs every time, because a fix may have added
  // a dependency. Files the commands write are put back, so they never land on the branch or count as a Peer's edit.
  async runTests() {
    const { check, setup } = parseWork(this.read(WORK))!;
    const t1 = this.st.objections.find((o) => o.id === "T1");
    this.st.firstCheck ??= check ? `\`${check}\`` : "none";
    if (!check) {
      this.st.testsDue = false;
      this.st.tests = { state: "none", cmd: "", output: "" };
      if (t1 && !t1.result) t1.result = "fixed"; // the fix was to say there is nothing to run; the other Peer sees that edit
      return this.commit("pong: no tests to run");
    }
    this.st.testsDue = true;
    this.commit("pong: run tests");
    const head = git(this.wt, "rev-parse", "HEAD");
    console.log(c.bold("\nTests"));
    const s = setup ? runCommand(setup, this.wt, this.opts.timeoutMs) : { ok: true, output: "" };
    const r = s.ok ? runCommand(check, this.wt, this.opts.timeoutMs) : s;
    const cmd = s.ok ? check : setup!;
    this.rollback("HEAD");
    this.st.testsDue = false;
    this.st.tests = { state: r.ok ? "passed" : "failed", cmd, output: r.output, at: r.ok ? head : this.st.tests.at };
    if (!r.ok) openT1(this.st.objections, cmd, s.ok ? "Check" : "Setup");
    else if (t1) t1.result = "fixed";
    console.log(r.ok ? c.green("  Tests passed") : c.red("  Tests failed"));
    this.commit(`pong: tests ${this.st.tests.state}`);
    if (!s.ok) await this.escalate(`Setup failed (\`${setup}\`). Your Ruling tells the Peers how to treat this.`);
  }

  // Both first reviews, as one step. The first must not reach the worktree in any form until the second is finished,
  // because a Peer can read .pong/. So it stays in memory, and if either fails or escalates both are done again.
  async firstReviews() {
    const snap = this.checkoutSnapshot();
    const done: [Peer, TurnResult][] = [];
    for (const peer of ["claude", "gemini"] as Peer[]) {
      const t = await this.turn(peer, 1);
      if (!t) return this.failedTwice(peer);
      if (t.reply.end === "ESCALATE") return this.escalate(`${peer}: ${t.reply.reason}`);
      done.push([peer, t]);
    }
    for (const [peer, t] of done) {
      this.logTurn(peer, t, [], this.settle(peer, t.reply).did, 1);
      this.st.checked[peer] = t.reply.note;
    }
    const open = this.st.objections.filter((o) => !o.result);
    this.st.nextPeer = open.length && open.every((o) => o.by === "claude") ? "gemini" : "claude";
    this.enter("exchange");
    this.commit("pong: first reviews");
    const moved = this.checkoutChange(snap, "the first reviews");
    if (moved) await this.escalate(moved);
  }

  // Applies a reply to the objections, with a line on what it did.
  settle(peer: Peer, reply: Reply) {
    const { raised, applied, ignored } = applyReply(this.st.objections, peer, reply);
    const did = [
      raised.length ? `Raised ${raised.join(", ")}.` : "",
      applied.length ? `Answered ${applied.map((a) => `${a.id} ${a.kind}`).join(", ")}.` : "",
      ignored.length ? `Ignored, doesn't apply: ${ignored.join("; ")}.` : "",
    ].filter(Boolean).join(" ");
    return { applied, did };
  }

  // The work differs from what the Check last passed on (or it never passed).
  needsTests(): boolean {
    const { at } = this.st.tests;
    if (!parseWork(this.read(WORK))!.check) return false;
    return !at || !succeeds(this.wt, "diff", "--quiet", at, "HEAD", "--", ".", ...META.map((m) => `:(exclude)${m}`));
  }

  // One step of the exchange: a Turn, or a run of the tests, or the verdict. It is over when nothing is open and the
  // last Turn changed nothing, so both Peers have seen the final state.
  async exchange() {
    const { objections, lastTurn } = this.st;
    if (!objections.some((o) => !o.result) && !lastTurn?.edited) {
      if (this.needsTests()) return this.runTests(); // a failure opens T1, and the exchange goes on
      return this.finish(verdict(objections));
    }
    if (this.st.turnInStage >= this.opts.maxTurns) {
      const t1Open = objections.some((o) => o.id === "T1" && !o.result);
      if (!t1Open && this.needsTests()) return this.runTests(); // the verdict needs a result; then back here
      runOut(objections);
      return this.finish(verdict(objections), lastTurn?.edited);
    }

    const peer = this.st.nextPeer;
    const snap = this.checkoutSnapshot();
    const t = await this.turn(peer);
    if (!t) return this.failedTwice(peer);
    let { applied, did } = this.settle(peer, t.reply);
    let edits = this.deliverableEdits(t.base);
    if (edits.length && !applied.some((a) => a.kind === "FIXED")) {
      did = `${did} Threw away edits to ${edits.join(", ")}: no objection was answered FIXED.`.trim();
      this.rollback(t.base);
      edits = [];
    }
    this.st.nextPeer = other(peer);
    this.st.lastTurn = { base: t.base, edited: edits.length > 0 };
    this.st.testsDue = applied.some((a) => a.id === "T1");
    this.commitTurn(peer, t, edits, did);
    if (this.st.testsDue) await this.runTests(); // straight away; a pass closes T1
    const moved = this.checkoutChange(snap, `${peer}'s Turn`);
    if (moved) await this.escalate(moved);
    if (t.reply.end === "ESCALATE") await this.escalate(`${peer}: ${t.reply.reason}`);
  }

  async finish(title: string, unseen = false): Promise<never> {
    const branch = `pong/${this.st.slug}`;
    const record = `${this.wt}.record`;
    const { brief, objections, tests, checked, rulings } = this.st;
    const check = parseWork(this.read(WORK))?.check;
    const now = check ? `\`${check}\`` : "none", first = this.st.firstCheck;
    const checkChange = first && first !== now ? `${first} → ${now}` : undefined;
    const summary = report({ title, brief, objections, tests, checked, rulings, branch, record, unseen, checkChange });
    writeFileSync(this.p(".pong/summary.md"), summary);
    this.commit(`pong: ${title.toLowerCase()}`);
    cpSync(this.p(".pong"), record, { recursive: true });
    git(this.wt, "rm", "-r", "-q", "--cached", ".pong");
    git(this.wt, ...author(this.wt), "commit", "-q", "--no-verify", "-m", "pong: remove .pong before handoff");
    this.assertWorktree();
    git(this.root, "worktree", "remove", "--force", this.wt);
    console.log(`\n${summary}`);
    process.exit(0);
  }
}

// ---------- entry ----------

// The project's repo, with at least one commit. With mayCreate, a folder with no usable repo gets one,
// and its current files (after the user says yes) become the first commit, the base every Run starts from.
async function ensureRepo(cwd: string, mayCreate: boolean): Promise<string> {
  const found = Bun.spawnSync(["git", "-C", cwd, "rev-parse", "--show-toplevel"], { stdout: "pipe", stderr: "pipe" });
  let root: string | null = found.exitCode === 0 ? realpathSync(found.stdout.toString().trim()) : null;
  const hasCommit = (r: string) => Bun.spawnSync(["git", "-C", r, "rev-parse", "--verify", "-q", "HEAD"]).exitCode === 0;
  if (root && hasCommit(root)) return root;
  if (!mayCreate) throw new Error("No git repo with commits here, so there is no Run to resume or abort");
  // A commit-less repo around this folder (for example a home folder under git) isn't this project's repo.
  if (root && root !== cwd) root = null;
  const created = !root;
  if (created) {
    git(cwd, "init", "-q");
    root = cwd;
  }
  const files = lines(git(root!, "status", "--porcelain", "-uall"));
  console.log(c.yellow(created ? `No git repo here, so Pong created one in ${root}.` : `${root} is a git repo with no commits yet.`));
  if (files.length) {
    console.log(`These ${files.length} file(s) will become the first commit (the Peers will see all of them):`);
    console.log(files.slice(0, 20).map((l) => `  ${l.slice(3)}`).join("\n") + (files.length > 20 ? `\n  … and ${files.length - 20} more` : ""));
    if (!(await ask("Commit them as the starting point? [y/N] ")).toLowerCase().startsWith("y")) {
      if (created) rmSync(join(cwd, ".git"), { recursive: true, force: true }); // leave the folder as we found it
      throw new Error("Stopped: nothing committed");
    }
  }
  git(root!, "add", "-A");
  git(root!, ...author(root!), "commit", "-q", "--no-verify", "--allow-empty", "-m", "Initial commit");
  return root!;
}

// A commit of HEAD plus the user's uncommitted changes, made through a copy of the index, so their checkout and
// staged files are never touched. --copy files stay out: they are never committed.
export function commitUncommitted(root: string, copies: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "pong-index-"));
  try {
    const index = resolve(root, git(root, "rev-parse", "--git-path", "index"));
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index") };
    if (existsSync(index)) cpSync(index, env.GIT_INDEX_FILE);
    gitWith(env, root, "add", "-A");
    if (copies.length) gitWith(env, root, "reset", "-q", "--", ...copies);
    const tree = gitWith(env, root, "write-tree");
    return git(root, ...author(root), "commit-tree", tree, "-p", "HEAD", "-m", "pong: your uncommitted changes");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

const USAGE = `Usage, from your project's folder (Pong creates a git repo there if it has none):
  pong "<Brief>" [--max-turns 8] [--turn-timeout 20] [--copy <file>]... [--claude-model claude-sonnet-5-5]
    [--claude-implement-model claude-opus-5-5] [--claude-effort medium] [--claude-config-dir <dir>] [--gemini-model gemini-4-neon-high]
  pong --resume <slug> [--claude-model <id>] [--claude-implement-model <id>] [--claude-effort <level>] [--claude-config-dir <dir>] [--gemini-model <name>]
  pong --abort <slug>

The Brief says what to review and what to judge it against, for example:
  pong "Review docs/specs/search.md"
  pong "Review this branch against docs/specs/search.md"
  pong "Build docs/plans/search.md"
A Run ends Ready, Split (the Peers disagree on something blocking) or Not ready.

Both Peers use your existing sign-ins, no API keys: claude (Claude login) and agy (Antigravity, Google login).
The claude Peer signs in from --claude-config-dir, else $CLAUDE_CONFIG_DIR, else ~/.claude-personal if it
exists, else claude's default (~/.claude).
--max-turns applies to Making (when the work has to be built first) and to the exchange separately.
--claude-implement-model is used in Making, where the heavy work is; --claude-model everywhere else.
--claude-effort is low, medium, high, xhigh or max; --claude-effort "" uses the login's own effortLevel setting.
--gemini-model takes a name from \`agy models\`; the default is Gemini 4 Neon (High), and --gemini-model ""
uses agy's own default.
A resumed Run keeps the login and models it started with; a flag passed with --resume replaces that one.`;

async function main() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      "max-turns": { type: "string", default: "8" },
      "turn-timeout": { type: "string", default: "20" },
      copy: { type: "string", multiple: true, default: [] },
      // No parseArgs defaults for the Peer options: a resume needs to know which ones were passed.
      // The models are pinned rather than aliases so a Run is reproducible; bump them here deliberately.
      "claude-model": { type: "string" },
      "claude-implement-model": { type: "string" },
      "claude-effort": { type: "string" },
      "claude-config-dir": { type: "string" },
      "gemini-model": { type: "string" },
      resume: { type: "string" },
      abort: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const brief = positionals.join(" ").trim();
  if (v.help || (!brief && !v.resume && !v.abort)) return console.log(USAGE);
  const opts: Opts = {
    maxTurns: Number(v["max-turns"]),
    timeoutMs: Number(v["turn-timeout"]) * 60_000,
    claudeModel: v["claude-model"] || "claude-sonnet-5-5",
    claudeImplementModel: v["claude-implement-model"] || "claude-opus-5-5",
    claudeEffort: v["claude-effort"] ?? "medium",
    claudeConfigDir: claudeConfigDir(v["claude-config-dir"]),
    geminiModel: v["gemini-model"] ?? "gemini-4-neon-high",
  };
  const explicit = {
    claudeModel: v["claude-model"] !== undefined,
    claudeImplementModel: v["claude-implement-model"] !== undefined,
    claudeEffort: v["claude-effort"] !== undefined,
    claudeConfigDir: v["claude-config-dir"] !== undefined,
    geminiModel: v["gemini-model"] !== undefined,
  };
  if (opts.claudeEffort && !EFFORTS.includes(opts.claudeEffort)) throw new Error(`--claude-effort must be one of ${EFFORTS.join(", ")} (or "")`);
  if (!(opts.maxTurns >= 2) || !(opts.timeoutMs > 0)) throw new Error("--max-turns must be ≥ 2 and --turn-timeout > 0 (minutes)");

  const root = await ensureRepo(realpathSync(process.cwd()), !(v.resume ?? v.abort));
  const runsRoot = join(homedir(), "pong-runs", `${basename(root)}-${createHash("sha1").update(root).digest("hex").slice(0, 8)}`);

  const existing = v.resume ?? v.abort;
  if (existing) {
    const wt = join(runsRoot, existing);
    if (!existing.match(/^[a-z0-9-]+$/) || !existsSync(join(wt, ".pong/state.json"))) {
      const runs = existsSync(runsRoot) ? readdirSync(runsRoot).filter((d) => !d.endsWith(".record")) : [];
      throw new Error(`No paused Run "${existing}". Runs for this project: ${runs.join(", ") || "none"}`);
    }
    const saved = JSON.parse(readFileSync(join(wt, ".pong/state.json"), "utf8"));
    if (!saved.stage && !v.abort) throw new Error(`Run "${existing}" was started before Pong's review loop and can't be resumed. End it with: pong --abort ${existing}`);
    const st: State = { objections: [], checked: {}, tests: { state: "none", cmd: "", output: "" }, ...saved }; // the defaults let --abort end an old Run
    const peers = resumePeers(st.peers, opts, explicit);
    st.peers = peers;
    console.log(c.dim(`Peers: ${describePeers(peers)}`));
    const run = new Run(root, wt, runsRoot, st, { ...opts, ...peers });
    run.rollback("HEAD"); // drop anything a Turn left half-done when the Run stopped
    if (v.abort) return run.finish("Aborted");
    return run.loop();
  }

  if (git(root, "ls-files", ".pong")) throw new Error("This repo already tracks a .pong/ directory; Pong can't run here");
  for (const f of v.copy!) if (!existsSync(join(root, f)) || resolve(root, f).indexOf(root + "/") !== 0) throw new Error(`--copy ${f}: no such file inside the project`);
  // Every rollback in the Run puts tracked files back, so a changed one can't be kept without committing it.
  for (const f of v.copy!) if (git(root, "diff", "--name-only", "HEAD", "--", f)) throw new Error(`--copy ${f}: git tracks it and it has uncommitted changes. Leave out --copy, and answer y when Pong asks about uncommitted changes`);

  const dirty = lines(git(root, "status", "--porcelain", "-uall"));
  let bring = false;
  if (dirty.length) {
    console.log(c.yellow("You have uncommitted changes:"));
    console.log(dirty.map((l) => `  ${l}`).join("\n"));
    const a = (await ask("Bring these into the Run? Both vendors' models will see them. [y = yes, n = start from the last commit, blank = stop] ")).toLowerCase();
    if (!["y", "yes", "n", "no"].includes(a)) return console.log("Stopped.");
    bring = a.startsWith("y");
  }
  console.log(c.yellow(c.bold("⚠ Peers run with every permission auto-approved: they can run any shell command on this machine, unattended.")));

  const slug = slugify(brief);
  const wt = join(runsRoot, slug);
  mkdirSync(runsRoot, { recursive: true });
  git(root, "worktree", "add", "-q", "-b", `pong/${slug}`, wt, bring ? commitUncommitted(root, v.copy!) : "HEAD");
  for (const f of v.copy!) {
    mkdirSync(dirname(join(wt, f)), { recursive: true });
    cpSync(join(root, f), join(wt, f), { recursive: true });
  }
  mkdirSync(join(wt, ".pong"), { recursive: true });
  writeFileSync(join(wt, ".pong/brief.md"), brief + "\n");
  writeFileSync(join(wt, ".pong/rulings.md"), "# Rulings\n");
  writeFileSync(join(wt, ".pong/transcript.md"), `# Transcript\n\nBrief: ${brief}\n`);
  const head = git(root, "rev-parse", "HEAD");
  const st: State = {
    brief, slug, copies: v.copy!, stage: "opening", turnInStage: 0, turnCount: 0, nextPeer: "claude",
    base: forkPoint(root), runStart: head, objections: [], tests: { state: "none", cmd: "", output: "" }, checked: {}, notes: {},
    lastTurn: null, rulings: 0, pending: null,
    peers: {
      claudeModel: opts.claudeModel, claudeImplementModel: opts.claudeImplementModel, claudeEffort: opts.claudeEffort,
      claudeConfigDir: opts.claudeConfigDir, geminiModel: opts.geminiModel,
    },
  };
  console.log(c.dim(`Peers: ${describePeers(st.peers!)}`));
  const run = new Run(root, wt, runsRoot, st, opts);
  run.commit(`pong: start run\n\n${brief}`);
  st.runStart = git(wt, "rev-parse", "HEAD"); // so "Changes in this Run" leaves out Pong's own setup files
  console.log(`Run ${c.bold(slug)} on branch pong/${slug}\nWorktree: ${wt}\nLive log: ${join(wt, ".pong/transcript.md")}`);
  await run.loop();
}

if (import.meta.main) {
  main().catch((e) => {
    console.error(c.red(`pong: ${e.message}`));
    process.exit(1);
  });
}
