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

## Pong band

`pong-band/` is a Claude Code mod that adds a row above the Claude Code prompt. **Draft Brief** writes a Brief from the current session into an editable field. Sending it runs `pong "<brief>"` in a "Pong Run" tab of the desktop app's Terminal panel, in the session's working directory. The band then watches the Run's transcript and reports each completed Turn, and the end of the Run, in the session log. The band needs the `pong` command on `PATH`.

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
