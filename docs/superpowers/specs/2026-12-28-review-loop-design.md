# One review loop instead of four Phases

**Status:** Approved
**Date:** 2026-12-28

## Why

Pong exists so two different AI models review, challenge and improve a piece of work until they agree on a verdict, or knowingly disagree. Today every Run goes through Spec, Plan, Implement and Test, whatever already exists.

The one finished Run on record shows what that costs:

- Its Brief named an approved spec and plan. Pong wrote a new spec and a new plan anyway, about 8,400 words.
- Gemini took five Turns, approved five times and edited nothing. It once noted a wrong count in the spec and approved in the same reply.
- The build's diff was about 329,000 characters. Pong pasted the first 30,000 into the reviewer's prompt.
- The useful part was review: Claude listed 14 amendments to the approved plan. It could only do so by writing a replacement spec.

## Goals

- A Run starts from what exists: a spec, a plan, a branch, uncommitted changes, or nothing yet.
- Neither Peer can approve by going along with the other.
- Every objection ends in a recorded result.
- Disagreement is a normal way for a Run to end.

**Non-goals:** going from idea to tested code in one Run; more than two Peers; reviewing a pull request that isn't checked out; posting reviews to GitHub; reopening a finished Run.

**It has failed if** Peers trade style preferences until the Turns run out, or both first reviews come back empty on work with known faults.

## How a Run goes

```
pong "Review docs/specs/search.md"
pong "Review this branch against docs/specs/search.md"
pong "Build docs/plans/search.md"
```

| Step | Who | Edits files? |
|---|---|---|
| 1. Opening | Claude, one Turn | Only `.pong/work.md` |
| 2. Making, only if the work doesn't exist | Claude, one or more Turns | Yes |
| 3. Tests, if there are any | Pong | No |
| 4. First reviews | Each Peer, one Turn | No |
| 5. Exchange | Peers alternate, up to `--max-turns` | Only to fix an objection |
| 6. Tests again, if anything changed | Pong | No |
| 7. Verdict | Pong | No |

Reviewing finished work takes at least three Turns. Today's minimum is eight.

### 1. Opening

Claude reads the Brief and the project and writes down facts, not opinions, in `.pong/work.md`:

- what the work is, where it is, and whether it exists yet
- what it is judged against: the Brief, plus any document the Brief names as the standard
- the `Check:` and `Setup:` commands, in today's format, or that there is nothing to run

Pong prints this so a wrong reading can be stopped early. Making, or a fix for a failing Check, may correct the commands; the other Peer sees that edit like any other. If the Brief could mean two different things, Claude escalates.

### 2. Making

Claude makes the work, and keeps taking Turns until it says it is done. Its own last note is passed to its next Turn. If it reaches `--max-turns`, Pong escalates.

### 3. Tests

Pong runs Setup, then the Check, and gives both reviewers the result. A failing Setup escalates, as today. A failing Check no longer does: it becomes objection `T1`, raised by Pong and blocking. Either Peer may fix it. When one says it is fixed, Pong runs the Check right after that Turn: a pass closes `T1`, a failure keeps it open with the new output. The two-holds limit below doesn't apply to it. If the failure has nothing to do with the work, a Peer escalates.

### 4. First reviews

Each Peer reviews the work without seeing the other's review, and lists its objections and what it checked.

- The first review must not be written anywhere in the worktree until the second is finished, because Peers can read `.pong/`. If a Run stops between the two, the first is repeated on resume.
- Edits made in a first review are rolled back. Don't use the CLIs' permission settings for this: `agy` drops the whole Turn when one command is refused.
- The prompt doesn't say which Peer made the work.
- No diff is pasted in. Pong gives the commit range to read: from where the branch left the default branch, including any uncommitted changes brought along.

### 5. Exchange

An objection says where the fault is, what is wrong, what it leads to, and whether it is **blocking** or **minor**. It must rest on the Brief, the named standard, or a fault that can be shown. Preferences don't count.

The other Peer answers it, then the Peer that raised it accepts the answer or holds:

| Answer | If accepted | If held twice |
|---|---|---|
| **Fixed** | Fixed | Disagreement |
| **Disputed**, with a reason | Withdrawn | Disagreement |
| **Stands**: real, but can't be fixed in this Run | Agreed, not fixed | Agreed, not fixed |

- The Peer that raised an objection never makes the fix, so one Peer makes each change and the other checks it.
- After the first reviews, a Peer may only raise faults in newer changes, or a blocking fault both missed. Settled objections can't be raised again.
- An objection left unanswered stays open and is shown again.
- The exchange ends when nothing is open and the last Turn changed no files. Both Peers have then seen the final state.

### 6 and 7. Tests and verdict

If files changed since the Check last passed, Pong runs it again. A failure opens `T1` and the exchange goes on.

Pong works out the verdict from the objections. The Peers don't vote. The first match wins:

1. **Not ready:** a blocking objection is agreed but not fixed, or the Check fails.
2. **Split:** a blocking objection ended in disagreement.
3. **Ready:** everything else. Unsettled minor objections are listed.

If the exchange runs out of Turns, objections still open are recorded as disagreements, marked "ran out of Turns".

```
# Split
1 blocking disagreement. Tests passed. 3 fixed, 1 withdrawn.

## Disagreements
G2 · blocking · src/search.ts:88
  Gemini: Results are cached per query but not per user, so private items can leak.
  Claude: The query already contains the user id (src/query.ts:12).

## Fixed
C1 · blocking · src/search.ts:40 · Empty query returned every row. Fixed by Gemini.
…
## What each Peer checked
## Branch and record
```

## What a Turn's reply looks like

```
OBJECTION blocking | src/search.ts:40 | An empty query returns every row, so …
ANSWER G1 FIXED: added the missing index
ANSWER G2 DISPUTED: the query already contains the user id (src/query.ts:12)
ANSWER C1 ACCEPT
ANSWER C2 HOLD: the new test never reaches this path
TURN: DONE
```

Pong numbers the objections. The last line is `TURN: DONE`, `TURN: CONTINUE` (Making only) or `TURN: ESCALATE: <reason>`. Without a valid last line the Turn fails and is retried once, as today.

## Uncommitted changes

Pong lists them, as it does now, then asks:

- **y** brings them into the Run as its first commit
- **n** starts from the last commit
- **blank** stops

It never touches the user's checkout or staged files. There is no default to include, because listed files become visible to both vendors' models.

## What stays, goes and changes

**Stays:** the worktree and `pong/<slug>` branch, a commit per Turn, rollback and retry, the checkout guard, Escalations and Rulings, `--copy`, and the login, model and effort flags.

**Goes:** the four Phases, the forced spec and plan, the Baseline, two approvals as Consensus, and `--gate`.

**Changes:**

- `--claude-implement-model` applies to Making. `--claude-model` applies to everything else. In the trial Claude's review was the thinner one at the default Sonnet and medium effort, so compare a higher effort once this is built.
- `--max-turns` (still 8) applies to Making and to the exchange separately.
- Escalations are for things only the user can settle. Disagreement and running out of Turns in the exchange no longer escalate.
- `--resume` refuses a Run started before this change and says why. `--abort` still works on one.

**Other places to update:**

- `pong-band/`: remove the Gate button and flag. Change the drafting prompt so the Brief says what already exists and where. Update the tests and bump the version. Turn headings in the transcript keep their shape, so the band's reader doesn't change.
- `README.md`, `GLOSSARY.md` and the `--help` text: remove Phase, Spec, Plan, Consensus, Baseline and Gate. Add Objection, Opening, Making, First review and Exchange. Redefine Verdict as how a Run ends.
- ADR 0002: uncommitted changes can now be included. New ADR 0003 records this decision.

## Trial of the first reviews

The design rests on separate first reviews making both Peers find faults. On 2026-12-28 each CLI reviewed the approved plan from the finished Run, as it was before that Run started, with the first-review prompt and read-only tools. Neither saw the other's review, the 14 known amendments, or the code built later. Every objection was then checked against the project's code.

| Reviewer | Time | Objections | Held up |
|---|---|---|---|
| Claude Sonnet, medium effort | 1.6 min | 5 | 4, and 1 in part |
| Gemini Neon, medium effort | 4.7 min | 8 | 8 |
| Gemini Neon, high effort | 9.8 min | 15 | 14, and 1 was a risk, not a fault |

The bar was three real faults from each Peer, so the design goes ahead. In the finished Run, Gemini at medium effort had approved this work at every Turn.

- **The Peers cover for each other.** Only Claude saw that one job fails its own first test. Only Gemini saw the existing tests the plan would break.
- **Both found a serious fault that is not among the 14 amendments:** an unpublished page still accepted submissions.

Limits: one plan, one run per setting, a document and not code. The prompt changed along with the separation, so the trial can't say which of the two helped more. The exchange has not been tried.

## Tests

- Unit tests for reading a reply, for every row of the objection table, for `T1`, and for the verdict order.
- Whole Runs with stand-in Peers (`PONG_CLAUDE_CMD`, `PONG_GEMINI_CMD`), one per verdict.
- The second reviewer's prompt and worktree contain nothing from the first review.
- Bringing in uncommitted changes leaves the checkout and staged files as they were.
- `--abort` works on a Run saved in the old format.

## Approaches considered

1. **A flag to start at a later Phase.** The least work, but the user has to classify the work, and each Phase still ends on one quick approval.
2. **Work out the starting Phase automatically.** Same weakness, plus wrong guesses.
3. **One review loop.** Chosen. It is a rewrite of the Run loop and prompts, and it gives up idea-to-tested-code in one Run.

## Left to the builder

How objections are stored in the Run's state, the wording of prompts, and how the code is split up.
