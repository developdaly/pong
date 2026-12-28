# One review loop instead of four Phases

**Status:** Accepted  
**Date:** 2026-12-28

Pong exists so two different models review, challenge and improve a piece of work. It used to take every Run through Spec, Plan, Implement and Test, whatever already existed, and end each one on two approvals in a row. In practice that meant rewriting specs that were already approved, and a second Peer that approved every Turn and changed nothing.

A Run now starts from what exists. Each Peer reviews the work without seeing the other's review, every Objection is answered and then accepted or held, and Pong works out the Verdict from how they ended. The Peers don't vote.

## Considered Options

- **A flag to start at a later Phase**: rejected, because the user has to classify the work and each Phase still ends on a quick approval.
- **Working out the starting Phase automatically**: rejected for the same reason, plus wrong guesses.
- **One review loop**: chosen.

## Consequences

- A Run no longer goes from an idea to tested code. It can build from a spec or plan that already exists, but it doesn't write them.
- Disagreement is a normal way to end. The user gets both arguments instead of a forced agreement.
- The first review has to stay out of the worktree until the second is finished, because Peers can read `.pong/`. If a Run stops in between, both are done again.
- Reviewers may not edit. Pong puts their edits back afterwards instead of restricting the CLIs, because `agy` drops the whole Turn when one command is refused.
- A Run started before this change can be aborted but not resumed.
- ADR 0001 still holds, but it describes the Phases and Consensus of its time.
