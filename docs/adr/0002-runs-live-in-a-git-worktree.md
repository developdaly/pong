# Runs happen in a git worktree, outside the project folder

**Status:** Accepted  
**Date:** 2026-11-24

Pong is used mostly inside existing projects. A Run needs a git repo with at least one commit, so if the folder has none, Pong runs `git init` there and, once the user agrees, commits the folder's current files as the starting point. A repo with no commits that surrounds the folder, such as a home folder kept under git, doesn't count as the project's repo. Pong commits after every Turn and rolls back after a failed one. Doing that in the user's own checkout would risk losing their uncommitted work. So each Run gets a branch `pong/<slug>`, cut from the current commit (or from a commit of the user's uncommitted changes, if they choose to bring them in), and checked out as a worktree at `~/pong-runs/<repo>-<hash>/<slug>` (where `<hash>` is a short hash of the repo path to prevent basename collisions). Every git command is pinned to that worktree.

Before each Turn, Pong records the worktree's current `HEAD` as `base_sha`. At Turn end, Pong detects edits by comparing both the working tree and `HEAD` against `base_sha` (so Peer-initiated `git commit`s can't mask edits). A failed Turn is rolled back with `git reset --hard <base_sha>` followed by `git clean -fd`, removing new untracked files without wiping gitignored Setup dependencies or `--copy` files.

On Run completion or abort, Pong copies `.pong/` to `~/pong-runs/<repo>-<hash>/<slug>.record/` and removes the worktree so `pong/<slug>` is unlocked for checkout in the user's main repo. The tool never merges or pushes: the user takes the branch from there.

## Considered Options

- **A branch in the user's checkout**: rejected, because it takes over the user's working tree and puts their uncommitted changes in reach of resets.
- **A fresh empty repo**: rejected, because the Peers need the real codebase.

## Consequences

- If the user has uncommitted changes, the tool lists every file and asks whether to bring them in, start from the last commit, or stop. Brought-in changes become the Run's first commit, made through a copy of the git index, so the checkout and staged files are never touched. There is no default to include, because both vendors' models see what is brought in.
- Files git ignores (for example `.env`, dependency folders) aren't in the worktree. The optional Setup command installs dependencies before each Check. Secrets and local config are copied in only when the user names each file with `--copy <file>`, because anything in the worktree is visible to both vendors' models (see ADR 0001). Pong unstages every `--copy` file before each per-Turn commit and leaves them out of rollback cleans, so secrets are never committed. It doesn't use `info/exclude`, because that file is shared with the user's main checkout.
- `.pong/` is staged with `git add -f` and committed on the branch during the Run so the Run can be resumed and its history read; Pong fails fast at startup if the repo already tracks a `.pong/` directory. A final commit removes `.pong/` from `HEAD` before handoff, and a copy is kept at `~/pong-runs/<repo>-<hash>/<slug>.record/`. Intermediate `.pong/` and per-Turn commits remain in the branch's git history, so squash-merging is recommended if the user wants a clean main history.
