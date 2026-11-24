# Pong

A tool where two AI models take turns working on one request, moving from idea to tested result, and each Phase ends only when both agree it's done.

## Language

**Run**:
One use of the tool for one Brief, going from Spec to Test on its own branch of the user's project.
_Avoid_: Session, job, session run

**Brief**:
The user's original request, word for word. It's the fixed standard all work is judged against, and no Peer may change it.
_Avoid_: Prompt, intention, goal, task

**Peer**:
One of the two models taking part. Both Peers have the same rights: either one may edit the work.
_Avoid_: Author, reviewer, agent

**Phase**:
One of four fixed parts, done in order: Spec, Plan, Implement, Test. A Phase is never revisited.
_Avoid_: Step, stage

**Spec**:
The Peers' agreed reading of the Brief: what will be built and how anyone can tell it's right. When the Spec and the Brief conflict, the Brief wins.
_Avoid_: Requirements, PRD

**Plan**:
The Peers' agreed implementation approach, including the `Check` command and optional `Setup` command. It ranks below the Spec.
_Avoid_: Design doc, roadmap, architecture

**Turn**:
One Peer's single go at the current Phase's work. It ends with a Verdict. A Turn fails if the Peer process exits non-zero, times out, or produces no valid Verdict.
_Avoid_: Round, iteration, step

**Verdict**:
The call a Peer makes at the end of each Turn: `APPROVE` (done as it stands), `CONTINUE` (more work needed), or `ESCALATE` (the user has to decide something).
_Avoid_: Vote, status

**Consensus**:
A Phase is finished when a Peer gives `APPROVE` on a Turn with no deliverable edits (Turn logs and metadata don't count), and the other Peer's Turn just before it was also `APPROVE`.
_Avoid_: Agreement, sign-off

**Check**:
The single command named in the Plan that the tool runs itself to test the work. Implement and Test can reach Consensus only if it passes.
_Avoid_: Test suite, CI, validation

**Setup**:
The optional single command named in the Plan that installs whatever the project needs before the Check can run. When present, it runs before the Baseline.
_Avoid_: Install step, bootstrap

**Baseline**:
A run of the Check on the project as it was before any changes, taken right after the Plan reaches Consensus (and after Setup, if present). If Setup or the Baseline fails, the tool pauses with an Escalation before any code is written.
_Avoid_: Pre-check, smoke test

**Escalation**:
A pause where the user is asked to settle something the Peers couldn't. It happens when a Phase hits its turn limit without Consensus, when a Peer gives `ESCALATE`, when Setup or the Baseline fails, when a Turn fails twice, or when the user's checkout changes unexpectedly during a Run.
_Avoid_: Deadlock, error

**Ruling**:
The user's plain-language answer to an Escalation. Every later Turn sees it. It ranks below the Brief and above the Spec.
_Avoid_: Decision, override, answer

**Gate**:
An optional pause after a Phase's Consensus where the user must approve before the next Phase starts.
_Avoid_: Checkpoint, approval step
