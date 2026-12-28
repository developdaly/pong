import { expect, mock, test } from 'claude-code/testing'

import { briefRows, flagArgs, turnLines } from '../hooks/register'

const BAND = {
  plugin: 'pong-band',
  component: 'AbovePrompt',
  props: { hasSurvey: false },
} as const

test('Draft Brief fills the field, Send runs pong in the Terminal panel', async ($, on) => {
  const calls: { server: string; tool: string; args?: Record<string, unknown> }[] = []
  const written: Record<string, string> = {}
  on('model.fork', () => ({ value: { isAnswered: true, text: ' Add a “high-score” table.\nKeep it small. ', usage: {} } }) as never)
  on('session.cwd', () => ({ value: '/p/game' }))
  on('clock.now', () => ({ value: 42 }) as never)
  on('fs.write', (_, e) => {
    written[(e as { path: string }).path] = (e as { text: string }).text
    return { value: undefined } as never
  })
  on('mcp.call', (_, e) => {
    calls.push(e as never)
    return { value: { content: [{ type: 'text', text: 'Typed. tab_id: t7' }], isError: false } } as never
  })
  on('ui.toast', () => ({ value: undefined }) as never)

  for (const surface of ['terminal', 'desktop'] as const) {
    calls.length = 0
    const ui = await $.ui.mount({ ...BAND, surface } as never)
    await ui.press({ key: 'draft' })
    await ui.input({ key: 'brief', text: 'Add a “high-score” table.\nKeep it small. ' })
    // The Brief, non-ASCII and newline included, goes through a file; the command stays one ASCII line.
    expect(written['/tmp/pong-brief-42.txt']).toBe('Add a “high-score” table.\nKeep it small.')
    expect(calls[0]).toMatchObject({
      server: 'terminal',
      tool: 'run_in_terminal',
      args: { command: 'pong "$(cat /tmp/pong-brief-42.txt)"', cwd: '/p/game' },
    })
    expect(calls[1]).toMatchObject({ server: 'ccd_view', tool: 'show_pane', args: { pane: 'terminal', tab_id: 't7' } })
    expect((await ui.find({ type: 'Button', key: 'draft' })) != null).toBe(true)
    await ui.unmount()
  }
})

test('the flag buttons add Pong flags to the command', async ($, on) => {
  const calls: { args?: Record<string, unknown> }[] = []
  on('model.fork', () => ({ value: { isAnswered: true, text: 'Do X.', usage: {} } }) as never)
  on('session.cwd', () => ({ value: '/p/game' }))
  on('clock.now', () => ({ value: 7 }) as never)
  on('fs.write', () => ({ value: undefined }) as never)
  on('mcp.call', (_, e) => {
    calls.push(e as never)
    return { value: { content: [{ type: 'text', text: 'ok' }], isError: false } } as never
  })
  on('ui.toast', () => ({ value: undefined }) as never)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as never)
  await ui.press({ key: 'draft' })
  expect((await ui.find({ type: 'Button', key: 'gate' })) == null).toBe(true)
  await ui.press({ key: 'claude-effort' }) // medium → high
  await ui.press({ key: 'gemini-effort' }) // high → xhigh
  await ui.press({ key: 'gemini-effort' }) // xhigh → low
  expect((await ui.find({ type: 'Button', label: 'Gemini effort: low' })) != null).toBe(true)
  await ui.input({ key: 'brief', text: 'Do X.' })
  expect(calls[0]!.args!.command).toBe('pong "$(cat /tmp/pong-brief-7.txt)" --claude-effort high --gemini-model gemini-4-neon-low')
  await ui.unmount()
})

test('flags at Pong\'s defaults add nothing', () => {
  expect(flagArgs({ claudeEffort: 'medium', geminiEffort: 'high' })).toBe('')
})

test('nothing to fork leaves a note and no Run', async ($, on) => {
  on('model.fork', () => ({ value: { isAnswered: false, reason: 'nothing-to-fork', usage: {} } }) as never)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as never)
  await ui.press({ key: 'draft' })
  expect((await ui.find({ type: 'Text', text: /Nothing to summarize/ })) != null).toBe(true)
  await ui.unmount()
})

test('a refused terminal call shows its reason in the band', async ($, on) => {
  on('model.fork', () => ({ value: { isAnswered: true, text: 'Do X.', usage: {} } }) as never)
  on('session.cwd', () => ({ value: '/elsewhere' }))
  on('clock.now', () => ({ value: 1 }) as never)
  on('fs.write', () => ({ value: undefined }) as never)
  on('mcp.call', () => ({ deny: 'cwd not allowed' }) as never)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as never)
  await ui.press({ key: 'draft' })
  await ui.input({ key: 'brief', text: 'Do X.' })
  expect((await ui.find({ type: 'Text', text: /Could not start Pong in \/elsewhere/ })) != null).toBe(true)
  await ui.unmount()
})

test('the Brief field grows with its text, 4 to 12 rows', () => {
  expect(briefRows('')).toBe(4)
  expect(briefRows('x'.repeat(400))).toBe(6)
  expect(briefRows('a\nb\nc\nd\ne')).toBe(6)
  expect(briefRows('x'.repeat(5000))).toBe(12)
})

test('turnLines makes one short line per Turn', () => {
  const added = `\n### making · Turn 1 · claude → CONTINUE\n\nEdited: src/a.ts\n\nI wrote the **first draft**.\nMore.\n\n### first review · Turn 1 · claude → DONE\n\nEdited: nothing\n\nRaised C1.\n\nCHECKED\n\n### exchange · Turn 2 · gemini → ESCALATE: which folder?\n\nEdited: nothing\n\nNote.\n`
  expect(turnLines(added)).toEqual([
    'Pong · making · Turn 1 · claude → CONTINUE · edited src/a.ts · I wrote the first draft.',
    'Pong · first review · Turn 1 · claude → DONE · Raised C1.',
    'Pong · exchange · Turn 2 · gemini → ESCALATE: which folder?',
  ])
})

test('the watcher reports new Turns of this project, then the end of the Run', async ($, on) => {
  const T = '/h/pong-runs/pong-abc/run1/.pong/transcript.md'
  let text = '# Transcript\n\nBrief: x\n'
  let exists = true
  const logged: string[] = []
  const clock = mock.clock(on, { now: 10 })
  mock.env(on, { HOME: '/h' })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/p/pong' }))
  on('fs.list', (_, e) => {
    const path = (e as { path?: string }).path
    if (path === '/h/pong-runs') return { value: [{ name: 'pong-abc', kind: 'dir' }, { name: 'other-1', kind: 'dir' }] } as never
    return { value: exists ? [{ name: 'run1', kind: 'dir' }, { name: 'run0.record', kind: 'dir' }] : [] } as never
  })
  on('fs.stat', (_, e) => {
    if (!exists || (e as { path: string }).path !== T) return { deny: 'ENOENT' } as never
    return { value: { size: new TextEncoder().encode(text).length, mtimeMs: 20 } } as never
  })
  on('fs.read', (_, e) => {
    const { offset = 0, length } = ((e as { options?: { offset?: number; length?: number } }).options ?? {})
    return { value: new TextDecoder().decode(new TextEncoder().encode(text).subarray(offset, offset + (length ?? 1e9))) } as never
  })
  on('ui.log', (_, e) => {
    logged.push((e as { text: string }).text)
    return { value: undefined } as never
  })

  await $.session.start({ cwd: '/p/pong', surface: 'desktop', isInteractive: true })
  await clock.advance(5000)
  expect(logged).toEqual([])
  text += '\n### opening · Turn 1 · claude → DONE\n\nEdited: nothing\n\nLooks right.\n'
  await clock.advance(5000)
  await clock.advance(5000)
  expect(logged).toEqual(['Pong · opening · Turn 1 · claude → DONE · Looks right.'])
  exists = false
  await clock.advance(5000)
  expect(logged[1]).toBe('Pong Run ended. Record: /h/pong-runs/pong-abc/run1.record')
})
