# Drive the headless agent CLIs, not the model APIs

**Status:** Accepted  
**Date:** 2026-11-24

Each Turn runs `claude -p` or Antigravity's `agy --print` (for the Gemini Peer) as a separate process inside the Run's worktree (see ADR 0002), with permissions auto-approved. We don't call the Anthropic and Gemini APIs directly. Implement and Test need Peers that can edit files and run commands, and the CLIs already do that well, so the tool itself only has to take turns, commit, and judge Consensus.

## Considered Options

- **Direct model APIs**: rejected, because Pong would have to build and maintain file editing, shell execution, and tool-use loops for both vendors.
- **Vendor agent SDKs**: rejected for v1, because they still require managing API keys and custom runtime wiring instead of reusing the user's installed CLIs and existing accounts.

## Consequences

- The tool depends on how each CLI handles flags and output. A CLI upgrade can break it; keeping invocation and output parsing behind a thin Peer adapter limits the blast radius.
- Because each Turn spawns a fresh stateless process, Peers keep no conversation history between Turns. Pong must assemble and pass the Brief, Rulings, Spec/Plan, and prior Turn context on every Turn, which adds token overhead.
- With auto-approve, Peers can run any shell command on the host, including in the user's own checkout. v1 accepts that risk, shows a warning at startup, and checks before and after every Turn for changes to the user's checkout. If a change is detected, Pong pauses with an Escalation listing the changed files and never auto-reverts the user's checkout. Concurrent edits in the main checkout will trip this v1 guard; running inside a container is the planned fix.
- Each CLI auto-loads its own instruction file (`CLAUDE.md` or `GEMINI.md`). So that both Peers work under the same rules, Pong gathers the root project instruction files (`CLAUDE.md`, `GEMINI.md`, `AGENTS.md`) and includes the ones the active CLI doesn't already auto-load in the Turn input. Pong's orchestration rules (for example, not committing or pushing) explicitly override conflicting project instructions.
- Token usage and cost belong to each CLI's account, not to this tool.
- Both Peers sign in with OAuth, never API keys. Google stopped supporting the Gemini CLI's personal OAuth login ("no longer supported for Gemini Code Assist for individuals"), so the Gemini Peer runs through `agy`, which uses the user's Google sign-in. `agy` takes the prompt only as an argument, not on stdin.
