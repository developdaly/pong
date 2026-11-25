# Pong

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
