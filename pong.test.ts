import { expect, test } from "bun:test";
import { claudeConfigDir, isConsensus, isDeliverable, parseVerdict, planCommands, slugify } from "./pong";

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

test("claude Peer signs in from CLAUDE_CONFIG_DIR, else the personal login", () => {
  expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: "/x/.claude-work" }, "/h")).toBe("/x/.claude-work");
  expect(claudeConfigDir({}, "/h")).toBe("/h/.claude-personal");
  expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: "" }, "/h")).toBe("/h/.claude-personal");
});
