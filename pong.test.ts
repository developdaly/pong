import { expect, test } from "bun:test";
import { applyReply, openT1, parseReply, parseWork, report, runOut, verdict, waitingOn, type Objection, type Peer, type Reply, type Severity } from "./objections";
import { buildPrompt, type PromptInput } from "./prompts";
import { absPath, claudeConfigDir, isConsensus, isDeliverable, parseVerdict, peerCommand, planCommands, resumePeers, slugify } from "./pong";

test("parseVerdict reads the last line, note above it", () => {
  expect(parseVerdict("Fixed the header.\n\nVERDICT: APPROVE\n\n")).toEqual({ verdict: "APPROVE", reason: "", note: "Fixed the header." });
  expect(parseVerdict("**VERDICT: CONTINUE**")?.verdict).toBe("CONTINUE");
  expect(parseVerdict("x\nVERDICT: ESCALATE: Brief is ambiguous")).toMatchObject({ verdict: "ESCALATE", reason: "Brief is ambiguous" });
});

test("parseVerdict rejects missing, trailing-text and reasonless ESCALATE", () => {
  expect(parseVerdict("")).toBeNull();
  expect(parseVerdict("VERDICT: APPROVE\nthanks!")).toBeNull();
  expect(parseVerdict("VERDICT: MAYBE")).toBeNull();
  expect(parseVerdict("VERDICT: ESCALATE")).toBeNull();
});

test("Consensus needs two APPROVEs in a row, the second without edits", () => {
  expect(isConsensus({ verdict: "APPROVE" }, "APPROVE", false)).toBe(true);
  expect(isConsensus({ verdict: "APPROVE" }, "APPROVE", true)).toBe(false); // edited: the other Peer must see it
  expect(isConsensus({ verdict: "CONTINUE" }, "APPROVE", false)).toBe(false); // other Peer still wanted work
  expect(isConsensus(null, "APPROVE", false)).toBe(false); // first Turn of a Phase
  expect(isConsensus({ verdict: "APPROVE" }, "CONTINUE", false)).toBe(false);
});

test("planCommands finds Check and optional Setup", () => {
  const plan = "## Steps\n1. do it\n\nSetup: `bun install`\n- **Check:** `bun test && bun run lint`\n";
  expect(planCommands(plan)).toEqual({ setup: "bun install", check: "bun test && bun run lint" });
  expect(planCommands("Check: `npm test`")).toEqual({ setup: undefined, check: "npm test" });
  expect(planCommands("we will check: things")).toEqual({ setup: undefined, check: undefined });
});

test("slugify and deliverable filter", () => {
  expect(slugify("I need a landing page to sell a t-shirt!", new Date("2026-11-24T12:34:00Z"))).toBe("i-need-a-landing-page-202611241234");
  expect(slugify("???", new Date("2026-11-24T12:34:00Z"))).toBe("run-202611241234");
  expect(isDeliverable(".pong/spec.md")).toBe(true);
  expect(isDeliverable(".pong/turns/001-spec-claude.md")).toBe(false);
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
  const cl = peerCommand("claude", "spec", o, "hi", env);
  expect(cl.cmd).toEqual(["claude", "-p", "--dangerously-skip-permissions", "--model", "claude-opus-5-5"]);
  expect(cl.env.CLAUDE_CONFIG_DIR).toBe("/h/.claude-personal");
  expect(cl.viaArg).toBe(false);
  const ge = peerCommand("gemini", "spec", o, "hi", env);
  expect(ge.cmd).toEqual(["agy", "--dangerously-skip-permissions", "--model", "gemini-4-neon-high", "--print=hi"]);
  expect(ge.env.CLAUDE_CONFIG_DIR).toBe("/parent");
  expect(ge.viaArg).toBe(true);
  expect(peerCommand("gemini", "spec", { ...o, geminiModel: "" }, "hi", env).cmd).toEqual(["agy", "--dangerously-skip-permissions", "--print=hi"]);
  expect(peerCommand("claude", "spec", { ...o, claudeConfigDir: undefined }, "hi", { PATH: "/bin" }).env.CLAUDE_CONFIG_DIR).toBeUndefined();
  const seam = peerCommand("claude", "spec", o, "hi", { PONG_CLAUDE_CMD: "echo x" });
  expect(seam).toMatchObject({ cmd: ["sh", "-c", "echo x"], viaArg: false });
  expect(seam.env.CLAUDE_CONFIG_DIR).toBe("/h/.claude-personal");
});

test("peerCommand: claude uses the Implement model in Implement only, and passes effort when set", () => {
  const o = { claudeModel: "sonnet-x", claudeImplementModel: "opus-x", claudeEffort: "medium" };
  expect(peerCommand("claude", "plan", o, "hi", {}).cmd).toEqual(["claude", "-p", "--dangerously-skip-permissions", "--model", "sonnet-x", "--effort", "medium"]);
  expect(peerCommand("claude", "implement", o, "hi", {}).cmd).toEqual(["claude", "-p", "--dangerously-skip-permissions", "--model", "opus-x", "--effort", "medium"]);
  // A Run from before these fields: one model throughout, effort from the login's settings
  expect(peerCommand("claude", "implement", { claudeModel: "old" }, "hi", {}).cmd).toEqual(["claude", "-p", "--dangerously-skip-permissions", "--model", "old"]);
  expect(peerCommand("claude", "test", { ...o, claudeEffort: "" }, "hi", {}).cmd).not.toContain("--effort");
  expect(peerCommand("gemini", "implement", { ...o, geminiModel: "" }, "hi", {}).cmd).toEqual(["agy", "--dangerously-skip-permissions", "--print=hi"]);
});

test("the spawned claude process really sees the login folder", () => {
  const { cmd, env } = peerCommand("claude", "spec", { claudeModel: "m", claudeConfigDir: "/h/.claude-x" }, "", { ...process.env, PONG_CLAUDE_CMD: 'printf %s "$CLAUDE_CONFIG_DIR"' });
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

test("parseWork needs Exists and a Check line, or Check: none", () => {
  expect(parseWork("The plan.\n\nExists: yes\n- **Check:** `bun test`\nSetup: `bun install`")).toEqual({ exists: true, check: "bun test", setup: "bun install" });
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
