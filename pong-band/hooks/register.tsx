import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Stage } from '../types'

const stage = atom({ plugin: 'pong-band', key: 'stage' } as const, 'idle' as Stage)
const draft = atom({ plugin: 'pong-band', key: 'draft' } as const, '')
const note = atom({ plugin: 'pong-band', key: 'note' } as const, '')

/** One short line per Turn Pong appended to its transcript (`### <phase> · Turn n · <peer> → <VERDICT>[: reason]`). */
export const turnLines = (added: string) =>
  added
    .split('\n### ')
    .slice(1)
    .map(block => {
      const [head = '', ...rest] = block.split('\n')
      const edited = rest.find(l => l.startsWith('Edited: '))?.slice(8)
      const first = rest.find(l => l.trim() && !l.startsWith('Edited: '))?.replace(/[*`]/g, '').trim()
      const parts = [`Pong · ${head.trim()}`]
      if (edited && edited !== 'nothing') parts.push(`edited ${edited}`)
      if (!head.includes(': ') && first) parts.push(first)
      const line = parts.join(' · ')
      return line.length > 240 ? `${line.slice(0, 239)}…` : line
    })

// Bytes of each Run's transcript already reported, by path; starts over on reload.
const seen: Record<string, number> = {}
let timer: { cancel(): void } | undefined
let startedAt = 0

// Each Run of this project keeps its log at ~/pong-runs/<project>-<hash>/<slug>/.pong/transcript.md.
const transcripts = async ($: EngineInterface) => {
  const root = `${await $.env.get('HOME')}/pong-runs`
  const project = `${(await $.session.cwd()).split('/').pop()}-`
  const found: string[] = []
  for (const dir of await $.fs.list(root).catch(() => [])) {
    if (dir.kind !== 'dir' || !dir.name.startsWith(project)) continue
    for (const run of await $.fs.list(`${root}/${dir.name}`).catch(() => [])) {
      if (run.kind === 'dir' && !run.name.endsWith('.record')) found.push(`${root}/${dir.name}/${run.name}/.pong/transcript.md`)
    }
  }
  return found
}

const tick = async ($: EngineInterface) => {
  const lines: string[] = []
  for (const path of await transcripts($)) {
    const st = await $.fs.stat(path).catch(() => null)
    if (!st) continue
    // A Run that began before the band was watching reports from now on, not its history.
    const from = seen[path] ?? (st.mtimeMs >= startedAt ? 0 : st.size)
    if (st.size > from) lines.push(...turnLines(await $.fs.read(path, { offset: from, length: st.size - from })))
    seen[path] = st.size
  }
  for (const path of Object.keys(seen)) {
    // At the end Pong moves .pong/ to <run>.record, so the transcript leaves the worktree.
    if (await $.fs.stat(path).catch(() => null)) continue
    lines.push(`Pong Run ended. Record: ${path.replace(/\/\.pong\/transcript\.md$/, '.record')}`)
    delete seen[path]
  }
  for (const line of lines) $.ui.log(line)
}

const startWatching = async ($: EngineInterface) => {
  if (timer) return
  startedAt = await $.clock.now()
  timer = $.clock.every(5000, () => void tick($))
}

const ASK = `You have no tools; answer straight away without thinking it over.
Write a Brief for Pong, a tool where two AI Peers take this project from Spec to tested code.
The Brief is the request itself, as the user would put it: what to build or change in this project, drawn from this session so far.
Plain text, a few sentences, no heading, no preamble, nothing but the Brief.`

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await startWatching($)
    return result
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Button, Input, Text } = $.ui.resolve(e)
    const now = await read($, stage)
    const said = await read($, note)

    const makeDraft = async () => {
      await update($, stage, () => 'drafting')
      await update($, note, () => '')
      const r = await $.model.fork({ prompt: ASK })
      if (r.isAnswered && r.text.trim()) {
        await update($, draft, () => r.text.trim())
        await update($, stage, () => 'editing')
      } else {
        await update($, note, () =>
          !r.isAnswered && r.reason === 'nothing-to-fork'
            ? 'Nothing to summarize until a turn has finished.'
            : 'Could not draft a Brief. Try again.',
        )
        await update($, stage, () => 'idle')
      }
    }

    const send = async (text: string) => {
      const brief = text.trim()
      if (!brief) return
      // The terminal tool takes one printable-ASCII line, so the Brief goes through a file.
      // shortcut: /tmp files are left behind, harmless; clean up if they pile up.
      const file = `/tmp/pong-brief-${Math.round(await $.clock.now())}.txt`
      await $.fs.write(file, brief)
      const cwd = await $.session.cwd()
      // A refusal (the app's check on cwd, a declined approval) rejects; show it in the band.
      const ran = await $.mcp
        .call('terminal', 'run_in_terminal', { command: `pong "$(cat ${file})"`, cwd, title: 'Pong Run' })
        .catch((err: unknown) => ({ isError: true, content: [{ type: 'text' as const, text: String(err) }] }))
      const out = ran.content.map(b => (b.type === 'text' ? b.text : '')).join(' ')
      if (ran.isError) {
        await update($, note, () => `Could not start Pong in ${cwd}: ${out.trim().slice(0, 300)}`)
        return
      }
      const tab = out.match(/tab_id\W+(\w+)/)?.[1]
      await $.mcp.call('ccd_view', 'show_pane', tab ? { pane: 'terminal', tab_id: tab } : { pane: 'terminal' }).catch(() => {})
      $.ui.toast('Pong Run started in the Terminal panel')
      await update($, stage, () => 'idle')
      await update($, draft, () => '')
    }

    if (now === 'drafting') {
      return (
        <Box>
          <Text dimColor>Pong: drafting a Brief from this session…</Text>
        </Box>
      )
    }

    if (now === 'editing') {
      const text = await read($, draft)
      return (
        <Box flexDirection="column">
          <Input
            key="brief"
            label="Pong Brief "
            rows={3}
            value={text}
            submitLabel="send to Pong"
            autoFocus
            onInput={v => update($, draft, () => v)}
            onSubmit={v => send(v)}
          />
          <Box>
            <Button key="cancel" label="Cancel" onPress={() => update($, stage, () => 'idle')} />
            {said ? <Text dimColor> {said}</Text> : null}
          </Box>
        </Box>
      )
    }

    return (
      <Box>
        <Text dimColor>Pong </Text>
        <Button key="draft" label="Draft Brief" onPress={makeDraft} />
        {said ? <Text dimColor> {said}</Text> : null}
      </Box>
    )
  })
}
