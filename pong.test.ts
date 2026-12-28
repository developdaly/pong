import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyReply, openT1, parseReply, parseWork, report, runOut, verdict, waitingOn, type Objection, type Peer, type Reply, type Severity } from "./objections";
import { buildPrompt, type PromptInput } from "./prompts";
import { absPath, claudeConfigDir, forkPoint, isDeliverable, peerCommand, resumePeers, slugify } from "./pong";

test("slugify and deliverable filter", () => {
  expect(slugify("I need a landing page to sell a t-shirt!", new Date("2026-11-24T12:34:00Z"))).toBe("i-need-a-landing-page-202611241234");
  expect(slugify("???", new Date("2026-11-24T12:34:00Z"))).toBe("run-202611241234");
  expect(isDeliverable("a.md")).toBe(true);
  expect(isDeliverable(".pong/work.md")).toBe(true);
  expect(isDeliverable(".pong/turns/001-opening-claude.md")).toBe(false);
  expect(isDeliverable(".pong/brief.md")).toBe(false);
  expect(isDeliverable(".pong/rulings.md")).toBe(false);
  expect(isDeliverable(".pong/state.json")).toBe(false);
});

test("claude Peer login: flag, then $CLAUDE_CONFIG_DIR, then ~/.claude-personal if it exists", () => {
  const all = () => true;
  expect(claudeConfigDir("/x/.claude-work", { CLAUDE_CONFIG_DIR: "/y" }, "/h", all)).toBe("/x/.claude-work"); // flag wins
  expect(claudeConfigDir(undefined, { CLAUDE_CONFIG_DIR: "/y" }, "/h", all)).toBe("/y");
  expect(claudeConfigDir(undefined, {}, "/h", all)).toBe("/h/.claude-personal");
  expect(claudeConfigDir(undefined, { CLAUDE_CONFIG_DIR: "" }, "/h", all)).toBe("/h/.claude-personal");
  expect(claudeConfigDir("~/.claude-work", {}, "/h", all)).toBe("/h/.claude-work"); // unexpanded ~ from --opt=~/x
  expect(claudeConfigDir(undefined, {}, "/h", () => false)).toBeUndefined(); // no personal login: claude's own default
  expect(() => claudeConfigDir("/missing", {}, "/h", () => false)).toThrow("/missing doesn't exist (from --claude-config-dir)");
  expect(() => claudeConfigDir(undefined, { CLAUDE_CONFIG_DIR: "/gone" }, "/h", () => false)).toThrow("$CLAUDE_CONFIG_DIR");
});

test("absPath expands ~ and resolves relative paths against the start folder", () => {
  expect(absPath("~", "/h", "/w")).toBe("/h");
  expect(absPath("~/a", "/h", "/w")).toBe("/h/a");
  expect(absPath("../cfg", "/h", "/w/p")).toBe("/w/cfg");
  expect(absPath("~x/a", "/h", "/w")).toBe("/w/~x/a"); // ~user isn't expanded
});

test("peerCommand: claude gets the login and model, gemini doesn't get the login", () => {
  const o = { claudeModel: "claude-opus-5-5", claudeConfigDir: "/h/.claude-personal", geminiModel: "gemini-4-neon-high" };
  const env = { PATH: "/bin", CLAUDE_CONFIG_DIR: "/parent" };
  const cl = peerCommand("claude", "opening", o, "hi", env);
  expect(cl.cmd).toEqual(["claude", "-p", "--dangerously-skip-permissions", "--model", "claude-opus-5-5"]);
  expect(cl.env.CLAUDE_CONFIG_DIR).toBe("/h/.claude-personal");
  expect(cl.viaArg).toBe(false);
  const ge = peerCommand("gemini", "review", o, "hi", env);
  expect(ge.cmd).toEqual(["agy", "--dangerously-skip-permissions", "--model", "gemini-4-neon-high", "--print=hi"]);
  expect(ge.env.CLAUDE_CONFIG_DIR).toBe("/parent");
  expect(ge.viaArg).toBe(true);
  expect(peerCommand("gemini", "review", { ...o, geminiModel: "" }, "hi", env).cmd).toEqual(["agy", "--dangerously-skip-permissions", "--print=hi"]);
  expect(peerCommand("claude", "opening", { ...o, claudeConfigDir: undefined }, "hi", { PATH: "/bin" }).env.CLAUDE_CONFIG_DIR).toBeUndefined();
  const seam = peerCommand("claude", "opening", o, "hi", { PONG_CLAUDE_CMD: "echo x" });
  expect(seam).toMatchObject({ cmd: ["sh", "-c", "echo x"], viaArg: false });
  expect(seam.env.CLAUDE_CONFIG_DIR).toBe("/h/.claude-personal");
});

test("peerCommand: claude uses the Making model in Making only, and passes effort when set", () => {
  const o = { claudeModel: "sonnet-x", claudeImplementModel: "opus-x", claudeEffort: "medium" };
  expect(peerCommand("claude", "review", o, "hi", {}).cmd).toEqual(["claude", "-p", "--dangerously-skip-permissions", "--model", "sonnet-x", "--effort", "medium"]);
  expect(peerCommand("claude", "making", o, "hi", {}).cmd).toEqual(["claude", "-p", "--dangerously-skip-permissions", "--model", "opus-x", "--effort", "medium"]);
  // A Run from before these fields: one model throughout, effort from the login's settings
  expect(peerCommand("claude", "making", { claudeModel: "old" }, "hi", {}).cmd).toEqual(["claude", "-p", "--dangerously-skip-permissions", "--model", "old"]);
  expect(peerCommand("claude", "exchange", { ...o, claudeEffort: "" }, "hi", {}).cmd).not.toContain("--effort");
  expect(peerCommand("gemini", "exchange", { ...o, geminiModel: "" }, "hi", {}).cmd).toEqual(["agy", "--dangerously-skip-permissions", "--print=hi"]);
});

test("the spawned claude process really sees the login folder", () => {
  const { cmd, env } = peerCommand("claude", "opening", { claudeModel: "m", claudeConfigDir: "/h/.claude-x" }, "", { ...process.env, PONG_CLAUDE_CMD: 'printf %s "$CLAUDE_CONFIG_DIR"' });
  const r = Bun.spawnSync(cmd, { env, stdout: "pipe" });
  expect(r.stdout.toString()).toBe("/h/.claude-x");
});

test("resumePeers keeps the Run's login and models unless a flag was passed", () => {
  const saved = { claudeModel: "old", claudeConfigDir: "/h/.claude-work", geminiModel: "g-old" };
  const now = { claudeModel: "new", claudeConfigDir: "/h/.claude-personal", geminiModel: "g-new" };
  expect(resumePeers(saved, now, {})).toEqual(saved);
  expect(resumePeers(saved, now, { claudeConfigDir: true })).toEqual({ ...saved, claudeConfigDir: "/h/.claude-personal" });
  expect(resumePeers(undefined, now, {})).toEqual(now); // a Run from before Pong saved these
  // A Run from before effort and the Implement model were saved keeps running the way it started
  const tuned = { ...now, claudeImplementModel: "opus", claudeEffort: "medium" };
  expect(resumePeers(saved, tuned, {})).toEqual({ ...saved, claudeImplementModel: undefined, claudeEffort: undefined });
  expect(resumePeers(saved, tuned, { claudeEffort: true }).claudeEffort).toBe("medium");
});

test("parseReply reads objections, answers and the last line", () => {
  const r = parseReply("Checked the cache.\n\nOBJECTION blocking | src/a.ts:40 | Empty query returns all | even private rows\n- **OBJECTION minor | README.md:3 | Flag is misspelled**\nANSWER G1 FIXED: added the index\nANSWER c2 ACCEPT\n**TURN: DONE**\n\n", "exchange");
  expect(r).toMatchObject({
    end: "DONE", note: "Checked the cache.",
    objections: [
      { severity: "blocking", where: "src/a.ts:40", text: "Empty query returns all | even private rows" },
      { severity: "minor", where: "README.md:3", text: "Flag is misspelled" },
    ],
    answers: [{ id: "G1", kind: "FIXED", text: "added the index" }, { id: "C2", kind: "ACCEPT", text: "" }],
  });
  expect(parseReply("x\nTURN: ESCALATE: which folder?", "review")).toMatchObject({ end: "ESCALATE", reason: "which folder?" });
});

test("parseReply says why a reply is invalid instead of dropping lines", () => {
  for (const bad of ["", "TURN: DONE\nthanks!", "TURN: MAYBE", "TURN: ESCALATE", "TURN: CONTINUE"])
    expect(parseReply(bad, "exchange")).toBeString();
  expect(parseReply("TURN: CONTINUE", "making")).toMatchObject({ end: "CONTINUE" });
  for (const bad of ["OBJECTION high | a.ts:1 | x", "OBJECTION blocking | a.ts:1", "ANSWER G1: FIXED", "ANSWER G1 DISPUTED", "ANSWER G1 HOLD:"])
    expect(parseReply(`${bad}\nTURN: DONE`, "exchange")).toContain(bad);
});

test("parseReply reads or refuses objections and answers however they are decorated", () => {
  const raise = "OBJECTION blocking | a.ts:1 | `x` leaks";
  for (const line of [raise, `1. ${raise}`, `2) ${raise}`, `+ ${raise}`, `• ${raise}`, `### ${raise}`, `- [ ] ${raise}`, `- [x] ${raise}`, `1. **${raise}**`,
    "**OBJECTION** blocking | a.ts:1 | `x` leaks", "**OBJECTION blocking** | a.ts:1 | `x` leaks", "Objection Blocking | a.ts:1 | `x` leaks"])
    expect([line, parseReply(`${line}\nTURN: DONE`, "review")]).toMatchObject([line, { objections: [{ severity: "blocking", where: "a.ts:1", text: "`x` leaks" }], note: "" }]);
  for (const line of ["1. ANSWER G1 FIXED: `x` gone", "**ANSWER G1 FIXED:** `x` gone", "**ANSWER G1** FIXED: `x` gone", "Answer g1 Fixed: `x` gone", "ANSWER G1 FIXED `x` gone"])
    expect([line, parseReply(`${line}\nTURN: DONE`, "exchange")]).toMatchObject([line, { answers: [{ id: "G1", kind: "FIXED", text: "`x` gone" }], note: "" }]);
  for (const bad of ["1. OBJECTION high | a.ts:1 | x", "Objection (blocking): a.ts:1 leaks", "2. ANSWER G1: FIXED"])
    expect(parseReply(`${bad}\nTURN: DONE`, "exchange")).toBeString();
  expect(parseReply("Objection handling is fine.\nAnswering later.\nTURN: DONE", "review")).toMatchObject({ objections: [], answers: [] }); // prose
});

test("parseWork needs Exists and a Check line, or Check: none", () => {
  expect(parseWork("The plan.\n\nExists: yes\n- **Check:** `bun test`\nSetup: `bun install`")).toEqual({ exists: true, check: "bun test", setup: "bun install" });
  expect(parseWork("- `Exists: yes`\n- `Check: none`")).toMatchObject({ exists: true }); // copied with the prompt's backticks
  expect(parseWork("Exists: no\nCheck: none")).toEqual({ exists: false, check: undefined, setup: undefined });
  expect(parseWork("Exists: yes\nCheck: bun test")).toBeNull(); // no backticks: refuse, don't skip the tests
  expect(parseWork("Check: `bun test`")).toBeNull();
});

function play(...turns: [Peer, string][]): Objection[] {
  const objs: Objection[] = [];
  for (const [peer, text] of turns) applyReply(objs, peer, parseReply(`${text}\nTURN: DONE`, "exchange") as Reply);
  return objs;
}
const RAISE = "OBJECTION blocking | a.ts:1 | Leaks rows";
const settle = (answer: string, ...then: string[]) =>
  play(["gemini", RAISE], ...then.flatMap((t): [Peer, string][] => [["claude", answer], ["gemini", t]]))[0].result;

test("every row of the objection table", () => {
  expect(settle("ANSWER G1 FIXED: a", "ANSWER G1 ACCEPT")).toBe("fixed");
  expect(settle("ANSWER G1 DISPUTED: a", "ANSWER G1 ACCEPT")).toBe("withdrawn");
  expect(settle("ANSWER G1 STANDS: a", "ANSWER G1 ACCEPT")).toBe("unfixed");
  expect(settle("ANSWER G1 FIXED: a", "ANSWER G1 HOLD: b")).toBeUndefined();
  expect(settle("ANSWER G1 FIXED: a", "ANSWER G1 HOLD: b", "ANSWER G1 HOLD: c")).toBe("disagreement");
  expect(settle("ANSWER G1 DISPUTED: a", "ANSWER G1 HOLD: b", "ANSWER G1 HOLD: c")).toBe("disagreement");
  expect(settle("ANSWER G1 STANDS: a", "ANSWER G1 HOLD: b", "ANSWER G1 HOLD: c")).toBe("unfixed");
});

test("answers that don't apply are ignored and reported", () => {
  const objs = play(["gemini", RAISE]);
  const say = (p: Peer, t: string) => applyReply(objs, p, parseReply(`${t}\nTURN: DONE`, "exchange") as Reply).ignored;
  expect(say("gemini", "ANSWER G1 FIXED: mine")).toHaveLength(1);  // the raiser never makes the fix
  expect(say("gemini", "ANSWER G1 ACCEPT")).toHaveLength(1);       // nothing to accept yet
  expect(say("claude", "ANSWER G9 FIXED: x")).toHaveLength(1);
  expect(waitingOn(objs[0])).toBe("claude");
});

test("T1: only the Check settles it", () => {
  const objs: Objection[] = [];
  openT1(objs, "bun test", "Check");
  for (const t of ["ANSWER T1 STANDS: x", "ANSWER T1 DISPUTED: x", "ANSWER T1 FIXED: x"])
    applyReply(objs, "claude", parseReply(`${t}\nTURN: DONE`, "exchange") as Reply);
  expect(objs[0]).toMatchObject({ id: "T1", by: "pong", severity: "blocking", where: "`bun test`", text: "The Check fails." });
  expect(objs[0].thread.map((x) => x.kind)).toEqual(["FIXED"]);
  expect(objs[0].result).toBeUndefined();
  objs[0].result = "fixed";
  openT1(objs, "bun test", "Check");
  expect(objs).toHaveLength(1);
  expect(waitingOn(objs[0])).toBe("either");
  runOut(objs);
  expect(objs[0]).toMatchObject({ result: "unfixed", outOfTurns: true });
});

test("verdict: Not ready, then Split, then Ready", () => {
  const o = (severity: Severity, result: Objection["result"]) => ({ id: "G1", by: "gemini", severity, where: "a", text: "b", thread: [], result }) as Objection;
  expect(verdict([])).toBe("Ready");
  expect(verdict([o("minor", "disagreement"), o("minor", "unfixed"), o("blocking", "fixed")])).toBe("Ready");
  expect(verdict([o("blocking", "disagreement")])).toBe("Split");
  expect(verdict([o("blocking", "disagreement"), o("blocking", "unfixed")])).toBe("Not ready");
});

test("objections are numbered per Peer, across Turns", () => {
  expect(play(["claude", RAISE], ["gemini", RAISE], ["claude", RAISE]).map((o) => o.id)).toEqual(["C1", "G1", "C2"]);
});

const reportOn = (objections: Objection[], over: Partial<Parameters<typeof report>[0]> = {}) =>
  report({ title: verdict(objections), brief: "b", objections, tests: { state: "passed", cmd: "bun test", output: "" }, checked: {}, rulings: 0, branch: "pong/x", record: "/r", ...over });

test("report: verdict, one summary line, then the objections by result", () => {
  const objs = play(
    ["gemini", [RAISE, RAISE, RAISE, RAISE, "OBJECTION blocking | s.ts:88 | Cached per query"].join("\n")],
    ["claude", "ANSWER G1 FIXED: a\nANSWER G2 FIXED: a\nANSWER G3 FIXED: a\nANSWER G4 DISPUTED: a\nANSWER G5 DISPUTED: the query has the user id"],
    ["gemini", "ANSWER G1 ACCEPT\nANSWER G2 ACCEPT\nANSWER G3 ACCEPT\nANSWER G4 ACCEPT\nANSWER G5 HOLD: not on that path"],
    ["claude", "ANSWER G5 DISPUTED: it does"],
    ["gemini", "ANSWER G5 HOLD: no"],
  );
  const r = reportOn(objs, { checked: { gemini: "read s.ts" } });
  expect(r.split("\n").slice(0, 2)).toEqual(["# Split", "1 blocking disagreement. Tests passed. 3 fixed, 1 withdrawn."]);
  expect(r).toContain("Gemini: Cached per query");
  expect(r).toContain("Claude: the query has the user id");
  expect(r).toContain("Fixed by Claude");
  expect(r).toContain("read s.ts");
  expect(r.indexOf("## Disagreements")).toBeLessThan(r.indexOf("## Fixed"));
});

test("report: nothing found, out of Turns, failed tests, unseen change", () => {
  const none = reportOn([], { tests: { state: "none", cmd: "", output: "" } });
  expect(none.split("\n").slice(0, 2)).toEqual(["# Ready", "No objections. No tests to run."]);
  expect(none).not.toContain("## Fixed");
  const objs = play(["gemini", RAISE.replace("blocking", "minor")]);
  openT1(objs, "bun test", "Check");
  runOut(objs);
  const r = reportOn(objs, { tests: { state: "failed", cmd: "bun test", output: "boom" }, unseen: true });
  expect(r.split("\n").slice(0, 2)).toEqual(["# Not ready", "1 blocking not fixed. Tests failed. 1 minor left."]);
  expect(r).toContain("ran out of Turns");
  expect(r).toContain("boom");
  expect(r).toContain("The other Peer did not see the last change.");
});

const objection = (id: string, by: Objection["by"], over: Partial<Objection> = {}): Objection =>
  ({ id, by, severity: "blocking", where: "a.ts:1", text: `fault ${id}`, thread: [], ...over });
const g1 = objection("G1", "gemini");
const c1Answered = objection("C1", "claude", { thread: [{ by: "gemini", kind: "FIXED", text: "done" }] });
const g2Settled = objection("G2", "gemini", { result: "fixed" });
const t1 = objection("T1", "pong");
const input: PromptInput = {
  stage: "review", peer: "gemini", turn: 1, maxTurns: 8, brief: "Review a.md", rulings: "", work: "Exists: yes\nCheck: none", instructions: "",
  range: null, tests: { state: "none", cmd: "", output: "" }, objections: [], lastChange: null, note: "",
};

test("the First review prompt is neutral and pastes no diff", () => {
  const p = buildPrompt({ ...input, range: { base: "aaa111", head: "bbb222" }, objections: [g1] });
  expect(p).not.toMatch(/claude|gemini/i); // doesn't say who made the work
  expect(p).toContain("git diff aaa111 bbb222 -- . ':(exclude).pong'");
  expect(p).not.toContain(g1.text);
  expect(p).toContain("CHECKED");
});

test("the Exchange prompt sorts objections by who has to act", () => {
  const p = buildPrompt({ ...input, stage: "exchange", peer: "claude", objections: [g1, c1Answered, t1, g2Settled], lastChange: { base: "ccc", head: "ddd" } });
  const part = (title: string) => p.split(`## ${title}`)[1]!.split("\n## ")[0];
  expect(part("Answer these")).toContain("G1");
  expect(part("Answer these")).toContain("T1");
  expect(part("Answer these")).not.toContain("C1");
  expect(part("Accept or hold these")).toContain("C1");
  expect(part("Settled")).toContain("G2");
  expect(p).toContain("git diff ccc ddd");
  const other = buildPrompt({ ...input, stage: "exchange", peer: "gemini", objections: [g1, c1Answered] });
  expect(other.split("## Waiting for the other Peer")[1]).toContain("C1");
});

test("prompts: CONTINUE only in Making, failing tests shown to reviewers, empty sections left out", () => {
  const failed = { state: "failed" as const, cmd: "bun test", output: "boom" };
  for (const stage of ["opening", "making", "review", "exchange"] as const) {
    const p = buildPrompt({ ...input, stage, tests: failed });
    expect(p.includes("TURN: CONTINUE")).toBe(stage === "making");
    expect(p).toContain("Write nothing after the TURN line");
    expect(p).toContain("Review a.md");
    expect(p).not.toContain("# Rulings");
    if (stage === "review" || stage === "exchange") expect(p).toContain("boom");
  }
  expect(buildPrompt({ ...input, stage: "making", note: "half done" })).toContain("half done");
});

// ---------- whole Runs, with shell scripts standing in for the Peers ----------

const GIT = ["-c", "user.name=t", "-c", "user.email=t@t"];
function sh(cmd: string, cwd: string): string {
  const r = Bun.spawnSync(["sh", "-c", cmd], { cwd, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`${cmd}: ${r.stderr}`);
  return r.stdout.toString();
}

// Runs the real pong.ts in a throwaway project. Each Peer's Turns are shell snippets, run in order in the Run's
// worktree, with $OUT pointing at a folder outside it. A Turn with no snippet fails.
function pongRun(turns: Record<Peer, string[]>, o: { args?: string[]; stdin?: string; before?: string; brief?: string } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pong-test-")));
  const repo = join(dir, "repo"), outDir = join(dir, "out"), home = join(dir, "home");
  for (const d of [repo, outDir, home]) mkdirSync(d);
  writeFileSync(join(dir, "peer.sh"), `n=$(( $(cat "$OUT/$1.n" 2>/dev/null || echo 0) + 1 )); echo $n > "$OUT/$1.n"\ncat > "$OUT/$1-$n.prompt"; . "$OUT/$1-$n.turn"\n`);
  for (const peer of ["claude", "gemini"] as Peer[]) turns[peer].forEach((t, i) => writeFileSync(join(outDir, `${peer}-${i + 1}.turn`), `${t}\n`));
  sh(`git init -q -b main && echo start > a.md && git add -A && git ${GIT.join(" ")} commit -qm start`, repo);
  if (o.before) sh(o.before, repo);
  const env = { ...process.env, HOME: home, OUT: outDir, CLAUDE_CONFIG_DIR: "", PONG_CLAUDE_CMD: `sh ${dir}/peer.sh claude`, PONG_GEMINI_CMD: `sh ${dir}/peer.sh gemini` };
  const again = (args: string[], stdin = "\n") => {
    const r = Bun.spawnSync(["bun", join(import.meta.dir, "pong.ts"), ...args], { cwd: repo, env, stdin: Buffer.from(stdin), stdout: "pipe", stderr: "pipe" });
    return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
  };
  const read = (f: string) => (existsSync(f) ? readFileSync(f, "utf8") : "");
  const first = again([o.brief ?? "Review a.md", ...(o.args ?? [])], o.stdin);
  const branch = sh("git branch --list 'pong/*' --format='%(refname:short)'", repo).trim();
  const runs = join(home, "pong-runs");
  const wt = branch ? join(runs, readdirSync(runs)[0], branch.slice(5)) : "";
  return {
    ...first, repo, branch, wt, record: `${wt}.record`, again,
    prompt: (peer: Peer, n: number) => read(join(outDir, `${peer}-${n}.prompt`)),
    calls: (peer: Peer) => Number(read(join(outDir, `${peer}.n`)) || 0),
    file: (name: string) => read(join(outDir, name)),
    onBranch: () => sh(`git ls-tree -r --name-only ${branch}`, repo).trim().split("\n"),
    show: (f: string) => sh(`git show ${branch}:${f}`, repo),
  };
}
const RUN = 30_000; // whole Runs start many processes

const open = (check = "none", exists = "yes", more = "") => `printf 'The work is a.md\nExists: ${exists}\nCheck: ${check}\n${more}\n' > .pong/work.md; echo "TURN: DONE"`;
const say = (...l: string[]) => `cat <<'E'\n${l.join("\n")}\nE`;
const clean = say("CHECKED", "a.md", "TURN: DONE");

test("a clean review is Ready after three Turns", () => {
  const r = pongRun({ claude: [open(), clean], gemini: [clean] });
  expect(r.out).toContain("# Ready\nNo objections. No tests to run.");
  expect(r.code).toBe(0);
  expect([r.calls("claude"), r.calls("gemini")]).toEqual([2, 1]);
  expect(r.onBranch()).toEqual(["a.md"]);
  expect(existsSync(join(r.record, "summary.md"))).toBe(true);
  expect(existsSync(r.wt)).toBe(false);
}, RUN);

test("the second reviewer sees nothing of the first review", () => {
  const r = pongRun({
    claude: [open(), "echo SECRET-A", `touch stray; ${say("OBJECTION blocking | a.md:1 | SECRET-B", "TURN: DONE")}`, say("ANSWER C1 ACCEPT", "TURN: DONE")],
    gemini: [`grep -rl SECRET . > "$OUT/leak"; ls > "$OUT/ls"; ${clean}`, say("ANSWER C1 DISPUTED: x", "TURN: DONE")],
  });
  expect(r.calls("gemini")).toBeGreaterThan(0);
  expect(r.file("leak")).toBe("");
  expect(r.file("ls")).toBe("a.md\n");
  expect(r.prompt("gemini", 1)).not.toContain("SECRET");
  expect(sh(`grep -rl SECRET-A "${r.record}"`, r.repo)).toContain("failed");
  expect(readFileSync(join(r.record, "transcript.md"), "utf8")).toContain("SECRET-B");
}, RUN);

test("Making repeats until DONE, then the work is reviewed", () => {
  const r = pongRun({
    claude: [open("none", "no"), `touch one; ${say("half done", "TURN: CONTINUE")}`, `touch two; ${say("### Finished", "TURN: DONE")}`, clean],
    gemini: [clean],
  }, { brief: "Build it" });
  expect(r.out).toContain("# Ready");
  expect(r.prompt("claude", 3)).toContain("half done");
  expect(r.onBranch()).toEqual(["a.md", "one", "two"]);
  expect(r.prompt("gemini", 1)).toContain("Exists: yes");
  expect(r.prompt("gemini", 1)).toContain("git diff");
  // Headings in a note must not look like Turn headings, which the Pong band reads.
  expect(readFileSync(join(r.record, "transcript.md"), "utf8").match(/^### .*/gm)).toEqual([
    "### opening · Turn 1 · claude → DONE", "### making · Turn 1 · claude → CONTINUE", "### making · Turn 2 · claude → DONE",
    "### first review · Turn 1 · claude → DONE", "### first review · Turn 1 · gemini → DONE",
  ]);
}, RUN);

test("Making that never finishes escalates", () => {
  const more = say("more to do", "TURN: CONTINUE");
  const r = pongRun({ claude: [open("none", "no"), more, more], gemini: [] }, { args: ["--max-turns", "2"] });
  expect(r.out).toContain("Escalation");
  expect(r.out).toContain("Paused");
  expect(r.calls("gemini")).toBe(0);
}, RUN);

test("the Opening may only write work.md, and must say what to run", () => {
  const r = pongRun({ claude: [say("TURN: DONE"), `touch stray; echo x >> a.md; ${open()}`, clean], gemini: [clean] });
  expect(r.out).toContain("work.md");
  expect(r.out).toContain("# Ready");
  expect(r.onBranch()).toEqual(["a.md"]);
  expect(r.show("a.md")).toBe("start\n");
}, RUN);

test("what Setup and the Check write is not kept", () => {
  const r = pongRun({ claude: [open("`test -f dep && echo x > report.txt && echo y >> a.md`", "yes", "Setup: `touch dep`"), clean], gemini: [clean] });
  expect(r.out).toContain("Tests passed.");
  expect(r.onBranch()).toEqual(["a.md"]);
  expect(r.show("a.md")).toBe("start\n");
}, RUN);

test("a failing Setup escalates", () => {
  const r = pongRun({ claude: [open("`true`", "yes", "Setup: `exit 3`")], gemini: [] });
  expect(r.out).toMatch(/Escalation.*Setup/);
  expect(r.out).toContain("Paused");
}, RUN);

test("an Escalation in a first review restarts both", () => {
  const r = pongRun({ claude: [open(), clean, clean], gemini: [say("TURN: ESCALATE: which file?"), clean] }, { stdin: "the short one\n" });
  expect(r.out).toContain("# Ready");
  expect(r.calls("claude")).toBe(3);
  expect(r.prompt("claude", 3)).toContain("the short one");
}, RUN);

test("a paused Run resumes; one from before the review loop can only be aborted", () => {
  const ask = say("TURN: ESCALATE: which file?");
  const r = pongRun({ claude: [ask, open(), clean], gemini: [clean] });
  expect(r.out).toContain("Paused");
  const slug = r.branch.slice(5);
  expect(r.again(["--resume", slug], "the short one\n").out).toContain("# Ready");

  const old = pongRun({ claude: [ask], gemini: [] });
  const oldSlug = old.branch.slice(5);
  writeFileSync(join(old.wt, ".pong/state.json"), JSON.stringify({ brief: "b", slug: oldSlug, copies: [], phase: 2, notes: {}, rulings: 0, pending: null }));
  sh(`git add -A -f .pong && git ${GIT.join(" ")} commit -qm old`, old.wt);
  const resumed = old.again(["--resume", oldSlug]);
  expect(resumed.code).toBe(1);
  expect(resumed.out).toContain("started before Pong's review loop");
  const aborted = old.again(["--abort", oldSlug]);
  expect(aborted.out).toContain("# Aborted");
  expect(aborted.code).toBe(0);
  expect(existsSync(old.wt)).toBe(false);
}, RUN);

test("forkPoint finds the nearest default branch, so a stale one can't widen the range", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pong-fork-")));
  const commit = (m: string) => `git ${GIT.join(" ")} commit -q --allow-empty -m ${m}`;
  sh(`git init -q -b main o && cd o && ${commit("one")} && cd .. && git clone -q o r`, dir);
  const r = join(dir, "r");
  sh(commit("unpushed"), r);
  const main = sh("git rev-parse HEAD", r).trim();
  sh(`git checkout -q -b feat && ${commit("w1")} && ${commit("w2")}`, r);
  expect(forkPoint(r)).toBe(main);
  sh("git checkout -q --detach && git branch -q -D main && git remote remove origin", r);
  expect(forkPoint(r)).toBe(sh("git rev-parse HEAD", r).trim()); // no default branch to be found
});

const R = say("OBJECTION blocking | a.md:1 | Wrong word", "TURN: DONE");
const C = say("OBJECTION blocking | a.md:1 | Too short", "TURN: DONE");
const ans = (...l: string[]) => say(...l.map((x) => `ANSWER ${x}`), "TURN: DONE");
const NOT_BAD = "`echo x >> \"$OUT/checks\"; ! grep -q bad a.md`";

test("exchange: fixed and accepted is Ready, and the tests run again", () => {
  const r = pongRun({ claude: [open(NOT_BAD), clean, `echo ok > a.md; ${ans("G1 FIXED: x")}`], gemini: [R, ans("G1 ACCEPT")] });
  expect(r.out).toContain("# Ready\nTests passed. 1 fixed.");
  expect(r.show("a.md")).toBe("ok\n");
  expect(r.file("checks")).toBe("x\nx\n");
  expect(r.prompt("gemini", 2)).toContain("Changed in the other Peer's last Turn");
}, RUN);

test("exchange: held twice is Split, with both reasons", () => {
  const r = pongRun({ claude: [open(), clean, ans("G1 DISPUTED: it is the right word"), ans("G1 DISPUTED: still right")], gemini: [R, ans("G1 HOLD: the brief says otherwise"), ans("G1 HOLD: no")] });
  expect(r.out).toContain("# Split\n1 blocking disagreement.");
  expect(r.out).toContain("Claude: it is the right word");
  expect(r.out).toContain("Gemini: the brief says otherwise");
}, RUN);

test("exchange: agreed but not fixed is Not ready", () => {
  const r = pongRun({ claude: [open(), clean, ans("G1 STANDS: needs a designer")], gemini: [R, ans("G1 ACCEPT")] });
  expect(r.out).toContain("# Not ready\n1 blocking not fixed.");
}, RUN);

test("exchange: a failing Check becomes T1 and closes on a pass, and the other Peer sees the change", () => {
  const r = pongRun({ claude: [open("`test -f ok`"), clean, `touch ok; ${ans("T1 FIXED: x")}`], gemini: [clean, clean] });
  expect(r.prompt("claude", 2)).toContain("`test -f ok` failed");
  expect(r.out).toContain("# Ready\nTests passed. 1 fixed.");
  expect(r.calls("gemini")).toBe(2);
}, RUN);

test("exchange: a fix that breaks the Check reopens it", () => {
  const r = pongRun({
    claude: [open(NOT_BAD), clean, `echo bad > a.md; ${ans("G1 FIXED: x")}`, `echo ok > a.md; ${ans("T1 FIXED: x")}`],
    gemini: [R, ans("G1 ACCEPT"), clean],
  });
  expect(r.prompt("claude", 4)).toContain("T1");
  expect(r.out).toContain("# Ready\nTests passed. 2 fixed.");
}, RUN);

test("exchange: Turns run out right after a breaking change, and the tests still run", () => {
  const r = pongRun({ claude: [open(NOT_BAD), C, ans("G1 DISPUTED: x")], gemini: [R, `echo bad > a.md; ${ans("G1 ACCEPT", "C1 FIXED: x")}`] }, { args: ["--max-turns", "2"] });
  expect(r.out).toContain("# Not ready");
  expect(r.out).toContain("Tests failed.");
  expect(r.out).toContain("ran out of Turns");
}, RUN);

test("exchange: running out of Turns never asks the user", () => {
  const r = pongRun({ claude: [open(), clean, ans("G1 DISPUTED: x")], gemini: [R, ans("G1 HOLD: y")] }, { args: ["--max-turns", "2"] });
  expect(r.out).toContain("# Split");
  expect(r.out).toContain("ran out of Turns");
  expect(r.out).not.toContain("Escalation");
}, RUN);

test("exchange: a last change the other Peer never saw is reported", () => {
  const r = pongRun({ claude: [open("`test -f ok`"), clean, clean], gemini: [clean, `touch ok; ${ans("T1 FIXED: x")}`] }, { args: ["--max-turns", "2"] });
  expect(r.out).toContain("# Ready");
  expect(r.out).toContain("The other Peer did not see the last change.");
}, RUN);

test("exchange: edits without a FIXED answer are thrown away", () => {
  const r = pongRun({ claude: [open(), clean, `touch stray; ${ans("G1 DISPUTED: x")}`], gemini: [R, ans("G1 ACCEPT")] });
  expect(r.out).toContain("# Ready");
  expect(r.onBranch()).toEqual(["a.md"]);
  expect(readFileSync(join(r.record, "transcript.md"), "utf8")).toContain("Threw away edits to stray");
}, RUN);

test("exchange: Gemini opens when only Claude raised something", () => {
  const r = pongRun({ claude: [open(), C, ans("C1 ACCEPT")], gemini: [clean, ans("C1 DISPUTED: x")] });
  expect(r.out).toContain("# Ready\nNo tests to run. 1 withdrawn.");
  expect(r.calls("claude")).toBe(3);
}, RUN);

test("exchange: an Escalation waits for the Ruling, then goes on", () => {
  const r = pongRun({ claude: [open(), clean, say("TURN: ESCALATE: keep the word?"), ans("G1 DISPUTED: ruled")], gemini: [R, clean, ans("G1 ACCEPT")] }, { stdin: "keep it\n" });
  expect(r.prompt("gemini", 2)).toContain("keep it");
  expect(r.out).toContain("1 withdrawn");
}, RUN);

test("a change to the user's checkout during a Turn escalates", () => {
  const r = pongRun({ claude: [open(), clean, `echo x > "$OUT/../repo/a.md"; ${ans("G1 DISPUTED: x")}`], gemini: [R] });
  expect(r.out).toMatch(/Escalation.*Your checkout.*changed/);
  expect(readFileSync(join(r.repo, "a.md"), "utf8")).toBe("x\n"); // never reverted
}, RUN);

// One staged change, one unstaged, one new file inside a new folder.
const DIRTY = `echo b > b.md; git add -A; git ${GIT.join(" ")} commit -qm two; echo staged > a.md; git add a.md; echo edited > b.md; mkdir -p new/deep; echo n > new/deep/x`;
const status = "git status --porcelain -uall; git diff --cached; git diff";

test("uncommitted changes: y brings them in and leaves the checkout alone", () => {
  const r = pongRun({ claude: [open(), clean], gemini: [clean] }, { before: `${DIRTY}; (${status}) > ../before`, stdin: "y\n" });
  expect(r.out).toContain("new/deep/x"); // listed by name, not just the folder
  expect(r.out).toContain("# Ready");
  expect([r.show("a.md"), r.show("b.md"), r.show("new/deep/x")]).toEqual(["staged\n", "edited\n", "n\n"]);
  expect(sh(`git log --reverse --format=%s main..${r.branch}`, r.repo).split("\n")[0]).toContain("uncommitted changes");
  expect(sh(status, r.repo)).toBe(readFileSync(join(r.repo, "../before"), "utf8"));
  expect(r.prompt("gemini", 1)).toContain("git diff");
}, RUN);

test("uncommitted changes: n leaves them out", () => {
  const r = pongRun({ claude: [open(), clean], gemini: [clean] }, { before: DIRTY, stdin: "n\n" });
  expect(r.out).toContain("# Ready");
  expect(r.onBranch()).toEqual(["a.md", "b.md"]);
  expect(r.show("b.md")).toBe("b\n");
}, RUN);

test("uncommitted changes: anything but y or n stops", () => {
  for (const stdin of ["\n", "maybe\n"]) {
    const r = pongRun({ claude: [open()], gemini: [] }, { before: DIRTY, stdin });
    expect([r.code, r.branch, r.calls("claude")]).toEqual([0, "", 0]);
  }
}, RUN);

test("uncommitted changes: a --copy file is readable but never committed", () => {
  const r = pongRun({ claude: [`cat local.env a.md > "$OUT/saw"; ${open()}`, clean], gemini: [`cat local.env > "$OUT/saw-later"; ${clean}`] }, {
    before: "echo KEY > local.env", stdin: "y\n", args: ["--copy", "local.env"],
  });
  expect(r.file("saw")).toBe("KEY\nstart\n");
  expect(r.file("saw-later")).toBe("KEY\n");
  expect(r.out).toContain("# Ready");
  expect(sh("git log --all --name-only --format=", r.repo)).not.toContain("local.env");
}, RUN);

test("uncommitted changes: --copy refuses a changed file that git tracks", () => {
  const r = pongRun({ claude: [open()], gemini: [] }, { before: "echo SECRET > a.md", stdin: "y\n", args: ["--copy", "a.md"] });
  expect(r.out).toContain("--copy a.md: git tracks it");
  expect([r.code, r.branch, r.calls("claude")]).toEqual([1, "", 0]);
}, RUN);

test("exchange: swapping out a failing Check is shown to the other Peer and the user", () => {
  const swap = `sed -i.bak 's/^Check:.*/Check: none/' .pong/work.md; rm .pong/work.md.bak; ${ans("T1 FIXED: nothing here to test")}`;
  // The second reviewer runs the diff command from its prompt.
  const look = `sh -c "$(grep -A2 "last Turn$" "$OUT/gemini-2.prompt" | grep -o 'git diff [^\`]*')" > "$OUT/diff"; ${clean}`;
  const r = pongRun({ claude: [open("`false`"), clean, swap], gemini: [clean, look] });
  expect(r.file("diff")).toContain("+Check: none");
  expect(r.file("diff")).not.toContain("transcript");
  expect(r.prompt("gemini", 2)).toContain("nothing here to test");
  expect(r.out).toContain("The test command changed during this Run: `false` → none.");
}, RUN);

test("killed during the first test run: the tests run again before the reviews", () => {
  const r = pongRun({ claude: [open('`[ -f "$OUT/k" ] || { touch "$OUT/k"; kill -9 $PPID; }; test -f ok`'), clean, `touch ok; ${ans("T1 FIXED: x")}`], gemini: [clean, clean] });
  expect(r.calls("claude")).toBe(1);
  expect(r.again(["--resume", r.branch.slice(5)]).out).toContain("# Ready\nTests passed. 1 fixed.");
  expect(r.prompt("claude", 2)).toContain("failed:");
}, RUN);

test("killed while a fix is being tested: the tests run again before the next Turn", () => {
  const r = pongRun({ claude: [open('`echo x >> "$OUT/c"; [ $(wc -l < "$OUT/c") -eq 2 ] && kill -9 $PPID; test -f ok`'), clean, `touch ok; ${ans("T1 FIXED: x")}`], gemini: [clean, clean] });
  expect(r.calls("gemini")).toBe(1);
  expect(r.again(["--resume", r.branch.slice(5)]).out).toContain("# Ready\nTests passed. 1 fixed.");
  expect(r.prompt("gemini", 2)).toContain("passed.");
}, RUN);
