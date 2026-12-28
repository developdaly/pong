# Pong

Two AI models, Claude and Gemini, take Turns on one request (a Brief), moving through Spec → Plan → Implement → Test in a git worktree of your project. Each Phase ends only when both agree it's done. Vocabulary is in [GLOSSARY.md](GLOSSARY.md); design decisions are in [docs/adr/](docs/adr/).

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
pong "<Brief>" [flags]     # start a Run
pong --resume <slug>       # continue a paused Run
pong --abort <slug>        # end a paused Run
```

| Flag | Default | What it does |
|------|---------|--------------|
| `--gate` | off | Pause after each Phase's Consensus and ask before starting the next. |
| `--max-turns <n>` | `8` | Turns allowed per Phase before Pong escalates to you. At least 2. |
| `--turn-timeout <min>` | `20` | Minutes before a Turn (or Setup/Check command) is killed. |
| `--copy <file>` | none | Copy a gitignored file (e.g. `.env`) into the Run's worktree. Repeatable. Never committed. |
| `--claude-model <id>` | `claude-sonnet-5-5` | Claude model for Spec, Plan and Test. |
| `--claude-implement-model <id>` | `claude-opus-5-5` | Claude model for Implement. |
| `--claude-effort <level>` | `medium` | `low`, `medium`, `high`, `xhigh` or `max`. `""` uses the login's own effort setting. |
| `--claude-config-dir <dir>` | see below | Which Claude login the Claude Peer uses. |
| `--gemini-model <name>` | `gemini-4-neon-high` | A name from `agy models`. `""` uses agy's own default. |
| `--resume <slug>` | | Continue a paused Run. |
| `--abort <slug>` | | End a paused Run. |
| `-h`, `--help` | | Print usage. |

The Claude Peer signs in from `--claude-config-dir`, else `$CLAUDE_CONFIG_DIR`, else `~/.claude-personal` if it exists, else Claude's default (`~/.claude`).

A resumed Run keeps the login and models it started with. The Peer flags (`--claude-*`, `--gemini-model`) passed with `--resume` replace the saved ones.

## Pong band

`pong-band/` is a Claude Code mod that adds a row above the Claude Code prompt. **Draft Brief** writes a Brief from the current session into an editable field, with buttons for `--gate`, Claude's effort and Gemini's effort. Sending it runs `pong "<brief>"` in a "Pong Run" tab of the desktop app's Terminal panel, in the session's working directory. The band then watches the Run's transcript and reports each completed Turn, and the end of the Run, in the session log. The band needs the `pong` command on `PATH`.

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
