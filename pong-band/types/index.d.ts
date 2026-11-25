export type Stage = 'idle' | 'drafting' | 'editing'

declare module 'claude-code' {
  interface PluginState {
    'pong-band': { stage: Stage; draft: string; note: string }
  }
}
