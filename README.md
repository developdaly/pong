# Pong

Two AI models, Claude and Gemini, review the same piece of work, challenge it, improve it, and reach a verdict, or knowingly disagree. The work can be a spec, a plan, a branch, your uncommitted changes, or something Pong builds first. It all happens in a git worktree of your project.

1. **Opening.** Claude writes down what the work is, where it is, what it's judged against and how to test it.
2. **Making,** only if the work doesn't exist yet. Claude builds it.
3. **First reviews.** Each model reviews the work without seeing the other's review.
4. **Exchange.** Every objection is fixed, disputed or accepted as it stands, and the model that raised it checks the answer. Pong runs your tests itself.
5. **Verdict.** Pong works it out from how the objections ended:
   - **Ready:** nothing blocking is left.
   - **Split:** the models still disagree about something blocking. You get both arguments.
   - **Not ready:** a blocking fault is agreed but not fixed, or the tests fail.

Vocabulary is in [GLOSSARY.md](GLOSSARY.md); design decisions are in [docs/adr/](docs/adr/).

## Setup

Needs [Bun](https://bun.sh), git, and two CLIs you're already signed in to: `claude` (Claude Code) and `agy` (Antigravity). Pong uses those sign-ins, not API keys.

```sh
bun link        # puts `pong` on your PATH
pong --help     # usage and flags
bun test
```

Pong commits each Turn as your own git identity (`user.name` / `user.email`), or as `Pong <pong@localhost>` if none is set.

## Usage

Run from your project's folder. Pong creates a git repo there if it has none.

```sh
pong "Review docs/specs/search.md"
pong "Review this branch against docs/specs/search.md"
pong "Build docs/plans/search.md"
pong --resume <slug>       # continue a paused Run
pong --abort <slug>        # end a paused Run
```

If you have uncommitted changes, Pong lists them and asks whether to bring them into the Run. Your checkout and staged files aren't touched either way.

The result is on the branch `pong/<slug>`. Pong never merges or pushes it.

| Flag | Default | What it does |
|------|---------|--------------|
| `--max-turns <n>` | `8` | Turns allowed in Making, and separately in the exchange. At least 2. If Making runs out, Pong asks you. If the exchange does, open objections are recorded as unsettled. |
| `--turn-timeout <min>` | `20` | Minutes before a Turn (or Setup/Check command) is killed. |
| `--copy <file>` | none | Copy a gitignored file (e.g. `.env`) into the Run's worktree. Repeatable. Never committed. Refused for a file git tracks that has uncommitted changes. |
| `--claude-model <id>` | `claude-sonnet-5-5` | Claude model for everything but Making. |
| `--claude-implement-model <id>` | `claude-opus-5-5` | Claude model for Making. |
| `--claude-effort <level>` | `medium` | `low`, `medium`, `high`, `xhigh` or `max`. `""` uses the login's own effort setting. |
| `--claude-config-dir <dir>` | see below | Which Claude login the Claude Peer uses. |
| `--gemini-model <name>` | `gemini-4-neon-high` | A name from `agy models`. `""` uses agy's own default. |
| `--resume <slug>` | | Continue a paused Run. |
| `--abort <slug>` | | End a paused Run. |
| `-h`, `--help` | | Print usage. |

The Claude Peer signs in from `--claude-config-dir`, else `$CLAUDE_CONFIG_DIR`, else `~/.claude-personal` if it exists, else Claude's default (`~/.claude`).

A resumed Run keeps the login and models it started with. The Peer flags (`--claude-*`, `--gemini-model`) passed with `--resume` replace the saved ones.

## Pong band

`pong-band/` is a Claude Code mod that adds a row above the Claude Code prompt. **Draft Brief** writes a Brief from the current session into an editable field, with buttons for Claude's effort and Gemini's effort. Sending it runs `pong "<brief>"` in a "Pong Run" tab of the desktop app's Terminal panel, in the session's working directory. The band then watches the Run's transcript and reports each completed Turn, and the end of the Run, in the session log. The band needs the `pong` command on `PATH`.

<img width="783" height="315" alt="image" src="https://github.com/user-attachments/assets/32d060e3-c376-4632-bdc7-5b7fcdfad025" />

Install it as a local plugin, from the repo root:

```sh
claude plugin marketplace add ./pong-band
claude plugin install pong-band@pong-local
```

Run its tests, from the repo root:

```sh
claude plugin test pong-band
```

## License

MIT, see [LICENSE](LICENSE).
