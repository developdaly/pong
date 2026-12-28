import { expect, test } from "bun:test";
import { parseReply, parseWork } from "./objections";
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
