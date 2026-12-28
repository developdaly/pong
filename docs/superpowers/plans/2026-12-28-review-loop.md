# Review Loop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Pong's four Phases with one review loop: two Peers review the work separately, argue out every objection, and Pong works out the verdict.

**Architecture:** The rules (reading replies, settling objections, the verdict, the report) are pure functions in `objections.ts`. Prompt text is a pure function in `prompts.ts`. `pong.ts` keeps the git, process and command-line code, and its Phase loop becomes a loop over stages saved in `.pong/state.json`.

**Tech Stack:** Bun 1.3, TypeScript, git. No dependencies, and none may be added.

**Spec:** `docs/superpowers/specs/2026-12-28-review-loop-design.md`. Read it first; this plan doesn't repeat it.

## Global Constraints

- Build in a git worktree, never in the main checkout: the installed `pong` command is a symlink to that checkout, so unfinished code there is live.
- Commit the design and this plan first, so they are in the worktree. Branch from `band-brief-field-and-flags`, not `main`: the Gate button that Task 8 removes exists only there.
- All Pong tests live in `pong.test.ts`, the one file `bunfig.toml` runs. Run them with `bun test`.
- Tests never start the real `claude` or `agy`. Whole Runs use `PONG_CLAUDE_CMD` and `PONG_GEMINI_CMD`, with `HOME` set to a temporary folder.
- `assertWorktree()` stays in front of every `reset`, `clean` and `worktree remove`.
- Never name a private project in code, tests, docs or commit messages.
- `T1` is the only objection Pong raises. Peers' objections are numbered `C1…` (Claude) and `G1…` (Gemini).
- User-facing words: Objection, Opening, Making, First review, Exchange, Verdict. Not Phase, Spec, Plan, Consensus, Baseline or Gate.

## Calls this plan makes

The design leaves these open. Change any of them before building.

1. `.pong/work.md` must say `Check: none` when there is nothing to run. A missing Check line fails the Turn, so tests are never skipped by accident.
2. A line that starts with `OBJECTION` or `ANSWER` but can't be read fails the Turn. An objection is never dropped silently.
3. Setup runs before every Check, so a dependency added by a fix gets installed. Files that Setup or the Check write are put back, unless git ignores them.
4. In the exchange, edits that come without a `FIXED` answer are thrown away.
5. An Escalation in either first review restarts both, because the Ruling may change what they are judged against.
6. The exchange opens with Claude, unless only Claude has raised anything; then Gemini goes first.
7. A failing Setup opens `T1` as well as escalating, so a Peer can fix it after the Ruling.
8. If Turns run out while `T1` is open, it is recorded as not fixed. The design records open objections as disagreements, but nobody disagrees about a failing Check, and the verdict is Not ready either way.

## Review Focus

1. A Peer nearly follows the format (`- OBJECTION …`, `OBJECTION high | …`, `ANSWER G1: FIXED`): list marks are accepted, anything else fails the Turn. (Task 1)
2. Turns run out right after a change that breaks the Check: the Check still runs before the verdict, which is Not ready. (Task 5)
3. The first reviewer's attempt fails and is retried: the failed attempt's text is not left where the second reviewer can read it. (Task 4)
4. Setup or the Check rewrites a tracked file or leaves a report behind: neither ends up on the branch or counts as a Peer's edit. (Task 4)
5. A `--copy` file is also an uncommitted file when the user answers `y`: it is copied, but never committed. (Task 6)

## Files

| File | Change |
|---|---|
| `objections.ts` | New. Reply and `work.md` parsing, objection rules, verdict, report |
| `prompts.ts` | New. `buildPrompt` |
| `pong.ts` | Stage loop, tests, first reviews, exchange, uncommitted changes, flags, help |
| `pong.test.ts` | Unit tests plus whole Runs with stand-in Peers |
| `README.md`, `GLOSSARY.md`, `docs/adr/0002-*.md`, `docs/adr/0003-*.md` | Task 7 |
| `pong-band/` | Task 8 |

---

### Task 1: Read a Peer's reply and `work.md`

**Files:** Create `objections.ts`. Test: `pong.test.ts`.

**Interfaces — Produces:**

```ts
export type Peer = "claude" | "gemini";
export type Stage = "opening" | "making" | "tests" | "review" | "exchange";
export type Severity = "blocking" | "minor";
export type AnswerKind = "FIXED" | "DISPUTED" | "STANDS" | "ACCEPT" | "HOLD";
export interface Answer { id: string; kind: AnswerKind; text: string }
export interface Reply {
  end: "DONE" | "CONTINUE" | "ESCALATE";
  reason: string;                                                  // ESCALATE only
  body: string;                                                    // everything above the last line
  note: string;                                                    // body without OBJECTION and ANSWER lines
  objections: { severity: Severity; where: string; text: string }[];
  answers: Answer[];
}
export function parseReply(out: string, stage: Stage): Reply | string; // a string says why the reply is invalid
export function parseWork(md: string): { exists: boolean; check?: string; setup?: string } | null;
```

- [ ] **Step 1: Write the failing tests**

```ts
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
```

- [ ] **Step 2:** Run `bun test`. Expected: FAIL, cannot find `./objections`.
- [ ] **Step 3: Implement both functions.** Strip list marks from the start of a line, and bold or code marks only when they wrap the whole line. `text` is required for every answer except `ACCEPT`. Upper-case ids. Build `parseWork` on the regex in `planCommands`; leave `planCommands` in place until Task 4.
- [ ] **Step 4:** Run `bun test`. Expected: PASS, the 11 existing tests included.
- [ ] **Step 5:** Commit: `Read objections and answers from a Peer's reply`

---

### Task 2: Objection rules, verdict and report

**Files:** Modify `objections.ts`. Test: `pong.test.ts`.

**Interfaces — Consumes:** Task 1's types. **Produces:**

```ts
export interface Objection {
  id: string; by: Peer | "pong"; severity: Severity; where: string; text: string;
  thread: { by: Peer; kind: AnswerKind; text: string }[];
  result?: "fixed" | "withdrawn" | "unfixed" | "disagreement"; // absent: open
  outOfTurns?: boolean;
}
export interface Tests { state: "none" | "passed" | "failed"; cmd: string; output: string; at?: string } // at: commit the Check last passed on
// Changes objs in place. ignored: answers that don't apply, as written.
export function applyReply(objs: Objection[], peer: Peer, r: Reply): { raised: string[]; applied: Answer[]; ignored: string[] };
export function waitingOn(o: Objection): Peer | "either" | null; // "either" for an open T1, null once settled
export function openT1(objs: Objection[], cmd: string, what: "Check" | "Setup"): void; // adds T1, or reopens it
export function runOut(objs: Objection[]): void;
export function verdict(objs: Objection[]): "Ready" | "Split" | "Not ready";
export function renderObjection(o: Objection): string;
export function report(i: { title: string; brief: string; objections: Objection[]; tests: Tests; checked: Partial<Record<Peer, string>>; rulings: number; branch: string; record: string; unseen?: boolean }): string;
```

Rules the tests pin:

| Situation | Effect |
|---|---|
| The other Peer answers an objection that has no answer yet, or was last held | Added to `thread` |
| The raiser accepts | `fixed`, `withdrawn` or `unfixed`, by the last answer (`FIXED`, `DISPUTED`, `STANDS`) |
| The raiser holds a second time | `unfixed` if the last answer was `STANDS`, else `disagreement` |
| `T1` | Takes only `FIXED`, from either Peer. No answer or number of holds settles it; Pong does |
| Unknown id, settled objection, wrong Peer, or nothing to accept | Ignored and returned in `ignored` |
| `runOut` | Every open objection gets `outOfTurns` and `disagreement`; `T1` gets `unfixed` |

- [ ] **Step 1: Write the failing tests.** Put this helper beside them: `play(...turns: [Peer, string][]): Objection[]` starts from an empty list and, for each turn, runs `parseReply(text + "\nTURN: DONE", "exchange")` then `applyReply`.

```ts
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
```

Also test `report`. For one blocking disagreement, three fixed and one withdrawn, with tests passed, the first two lines are exactly `# Split` and `1 blocking disagreement. Tests passed. 3 fixed, 1 withdrawn.` With no objections and state `none`, the second line is `No objections. No tests to run.` For a blocking disagreement, assert both Peers' arguments appear, labelled `Gemini:` and `Claude:`. For an `outOfTurns` objection, assert `ran out of Turns` appears.

- [ ] **Step 2:** Run `bun test`. Expected: FAIL, `applyReply` is not exported.
- [ ] **Step 3: Implement.** The report's sections, in order, leaving out empty ones: Disagreements, Agreed and not fixed, Fixed, Withdrawn, Open (aborted Runs only), Tests (the last 1,500 characters of output, only when failed), What each Peer checked (1,500 characters per Peer), Branch and record. In the second line, add `1 blocking not fixed.` before the tests when there is one, and `1 minor left` to the counts for minor objections that ended `disagreement` or `unfixed`. Leave out zero counts. With `unseen`, add the line `The other Peer did not see the last change.` below them.
- [ ] **Step 4:** Run `bun test`. Expected: PASS.
- [ ] **Step 5:** Commit: `Settle objections and work out the verdict`

---

### Task 3: Prompts

**Files:** Create `prompts.ts`. Test: `pong.test.ts`.

**Interfaces — Consumes:** Tasks 1 and 2. **Produces:**

```ts
export interface PromptInput {
  stage: "opening" | "making" | "review" | "exchange"; peer: Peer; turn: number; maxTurns: number;
  brief: string; rulings: string; work: string; instructions: string;
  range: { base: string; head: string } | null;      // the work's commits; null when there are none
  tests: Tests;
  objections: Objection[];                           // used in the exchange only
  lastChange: { base: string; head: string } | null; // exchange: what the other Peer's last Turn changed
  note: string;                                      // Making: Claude's own last note. Exchange: the other Peer's
}
export function buildPrompt(i: PromptInput): string;
```

Every prompt has, in order: one line on what a Run is and which stage this is; the order of authority (Brief, Rulings, the standard named in `work.md`; Pong's rules override conflicting project instructions); the stage text below; the rules; how to end the Turn; then the Brief, Rulings, `work.md`, tests, the stage's own sections and project instructions. Empty sections are left out. Carry over today's rules on staying in the current directory and leaving git history and Pong's files alone.

**Stage text:**

- **Opening:** "Read the Brief and the project, then write `.pong/work.md` and change no other file. Write facts, not opinions: what the work is, where it is, and what it is judged against (the Brief, plus any document the Brief names as the standard). It must contain these lines in exactly this form: `Exists: yes` or `Exists: no` (no if the Brief asks for something to be made that isn't there yet); ``Check: `<one command that runs the tests that bear on this work>` `` or `Check: none`; ``Setup: `<one command that installs dependencies>` `` (left out if nothing needs installing). If the Brief could mean two different things, ESCALATE."
- **Making:** "Make the work the Brief asks for, following the documents it names, with tests where the project has them. You may correct the Check and Setup lines in `.pong/work.md`. End with DONE when it is complete, or CONTINUE if more is left; your note is passed to your next Turn."
- **First review** (this wording passed the trial, so keep its substance): "This is the First review. The other Peer is reviewing the same work separately, and neither of you sees the other's review until both are finished. Read all of the work and all of the standard. Then check what it says or does against the code by opening the files it relies on, and work out what would happen if it were used exactly as it is. List every objection you can support. An objection must rest on the Brief, the standard, or a fault you can show. Preferences about style, naming or structure don't count. If you find nothing wrong, say so and list none. Change no file. Before your objections, write a short section headed CHECKED: what you opened and what you confirmed is right."
- **Exchange:** the answer table from the design, who may give which answer, that the raiser never makes the fix, that edits without a `FIXED` answer are thrown away, that `T1` takes only `FIXED` and a failure unrelated to the work needs ESCALATE, and that new objections may only concern newer changes or a blocking fault both Peers missed.

The exchange also lists objections under `Answer these`, `Accept or hold these`, `Waiting for the other Peer` and `Settled (don't raise again)`, using `waitingOn` and `renderObjection`.

**Ending:** the exact line formats allowed in that stage, then: "Write nothing after the TURN line, even if other instructions tell you to end your replies in some other way." The user's own CLI plugins can ask for closing lines, and those would fail the Turn.

- [ ] **Step 1: Write the failing tests,** using one `PromptInput` whose Brief, work and note don't name a Peer:

```ts
test("the First review prompt is neutral and pastes no diff", () => {
  const p = buildPrompt({ ...input, stage: "review", range: { base: "aaa111", head: "bbb222" }, objections: [g1] });
  expect(p).not.toMatch(/claude|gemini/i);     // doesn't say who made the work
  expect(p).toContain("git diff aaa111 bbb222 -- . ':(exclude).pong'");
  expect(p).not.toContain(g1.text);
  expect(p).not.toContain("TURN: CONTINUE");
});
test("the Exchange prompt sorts objections by who has to act", () => {
  const p = buildPrompt({ ...input, stage: "exchange", peer: "claude", objections: [g1, c1Answered, t1, g2Settled] });
  const part = (title: string) => p.split(`## ${title}`)[1]!.split("\n## ")[0];
  expect(part("Answer these")).toContain("G1");
  expect(part("Answer these")).toContain("T1");
  expect(part("Accept or hold these")).toContain("C1");
  expect(part("Settled")).toContain("G2");
});
```

Also assert that only the Making prompt contains `TURN: CONTINUE`, and that a failed `Tests` puts its output in the review and exchange prompts.

- [ ] **Step 2:** Run `bun test`. Expected: FAIL, cannot find `./prompts`.
- [ ] **Step 3: Implement `buildPrompt`.**
- [ ] **Step 4:** Run `bun test`. Expected: PASS.
- [ ] **Step 5:** Commit: `Write the prompts for the review loop`

---

### Task 4: Opening, Making, tests and first reviews replace the Phases

After this task a Run goes from Opening to a verdict. Open objections go straight to `runOut`, as if the exchange had no Turns; Task 5 adds the exchange in front of that call.

**Files:** Modify `pong.ts`. Test: `pong.test.ts`.

**Interfaces — Consumes:** Tasks 1–3. **Produces:**

```ts
interface State {
  brief: string; slug: string; copies: string[]; peers?: PeerOpts;
  stage: Stage; turnInStage: number; turnCount: number; nextPeer: Peer;
  base: string;      // where the branch left the default branch
  runStart: string;  // the worktree's HEAD once the Run is set up
  objections: Objection[]; tests: Tests; checked: Partial<Record<Peer, string>>;
  notes: Partial<Record<Peer, string>>;
  lastTurn: { base: string; head: string; edited: boolean } | null;
  rulings: number; pending: string | null;
}
export function forkPoint(root: string): string;
export function peerCommand(peer: Peer, stage: Stage, o: PeerOpts, prompt: string, env = process.env); // returns what it does today; claudeImplementModel only when stage is "making"
// On Run:
turn(peer: Peer): Promise<{ reply: Reply; base: string; out: string; err: string } | null>;
runTests(): Promise<void>;
logTurn(peer: Peer, t: { reply: Reply; out: string; err: string }, edits: string[], did: string): void; // Turn log and transcript entry
```

**Behaviour the signatures don't settle:**

- `forkPoint`: take `git merge-base HEAD <ref>` for each of `origin/HEAD`, its branch name without `origin/`, `main` and `master` that exists. Return the one with the fewest commits from there to `HEAD`, or `HEAD` if none exist. A stale local `main` or a stale `origin/main` then can't widen the range.
- `turn`: valid only if `parseReply` gives a `Reply` and, except in a first review, `parseWork(".pong/work.md")` isn't null. Afterwards Opening keeps only `.pong/work.md`, a first review keeps nothing, and Making and the exchange keep everything. Undo with `rollback(base)`.
- Failed attempts at a first review are logged in `<worktree>.record/turns/`, never in the worktree. `finish()` already merges `.pong/` into that folder.
- First reviews are one step: run Claude's, keep its reply in memory, run Gemini's, and only then log, `applyReply`, set `checked` and commit. If either escalates or fails twice, drop both, escalate, and start the step again. If the checkout changed during either, record both reviews first, then escalate.
- `runTests`: Setup, then the Check, then `rollback("HEAD")`. A pass sets `tests.at` to `HEAD` and closes `T1`. A failure calls `openT1`. A failing Setup also escalates. With `Check: none`, set state `none` and do nothing else.
- `turnInStage` goes back to 0 at each new stage and after each Ruling. Making escalates when it reaches `--max-turns`.
- After Making ends with DONE, Pong changes `Exists: no` to `Exists: yes` in `work.md`.
- After the Opening, print `work.md` and `Wrong? Press Ctrl-C, then: pong --abort <slug>`.
- Transcript headings keep today's shape with these labels: `opening`, `making`, `first review`, `exchange`. After the `Edited:` line comes one summary line, such as `Raised G1, G2. Answered C1 FIXED.`, then the reply's `body`. Turn a `### ` at the start of a body line into `#### `, or the band reads it as a new Turn.
- `isDeliverable` also excludes `.pong/brief.md` and `.pong/rulings.md`.
- A saved state with no `stage` is from before this change. `--resume` throws `Run "<slug>" was started before Pong's review loop and can't be resumed. End it with: pong --abort <slug>`. `--abort` fills in the missing fields and finishes with the title `Aborted`.

- [ ] **Step 1: Add the whole-Run test helper** to `pong.test.ts`:

```ts
function pongRun(turns: Record<Peer, string[]>, o: { args?: string[]; stdin?: string; before?: string; brief?: string } = {}): {
  code: number; out: string;                 // exit code; stdout and stderr together
  repo: string; branch: string;              // the throwaway project and its pong/<slug> branch
  record: string;                            // the .record folder
  prompt(peer: Peer, n: number): string;     // what the nth call was given on stdin
  calls(peer: Peer): number;
  file(name: string): string;                // a file the snippets wrote to $OUT, "" if absent
  again(args: string[], stdin?: string): { code: number; out: string }; // run pong again in the same project
}
```

It creates a repo with one committed file, `a.md`, runs the shell snippet `before` there, and starts `pong.ts` with `Review a.md` unless `brief` is given. Each entry in `turns` is a shell snippet run in the worktree, with `$OUT` pointing at a folder outside it. The stand-in is one shell script, so no test needs a second Bun process:

```sh
n=$(( $(cat "$OUT/$1.n" 2>/dev/null || echo 0) + 1 )); echo $n > "$OUT/$1.n"
cat > "$OUT/$1-$n.prompt"; . "$OUT/$1-$n.turn"
```

Give whole-Run tests a 30-second timeout. Shared snippets:

```ts
const open = (check = "none", exists = "yes") => `printf 'The work is a.md\\nExists: ${exists}\\nCheck: ${check}\\n' > .pong/work.md; echo "TURN: DONE"`;
const say = (...l: string[]) => `cat <<'E'\n${l.join("\n")}\nE`;
const clean = say("CHECKED", "a.md", "TURN: DONE");
```

- [ ] **Step 2: Write the failing tests**

| Test | Turns | Assert |
|---|---|---|
| a clean review is Ready after three Turns | Claude: `open()`, `clean`. Gemini: `clean` | Exit 0; output has `# Ready` and `No objections. No tests to run.`; Claude called twice, Gemini once; the branch has no `.pong/`; `summary.md` is in the record |
| the second reviewer sees nothing of the first | Claude: `open()`; then `echo SECRET-A` with no TURN line; then `touch stray` and an objection saying `SECRET-B`; then `ANSWER C1 ACCEPT`. Gemini: `grep -rl SECRET . > "$OUT/leak"; ls > "$OUT/ls"`, then `clean`; then `ANSWER C1 DISPUTED: x`. (Task 5 uses the last Turn of each) | `leak` is empty; `ls` has no `stray`; Gemini's prompt has no `SECRET`; the record holds the failed attempt |
| Making repeats until DONE | Claude: ``open("none", "no")``; `touch one` with note `half done` and CONTINUE; `touch two` and DONE; `clean`. Gemini: `clean` | Claude's third prompt has `half done`; both files are on the branch; Gemini's prompt has `Exists: yes` |
| Making that never finishes escalates | ``open("none", "no")``, then CONTINUE twice, with `--max-turns 2` and blank stdin | Output has `Escalation`; Gemini never called |
| what Setup and the Check write is not kept | ``open("`echo x > report.txt; echo y >> a.md`")``, then two clean reviews | The branch has no `report.txt` and `a.md` is unchanged |
| a failing Setup escalates | `work.md` with ``Setup: `exit 3` `` and a Check; blank stdin | Output has `Escalation` and `Setup`; the Run is paused |
| an Escalation in a first review restarts both | Claude: `open()`, `clean`, `clean`. Gemini: `TURN: ESCALATE: which file?`, then `clean`. Stdin: `the short one` | `# Ready`; Claude called three times; its third prompt has the Ruling |
| a Run from before the review loop can only be aborted | Pause a Run in its Opening, replace `state.json` with one holding `phase: 2` and no `stage`, and commit it | `--resume` exits 1 with `started before Pong's review loop`; `--abort` exits 0 with `# Aborted` |

Unit-test `forkPoint` on a clone whose local `main` is one commit ahead of `origin/main`, with a two-commit feature branch: it returns local `main`'s commit. Update the `peerCommand`, `slugify` and `isDeliverable` tests to stages, and delete those for `parseVerdict`, `isConsensus` and `planCommands`.

- [ ] **Step 3:** Run `bun test`. Expected: the new tests FAIL.
- [ ] **Step 4: Implement.** Delete `PHASES`, `Phase`, `Verdict`, `parseVerdict`, `isConsensus`, `planCommands`, `advance`, `nextPhase`, the Baseline and `--gate`. `loop()` first settles any pending Escalation, then repeats one step for the current stage, saving state after each. Update `USAGE`: no `--gate`; `--claude-implement-model` is "used in Making"; `--max-turns` covers Making and the exchange separately. Correct the header comment, and the one about diffs being cut at 30k.
- [ ] **Step 5:** Run `bun test`. Expected: PASS. Run `grep -nE 'PHASES|Consensus|Baseline|gate' pong.ts`. Expected: no output.
- [ ] **Step 6:** Commit: `Replace the four Phases with an Opening, Making and separate first reviews`

---

### Task 5: The exchange

**Files:** Modify `pong.ts`. Test: `pong.test.ts`.

**Interfaces — Consumes:** everything above. **Produces:** `exchange(): Promise<void>` on `Run`, one step per call:

```
open    = objections with no result
changed = there is a Check, and (tests.at is unset, or files other than Pong's own differ between tests.at and HEAD)
if nothing is open and the last Turn edited nothing:
    if changed: runTests, return        # a failure opens T1 and the exchange goes on
    finish with verdict(objections)
if turnInStage >= maxTurns:
    if changed and T1 isn't open: runTests
    runOut, then finish with verdict(objections); unseen is true if the last Turn edited files
take nextPeer's Turn; applyReply
if it edited files but no applied answer is FIXED: rollback(base) and say so in the transcript
logTurn, commit, switch nextPeer
if T1 was answered FIXED: runTests      # straight away; a pass closes T1
if the checkout changed, or the reply is ESCALATE: escalate
```

"The last Turn edited nothing" is true when the exchange starts, because first reviews keep no edits. `nextPeer` starts as Claude, or as Gemini when every open objection is Claude's.

- [ ] **Step 1: Write the failing whole-Run tests.** Each starts with Claude's `open(…)`. `R` is Gemini's review raising `OBJECTION blocking | a.md:1 | Wrong word`.

| Test | Then | Assert |
|---|---|---|
| fixed and accepted is Ready | Claude: `clean`, `echo ok > a.md` + `ANSWER G1 FIXED: x`. Gemini: `R`, `ANSWER G1 ACCEPT` | `# Ready`, `1 fixed`; `a.md` is `ok` on the branch; a Check that appends to `$OUT/checks` ran twice |
| held twice is Split | Claude disputes twice; Gemini holds twice | `# Split`; both Peers' reasons are in the summary |
| agreed but not fixed is Not ready | `ANSWER G1 STANDS: x`, `ANSWER G1 ACCEPT` | `# Not ready` |
| a failing Check becomes T1 and closes on a pass | Check `test -f ok`; clean reviews; Claude: `touch ok` + `ANSWER T1 FIXED: x`; Gemini: `clean` | `# Ready`; Gemini was called again after the fix, so it saw the change |
| a fix that breaks the Check reopens the exchange | Check `! grep -q bad a.md`; Claude fixes G1 by writing `bad`; Gemini accepts; Claude: `echo ok > a.md` + `ANSWER T1 FIXED: x`; Gemini: `clean` | `# Ready`; Claude's fourth prompt has `T1` |
| Turns run out after a breaking change | Same Check, `--max-turns 2`; Claude's review raises `C1`, Gemini's raises `G1`; Claude: `ANSWER G1 DISPUTED: x`; Gemini: `echo bad > a.md` + `ANSWER G1 ACCEPT` + `ANSWER C1 FIXED: x` | `# Not ready`, `Tests failed`, `ran out of Turns` |
| running out of Turns never asks the user | `--max-turns 2`; Claude disputes; Gemini holds | `# Split`, `ran out of Turns`, no `Escalation` |
| a last change nobody checked is reported | Check `test -f ok`, `--max-turns 2`; clean reviews; Claude: `clean`; Gemini: `touch ok` + `ANSWER T1 FIXED: x` | `# Ready`, and `The other Peer did not see the last change.` |
| edits without a FIXED answer are thrown away | Claude: `touch stray` + `ANSWER G1 DISPUTED: x`; Gemini accepts | The branch has no `stray` |
| Gemini opens when only Claude raised something | Claude raises `C1`; Gemini: `clean`, `ANSWER C1 DISPUTED: x`; Claude: `ANSWER C1 ACCEPT` | `# Ready`, `1 withdrawn`, Claude called three times |

- [ ] **Step 2:** Run `bun test`. Expected: the new tests FAIL (open objections still go straight to `runOut`).
- [ ] **Step 3: Implement `exchange()`** as above.
- [ ] **Step 4:** Run `bun test`. Expected: PASS.
- [ ] **Step 5:** Commit: `Let the Peers argue out each objection`

---

### Task 6: Bring uncommitted changes into a Run

**Files:** Modify `pong.ts`. Test: `pong.test.ts`.

**Interfaces — Produces:** `export function commitUncommitted(root: string, copies: string[]): string`, the id of a commit holding `HEAD` plus the user's uncommitted changes.

Copy the file named by `git rev-parse --git-path index` (resolved against `root`) to a temporary path. With `GIT_INDEX_FILE` set to the copy, run `git add -A`, then `git rm -q --cached --ignore-unmatch -- <copies>`, then `git write-tree`. A `--copy` file that is tracked in `HEAD` is restored to its `HEAD` version instead of removed. Finish with `git commit-tree -p HEAD`, using `author(root)`. The Run's worktree is then cut from that commit. This was tried in a normal repo and in a linked worktree: checkout and staged files came out unchanged.

List files with `git status --porcelain -uall`, so nothing hides inside a folder name. Ask: `Bring these into the Run? Both vendors' models will see them. [y = yes, n = start from the last commit, blank = stop] `. Anything other than y, yes, n or no stops.

- [ ] **Step 1: Write the failing tests.** `before` commits `b.md`, stages an edit to `a.md`, edits `b.md` without staging it, and adds `new/deep/x`.
  - `y`: all three changes are on the branch, in the first commit after the project's own; `git status --porcelain -uall` and `git diff --cached` in the repo match what they were before; the output lists `new/deep/x`.
  - `n`: the branch has none of them.
  - Blank and `maybe`: exit 0, no `pong/` branch, no Peer called.
  - `y` with `--copy local.env`, where `local.env` is untracked: a Peer can read it, but `git log --all --name-only` never lists it.
- [ ] **Step 2:** Run `bun test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run `bun test`. Expected: PASS.
- [ ] **Step 5:** Commit: `Offer to bring uncommitted changes into a Run`

---

### Task 7: README, glossary and decision records

**Files:** Modify `README.md`, `GLOSSARY.md`, `docs/adr/0002-runs-live-in-a-git-worktree.md`. Create `docs/adr/0003-one-review-loop-instead-of-phases.md`.

- [ ] **Step 1: README.** Open with what a Run does now, and the design's three example Briefs. Explain the three verdicts in one line each. Remove `--gate`, and match the flag table to `USAGE`. Say that uncommitted changes can be brought in.
- [ ] **Step 2: GLOSSARY.** Remove Phase, Spec, Plan, Consensus, Baseline and Gate. Add Objection, Opening, Making, First review and Exchange in the existing format. Redefine Run, Turn, Check, Setup, Escalation, Ruling, and Verdict (how a Run ends: Ready, Split or Not ready).
- [ ] **Step 3: ADR 0002.** Change the two passages on uncommitted changes and the ones naming the Plan, Baseline and Consensus. Fix the stray "it" in "Pong it commits after every Turn". Leave ADR 0001 as the record it is.
- [ ] **Step 4: ADR 0003,** in the existing format: the decision, the three options from the design, and the consequences: it gives up going from idea to tested code in one Run, and Runs from before the change can't be resumed.
- [ ] **Step 5:** Run `grep -nE '\b(Phase|Consensus|Baseline|Gate)\b|--gate' README.md GLOSSARY.md docs/adr/0002*.md pong.ts prompts.ts objections.ts`. Expected: only the README's band paragraph, which Task 8 changes. Run `bun pong.ts --help` and compare it with the README table.
- [ ] **Step 6:** Commit: `Document the review loop`

---

### Task 8: Pong band

**Files:** Modify `pong-band/hooks/register.tsx`, `pong-band/types/index.d.ts`, `pong-band/tests/band.test.tsx`, `pong-band/.claude-plugin/plugin.json`, `README.md`.

- [ ] **Step 1: Change the tests first.** Drop `gate` from every `Flags` value and the `gate` button press. The expected command ends `--claude-effort high --gemini-model gemini-4-neon-low`. Use the new headings in the `turnLines` test: `### first review · Turn 1 · claude → DONE` gives `Pong · first review · Turn 1 · claude → DONE · Raised C1.`
- [ ] **Step 2:** Run `~/.local/bin/claude plugin test pong-band`. Expected: FAIL.
- [ ] **Step 3: Remove the Gate button, flag and type.** Leave `turnLines` alone apart from its comment. Replace the middle of `ASK` with:

```
Write a Brief for Pong, a tool where two AI Peers review, challenge and improve a piece of work until they reach a verdict.
The Brief is the request itself, as the user would put it. Say what the work is, what already exists and where (file paths, branch, uncommitted changes), and what to judge it against.
If it still has to be built, say so and name the spec or plan to build from.
```

- [ ] **Step 4:** Set the version to `0.5.0` and remove `--gate` from the README's band paragraph.
- [ ] **Step 5:** Run `~/.local/bin/claude plugin test pong-band` and `bun test`. Expected: PASS.
- [ ] **Step 6:** Commit: `Pong band: draft Briefs for the review loop, drop the Gate button`

---

### Task 9: Try the exchange with the real Peers

The trial covered only the first reviews. This is the first real exchange, and the design's biggest open risk. It uses the user's Claude and Google accounts, so **ask before starting it.**

- [ ] **Step 1:** From the build worktree, run `bun pong.ts "Review this branch against docs/superpowers/specs/2026-12-28-review-loop-design.md"`.
- [ ] **Step 2: Check the record against this bar:**
  - The Run ends in a verdict, and every objection has a result.
  - No Turn failed because its reply couldn't be read.
  - Every `ACCEPT` of a `FIXED` answer follows a change that really fixes the fault. Check each one in the code.
  - No objection is a style preference.
- [ ] **Step 3:** If it misses, change the prompt and run it once more before changing any rule. Report both results, including a miss.
- [ ] **Step 4:** Deal with the faults it found in this branch, then add a short "Trial of the exchange" section to the design.

## Going live

Separate from the build, and each step needs the user's go-ahead:

1. Finish or abort any paused Run first. Runs from before this change can't be resumed.
2. Switching the main checkout to the finished code makes it the live `pong` at once.
3. Update the installed band in the same sitting, because the old one can still send `--gate`, which the new `pong` rejects.
