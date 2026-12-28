# Pong

A tool where two AI models review the same work separately, argue out every objection, and reach a verdict or knowingly disagree.

## Language

**Run**:
One use of the tool for one Brief, from Opening to Verdict, on its own branch of the user's project.
_Avoid_: Session, job, session run

**Brief**:
The user's original request, word for word. It's the fixed standard all work is judged against, and no Peer may change it.
_Avoid_: Prompt, intention, goal, task

**Peer**:
One of the two models taking part. Both Peers review the work with the same rights; only Claude does the Opening and Making.
_Avoid_: Author, reviewer, agent

**Opening**:
The first Turn. Claude writes down in `.pong/work.md` what the work is, where it is, whether it exists, what it is judged against, and how to test it. Facts only, no opinions.
_Avoid_: Intake, triage, kickoff

**Making**:
The Turns in which Claude makes the work, if the Opening found that it doesn't exist yet.
_Avoid_: Implementation, build step

**First review**:
Each Peer's own review of the work, done before it can see the other's. It changes no files.
_Avoid_: Initial pass, critique

**Objection**:
A fault a Peer raises: where it is, what is wrong, what it leads to, and whether it is blocking or minor. It rests on the Brief, the standard the Brief names, or a fault that can be shown, never on preference. `C1` is Claude's first, `G1` Gemini's; `T1` is raised by Pong when the tests fail. It ends fixed, withdrawn, agreed but not fixed, or in disagreement.
_Avoid_: Issue, comment, finding

**Exchange**:
The Turns after the first reviews, in which the Peers alternate until every Objection is settled or the Turns run out. The Peer that raised an Objection never makes the fix.
_Avoid_: Debate, discussion, round

**Turn**:
One Peer's single go. Its last line is `TURN: DONE`, `TURN: CONTINUE` (Making only) or `TURN: ESCALATE: <reason>`. A Turn fails if the Peer process exits non-zero, times out, or gives a reply Pong can't read.
_Avoid_: Round, iteration, step

**Verdict**:
How a Run ends, worked out by Pong from the Objections. **Not ready**: a blocking Objection is agreed but not fixed, or the Check fails. **Split**: a blocking Objection ended in disagreement. **Ready**: everything else.
_Avoid_: Vote, status, score

**Check**:
The single command, named in `.pong/work.md`, that the tool runs itself to test the work. It runs before the first reviews and again whenever the work has changed. `Check: none` means there is nothing to run.
_Avoid_: Test suite, CI, validation

**Setup**:
The optional single command, named in `.pong/work.md`, that installs whatever the project needs. It runs before every Check.
_Avoid_: Install step, bootstrap

**Escalation**:
A pause where the user is asked to settle something only they can. It happens when a Peer gives `ESCALATE`, when Making runs out of Turns, when Setup fails, when a Turn fails twice, or when the user's checkout changes unexpectedly during a Run. Disagreement is not an Escalation.
_Avoid_: Deadlock, error

**Ruling**:
The user's plain-language answer to an Escalation. Every later Turn sees it. It ranks just below the Brief.
_Avoid_: Decision, override, answer
