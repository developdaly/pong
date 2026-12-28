export type Stage = 'idle' | 'drafting' | 'editing'
/** Pong flags chosen in the band; efforts are Pong's own defaults until changed. */
export type Flags = { gate: boolean; claudeEffort: string; geminiEffort: string }

declare module 'claude-code' {
  interface PluginState {
    'pong-band': { stage: Stage; draft: string; note: string; flags: Flags }
  }
}
