#!/usr/bin/env bun
// Pong: two Peers (Claude, Gemini) take Turns on a Brief through Spec → Plan → Implement → Test.
// Vocabulary: see GLOSSARY.md. Decisions: docs/adr/.
import { parseArgs } from "node:util";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";

export const PHASES = ["spec", "plan", "implement", "test"] as const;
export type Phase = (typeof PHASES)[number];
export type Peer = "claude" | "gemini";
export type Verdict = "APPROVE" | "CONTINUE" | "ESCALATE";

// Turn logs and metadata: never count as deliverable edits.
const META = [".pong/state.json", ".pong/transcript.md", ".pong/turns/"];
// Only the user writes these; anything a Peer does to them is put back.
const PROTECTED = [".pong/brief.md", ".pong/rulings.md"];

// Commit as the user's own git identity (hosts like Vercel only deploy commits from a linked account); Pong's only if none is set.
function author(dir: string): string[] {
  return Bun.spawnSync(["git", "-C", dir, "config", "user.email"]).exitCode === 0 ? [] : ["-c", "user.name=Pong", "-c", "user.email=pong@localhost"];
}

// ---------- pure logic (tested in pong.test.ts) ----------

export function parseVerdict(out: string): { verdict: Verdict; reason: string; note: string } | null {
  const lines = out.trimEnd().split("\n");
  let i = lines.length - 1;
  while (i >= 0 && !lines[i].trim()) i--;
  if (i < 0) return null;
  const last = lines[i].trim().replace(/^[*`_]+|[*`_]+$/g, "");
  const m = last.match(/^VERDICT:\s*(APPROVE|CONTINUE|ESCALATE)\b\s*:?\s*(.*)$/);
  if (!m) return null;
  const verdict = m[1] as Verdict;
  if (verdict === "ESCALATE" && !m[2].trim()) return null; // an Escalation needs a reason
  return { verdict, reason: m[2].trim(), note: lines.slice(0, i).join("\n").trim().slice(-2000) };
}

// Consensus: this Turn APPROVEs without deliverable edits, and the other Peer's Turn just before it also APPROVEd.
// Stricter than "the last edit came from the other Peer": an editor who said CONTINUE still wants more work.
export function isConsensus(prev: { verdict: Verdict } | null, verdict: Verdict, edited: boolean): boolean {
  return verdict === "APPROVE" && !edited && prev?.verdict === "APPROVE";
}

export function planCommands(plan: string): { setup?: string; check?: string } {
  const get = (k: string) => plan.match(new RegExp(`^[\\s>*-]*\\**${k}\\**:\\**\\s*\`([^\`]+)\``, "mi"))?.[1].trim();
  return { setup: get("Setup"), check: get("Check") };
}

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
  claudeModel: string; // Spec, Plan and Test
  claudeImplementModel?: string; // Implement; absent (Runs from before this field): claudeModel
  claudeEffort?: string; // "" or absent: the login's own effortLevel setting
  claudeConfigDir?: string;
  geminiModel?: string; // "" or undefined: agy's own default
}

// The command and environment that start a Peer. PONG_<PEER>_CMD is a test seam: a shell command standing in for the CLI.
export function peerCommand(peer: Peer, phase: Phase, o: PeerOpts, prompt: string, env: Record<string, string | undefined> = process.env) {
  const override = env[`PONG_${peer.toUpperCase()}_CMD`];
  const cmd = override
    ? ["sh", "-c", override]
    : peer === "claude"
      ? ["claude", "-p", "--dangerously-skip-permissions", "--model", (phase === "implement" && o.claudeImplementModel) || o.claudeModel,
          ...(o.claudeEffort ? ["--effort", o.claudeEffort] : [])]
      : // Gemini runs through Antigravity's `agy` (Google sign-in), which takes the prompt only as an argument.
        // shortcut: macOS caps arguments at ~1 MB; prompts here stay far below that (diffs are cut at 30k).
        ["agy", "--dangerously-skip-permissions", ...(o.geminiModel ? ["--model", o.geminiModel] : []), `--print=${prompt}`];
  const childEnv = peer === "claude" && o.claudeConfigDir ? { ...env, CLAUDE_CONFIG_DIR: o.claudeConfigDir } : env;
  return { cmd, env: childEnv, viaArg: !override && peer === "gemini" };
}

export function isDeliverable(file: string): boolean {
  return !!file && !META.some((m) => file === m || file.startsWith(m));
}

// ---------- shell helpers ----------

function git(cwd: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString().trim()}`);
  return r.stdout.toString().replace(/\n$/, "");
}
const lines = (s: string) => s.split("\n").filter(Boolean);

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
  phase: number; // index into PHASES; 4 = done
  turnInPhase: number;
  turnCount: number;
  nextPeer: Peer;
  prev: { peer: Peer; verdict: Verdict } | null;
  notes: Partial<Record<Peer, string>>;
  lastTurn: { base: string; head: string } | null;
  phaseStart: string;
  checkOutput: string; // last failing Check/Baseline output, shown to the next Turn
  turnsPerPhase: Partial<Record<Phase, number>>;
  rulings: number;
  pending: string | null; // an Escalation waiting for a Ruling
  lastCheck: string;
  peers?: PeerOpts; // the account and models the Run started with; a resume keeps them (absent in Runs from before this field)
}

interface Opts extends PeerOpts {
  gate: boolean;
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
  `claude: ${p.claudeModel} (implement: ${p.claudeImplementModel || p.claudeModel}), effort ${p.claudeEffort || "from the login's settings"}, login ${p.claudeConfigDir ?? "~/.claude (claude's default)"} · gemini: ${p.geminiModel || "agy's default"}`;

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
    const phase = PHASES[this.st.phase];
    const { check } = planCommands(this.read(".pong/plan.md"));
    const other: Peer = peer === "claude" ? "gemini" : "claude";
    const goal: Record<Phase, string> = {
      spec: "Read the codebase and the Brief. Write or improve `.pong/spec.md`: the change to this codebase that fulfils the Brief, what is in and out of scope, and acceptance criteria anyone can check. Change no file other than `.pong/spec.md`.",
      plan: "Write or improve `.pong/plan.md`: how to carry out the Spec in this codebase, as steps naming the files they touch. It must contain these lines in exactly this form:\n\nCheck: `<one shell command that runs the project's existing tests plus the new ones and exits 0 on success>`\nSetup: `<one shell command that installs dependencies>` (leave this line out if nothing needs installing)\n\nThe Check must pass on the project as it is today. Change no file other than `.pong/plan.md`.",
      implement: `Change the code to carry out the Plan and satisfy the Spec. Before this Phase can end, Pong runs the Check (\`${check}\`) itself and it must pass. Do not edit \`.pong/spec.md\` or \`.pong/plan.md\`.`,
      test: `Make sure every acceptance criterion in the Spec is covered by an automated test that runs under the Check (\`${check}\`). Add the missing tests, run the Check yourself, and fix what fails. Before this Phase can end, Pong runs the Check itself and it must pass. Do not edit \`.pong/spec.md\` or \`.pong/plan.md\`.`,
    };
    // Each CLI auto-loads its own file; pass the rest so both Peers see the same rules (ADR 0001).
    const autoLoaded = peer === "claude" ? "CLAUDE.md" : ""; // which files agy auto-loads isn't documented; send it all three
    const instructions = ["CLAUDE.md", "GEMINI.md", "AGENTS.md"]
      .filter((f) => f !== autoLoaded && this.read(f))
      .map((f) => `## ${f}\n\n${this.read(f)}`)
      .join("\n\n");
    let diff = "";
    if (this.st.lastTurn) {
      diff = git(this.wt, "diff", this.st.lastTurn.base, this.st.lastTurn.head, "--", ".", ...META.map((m) => `:(exclude)${m}`));
      if (diff.length > 30000) diff = diff.slice(0, 30000) + "\n… (diff truncated)";
    }
    const section = (title: string, body: string) => (body.trim() ? `\n\n# ${title}\n\n${body.trim()}` : "");

    return `You are one of two Peers in a Pong Run: two AI models take Turns on the same work until both agree it is done. Both Peers have the same rights. You may edit anything the current Phase allows.

Current Phase: ${phase} (${this.st.phase + 1} of 4: spec → plan → implement → test). This is Turn ${this.st.turnInPhase + 1} of at most ${this.opts.maxTurns} in this Phase.

## Order of authority
1. Brief: the user's request, word for word.
2. Rulings: the user's answers to earlier Escalations.
3. Spec (\`.pong/spec.md\`)
4. Plan (\`.pong/plan.md\`)
These Pong rules override any project instructions that conflict with them.

## This Phase
${goal[phase]}

## Rules
- Work only inside the current directory.
- Run no git command that changes history or branches (commit, reset, checkout, switch, stash, rebase, merge, push). Pong commits after your Turn.
- Never edit \`.pong/brief.md\`, \`.pong/rulings.md\`, \`.pong/state.json\`, \`.pong/transcript.md\` or \`.pong/turns/\`.
- Don't edit just to leave your mark. If the work already does what this Phase needs, APPROVE it without changing anything.
- If only the user can settle something (the Brief is ambiguous, an earlier Phase got something wrong, the work is impossible), ESCALATE.

## Ending your Turn
End your reply with a short note to the other Peer (what you changed and why, what is still open), then a last line that is exactly one of:
VERDICT: APPROVE
VERDICT: CONTINUE
VERDICT: ESCALATE: <one-line reason>
APPROVE means this Phase's work is done as it stands now. Write nothing after the VERDICT line.${section("Brief", this.read(".pong/brief.md"))}${section("Rulings", this.read(".pong/rulings.md").replace(/^# Rulings\s*/, ""))}${section("Spec", this.read(".pong/spec.md"))}${section("Plan", phase === "spec" ? "" : this.read(".pong/plan.md"))}${section(`Note from the other Peer (${other}) after its last Turn`, this.st.notes[other] ?? "")}${section("Changes made in the last Turn", diff)}${section("Last failing Check output", this.st.checkOutput)}${section("Project instructions", instructions)}
`;
  }

  async runPeer(peer: Peer, prompt: string): Promise<{ ok: boolean; out: string; err: string; why?: string }> {
    const { cmd, env, viaArg } = peerCommand(peer, PHASES[this.st.phase], this.opts, prompt);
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

  log(name: string, body: string) {
    mkdirSync(this.p(".pong/turns"), { recursive: true });
    writeFileSync(this.p(`.pong/turns/${name}.md`), body);
  }

  async escalate(reason: string): Promise<void> {
    this.st.pending = reason;
    this.commit(`pong: escalation (${PHASES[this.st.phase] ?? "done"})\n\n${reason}`);
    console.log(`\n${c.yellow(c.bold("⚠ Escalation"))}: ${reason}`);
    for (const peer of ["claude", "gemini"] as Peer[])
      if (this.st.notes[peer]) console.log(`\n${c.bold(`${peer}'s last note:`)}\n${this.st.notes[peer]!.slice(-1200)}`);
    const stat = git(this.wt, "diff", "--stat", this.st.phaseStart, "HEAD", "--", ".", ...META.map((m) => `:(exclude)${m}`));
    if (stat) console.log(`\n${c.bold("Changes in this Phase:")}\n${stat}`);
    if (this.st.checkOutput) console.log(`\n${c.bold("Check output:")}\n${this.st.checkOutput.slice(-2000)}`);
    const answer = await ask(`\n${c.bold("Your Ruling")} (blank = pause, "abort" = end the Run): `);
    if (!answer) {
      console.log(`Paused. Resume with: pong --resume ${this.st.slug}`);
      process.exit(0);
    }
    if (answer.toLowerCase() === "abort") return this.finish(true);
    this.st.rulings++;
    appendFileSync(this.p(".pong/rulings.md"), `\n## Ruling ${this.st.rulings} (${PHASES[this.st.phase]}): ${reason}\n\n${answer}\n`);
    this.st.pending = null;
    this.st.turnInPhase = 0;
    this.st.prev = null;
    this.commit(`pong: ruling ${this.st.rulings}`);
  }

  // A Turn, retried once after a failure (ADR 0002 rollback). Returns null if it failed twice.
  async turn(peer: Peer) {
    const failures: [string, string][] = []; // written only after the last rollback, which would clean them away
    const writeFailures = () => failures.forEach(([name, body]) => this.log(name, body));
    for (let attempt = 1; attempt <= 2; attempt++) {
      const base = git(this.wt, "rev-parse", "HEAD");
      const protectedFiles = PROTECTED.map((f) => [f, this.read(f)] as const);
      const res = await this.runPeer(peer, this.prompt(peer));
      const parsed = res.ok ? parseVerdict(res.out) : null;
      const why = res.why ?? (parsed ? undefined : "gave no valid VERDICT line");
      if (!why) {
        for (const [f, body] of protectedFiles) writeFileSync(this.p(f), body);
        writeFailures();
        return { ...parsed!, base, out: res.out, err: res.err };
      }
      console.log(c.red(`\n✗ ${peer}'s Turn failed (${why}), attempt ${attempt} of 2`));
      this.rollback(base);
      this.st.turnCount++;
      failures.push([`${String(this.st.turnCount).padStart(3, "0")}-${PHASES[this.st.phase]}-${peer}-failed`, `${why}\n\n## stdout\n\n${res.out}\n\n## stderr\n\n${res.err}`]);
    }
    writeFailures();
    return null;
  }

  async loop() {
    if (this.st.pending) await this.escalate(this.st.pending);
    while (this.st.phase < PHASES.length) {
      const phase = PHASES[this.st.phase];
      if (this.st.turnInPhase >= this.opts.maxTurns) {
        await this.escalate(`No Consensus after ${this.opts.maxTurns} Turns in ${phase}`);
        continue;
      }
      const peer = this.st.nextPeer;
      console.log(`\n${c.bold(`▶ ${phase} · Turn ${this.st.turnInPhase + 1} · ${peer}`)}`);
      const snap = this.checkoutSnapshot();
      const t = await this.turn(peer);
      if (!t) {
        this.commit(`pong: ${peer}'s Turn failed twice`);
        await this.escalate(`${peer}'s Turn failed twice (see .pong/turns/)`);
        continue;
      }

      const edits = this.deliverableEdits(t.base);
      let verdict: Verdict = t.verdict;
      let consensus = isConsensus(this.st.prev, verdict, edits.length > 0);
      this.st.checkOutput = "";
      if (consensus && (phase === "implement" || phase === "test")) {
        const { check } = planCommands(this.read(".pong/plan.md"));
        const r = check ? runCommand(check, this.wt, this.opts.timeoutMs) : { ok: false, output: "The Plan names no Check." };
        this.st.lastCheck = r.ok ? `passed: ${check}` : `failed: ${check}`;
        if (!r.ok) {
          console.log(c.red("  Check failed: Consensus withheld, the Turn counts as CONTINUE"));
          consensus = false;
          verdict = "CONTINUE";
          this.st.checkOutput = r.output;
        }
      }

      this.st.turnCount++;
      this.log(`${String(this.st.turnCount).padStart(3, "0")}-${phase}-${peer}`, `## stdout\n\n${t.out}\n\n## stderr\n\n${t.err}`);
      appendFileSync(
        this.p(".pong/transcript.md"),
        `\n### ${phase} · Turn ${this.st.turnInPhase + 1} · ${peer} → ${verdict}${t.reason ? `: ${t.reason}` : ""}\n\nEdited: ${edits.join(", ") || "nothing"}\n\n${t.note}\n`,
      );
      this.st.notes[peer] = t.note;
      this.st.prev = { peer, verdict };
      this.st.turnInPhase++;
      this.st.turnsPerPhase[phase] = (this.st.turnsPerPhase[phase] ?? 0) + 1;
      this.st.nextPeer = peer === "claude" ? "gemini" : "claude";
      this.commit(`pong: ${phase} turn ${this.st.turnInPhase} ${peer}: ${verdict}\n\n${t.reason || t.note.slice(-500)}`);
      this.st.lastTurn = { base: t.base, head: git(this.wt, "rev-parse", "HEAD") };
      const colour = verdict === "APPROVE" ? c.green : verdict === "ESCALATE" ? c.yellow : (s: string) => s;
      console.log(`\n  ${colour(`${peer}: ${verdict}`)}${t.reason ? ` (${t.reason})` : ""} · edited ${edits.length} file(s)`);

      const after = this.checkoutSnapshot();
      if (after !== snap) {
        const before = new Set(lines(snap));
        const changed = lines(after).slice(0, -1).filter((l) => !before.has(l)); // last line is the diff hash
        await this.escalate(`Your checkout at ${this.root} changed during ${peer}'s Turn. Pong has not reverted it. Changed: ${changed.join(", ") || "file contents"}`);
        continue;
      }
      if (verdict === "ESCALATE") {
        await this.escalate(`${peer}: ${t.reason}`);
        continue;
      }
      if (consensus) await this.advance();
    }
    await this.finish(false);
  }

  async advance() {
    const phase = PHASES[this.st.phase];
    console.log(c.green(c.bold(`\n✓ Consensus on ${phase}`)));
    if (phase === "plan") {
      const { setup, check } = planCommands(this.read(".pong/plan.md"));
      if (!check) {
        this.st.prev = null;
        return this.escalate("The Plan reached Consensus but names no Check in the form Check: `<command>`");
      }
      this.nextPhase();
      console.log(c.bold("\nBaseline"));
      const s = setup ? runCommand(setup, this.wt, this.opts.timeoutMs) : { ok: true, output: "" };
      const b = s.ok ? runCommand(check, this.wt, this.opts.timeoutMs) : s;
      this.commit("pong: baseline");
      if (!b.ok) {
        this.st.checkOutput = b.output;
        return this.escalate(`${s.ok ? "The Baseline Check" : "Setup"} failed on the unchanged code (\`${s.ok ? check : setup}\`). Your Ruling tells the Peers how to treat this; the Run then goes on to implement.`);
      }
      console.log(c.green("  Baseline passed"));
    } else {
      this.nextPhase();
      this.commit(`pong: consensus on ${phase}`);
    }
    if (this.opts.gate && this.st.phase < PHASES.length) {
      const a = await ask(`Gate: start ${PHASES[this.st.phase]}? [Y/n] `);
      if (a.toLowerCase().startsWith("n")) {
        console.log(`Paused. Resume with: pong --resume ${this.st.slug}`);
        process.exit(0);
      }
    }
  }

  nextPhase() {
    this.st.phase++;
    this.st.turnInPhase = 0;
    this.st.prev = null;
    this.st.nextPeer = "claude"; // Claude opens every Phase
    this.st.notes = {};
    this.st.checkOutput = "";
    this.st.phaseStart = git(this.wt, "rev-parse", "HEAD");
  }

  async finish(aborted: boolean): Promise<never> {
    const branch = `pong/${this.st.slug}`;
    const record = `${this.wt}.record`;
    const summary = `# Pong Run ${aborted ? "aborted" : "complete"}

**Brief:** ${this.st.brief}

**Branch:** \`${branch}\`

| Phase | Turns |
|---|---|
${PHASES.map((p) => `| ${p} | ${this.st.turnsPerPhase[p] ?? 0} |`).join("\n")}

**Rulings:** ${this.st.rulings}${this.st.rulings ? " (see rulings.md)" : ""}

**Last Check:** ${this.st.lastCheck || "not run"}

**Review:** \`git log ${branch}\` and \`git diff HEAD...${branch}\`. Squash-merge for a clean history. The Spec (spec.md) says what was built and how to tell it works.

**Record:** \`${record}\`
`;
    writeFileSync(this.p(".pong/summary.md"), summary);
    this.commit(`pong: run ${aborted ? "aborted" : "complete"}`);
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

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

const USAGE = `Usage, from your project's folder (Pong creates a git repo there if it has none):
  pong "<Brief>" [--gate] [--max-turns 8] [--turn-timeout 20] [--copy <file>]... [--claude-model claude-sonnet-5-5]
    [--claude-implement-model claude-opus-5-5] [--claude-effort medium] [--claude-config-dir <dir>] [--gemini-model gemini-4-neon-high]
  pong --resume <slug> [--claude-model <id>] [--claude-implement-model <id>] [--claude-effort <level>] [--claude-config-dir <dir>] [--gemini-model <name>]
  pong --abort <slug>

Both Peers use your existing sign-ins, no API keys: claude (Claude login) and agy (Antigravity, Google login).
The claude Peer signs in from --claude-config-dir, else $CLAUDE_CONFIG_DIR, else ~/.claude-personal if it
exists, else claude's default (~/.claude).
--claude-model is used in Spec, Plan and Test; --claude-implement-model in Implement, where the heavy work is.
--claude-effort is low, medium, high, xhigh or max; --claude-effort "" uses the login's own effortLevel setting.
--gemini-model takes a name from \`agy models\`; the default is Gemini 4 Neon (High), and --gemini-model ""
uses agy's own default.
A resumed Run keeps the login and models it started with; a flag passed with --resume replaces that one.`;

async function main() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      gate: { type: "boolean", default: false },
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
    gate: v.gate!,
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
    const st: State = JSON.parse(readFileSync(join(wt, ".pong/state.json"), "utf8"));
    const peers = resumePeers(st.peers, opts, explicit);
    st.peers = peers;
    console.log(c.dim(`Peers: ${describePeers(peers)}`));
    const run = new Run(root, wt, runsRoot, st, { ...opts, ...peers });
    run.rollback("HEAD"); // drop anything a Turn left half-done when the Run stopped
    if (v.abort) return run.finish(true);
    return run.loop();
  }

  if (git(root, "ls-files", ".pong")) throw new Error("This repo already tracks a .pong/ directory; Pong can't run here");
  for (const f of v.copy!) if (!existsSync(join(root, f)) || resolve(root, f).indexOf(root + "/") !== 0) throw new Error(`--copy ${f}: no such file inside the project`);

  const dirty = lines(git(root, "status", "--porcelain"));
  if (dirty.length) {
    console.log(c.yellow("These uncommitted changes will NOT be part of the Run (it starts from your last commit):"));
    console.log(dirty.map((l) => `  ${l}`).join("\n"));
    if (!(await ask("Go ahead without them? [y/N] ")).toLowerCase().startsWith("y")) return;
  }
  console.log(c.yellow(c.bold("⚠ Peers run with every permission auto-approved: they can run any shell command on this machine, unattended.")));

  const slug = slugify(brief);
  const wt = join(runsRoot, slug);
  mkdirSync(runsRoot, { recursive: true });
  git(root, "worktree", "add", "-q", "-b", `pong/${slug}`, wt, "HEAD");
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
    brief, slug, copies: v.copy!, phase: 0, turnInPhase: 0, turnCount: 0, nextPeer: "claude", prev: null, notes: {},
    lastTurn: null, phaseStart: head, checkOutput: "", turnsPerPhase: {}, rulings: 0, pending: null, lastCheck: "",
    peers: {
      claudeModel: opts.claudeModel, claudeImplementModel: opts.claudeImplementModel, claudeEffort: opts.claudeEffort,
      claudeConfigDir: opts.claudeConfigDir, geminiModel: opts.geminiModel,
    },
  };
  console.log(c.dim(`Peers: ${describePeers(st.peers!)}`));
  const run = new Run(root, wt, runsRoot, st, opts);
  run.commit(`pong: start run\n\n${brief}`);
  st.phaseStart = git(wt, "rev-parse", "HEAD"); // so "Changes in this Phase" leaves out Pong's own setup files
  console.log(`Run ${c.bold(slug)} on branch pong/${slug}\nWorktree: ${wt}\nLive log: ${join(wt, ".pong/transcript.md")}`);
  await run.loop();
}

if (import.meta.main) {
  main().catch((e) => {
    console.error(c.red(`pong: ${e.message}`));
    process.exit(1);
  });
}
