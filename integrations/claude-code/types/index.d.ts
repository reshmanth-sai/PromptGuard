export type Posture = 'strict' | 'balanced' | 'permissive'
export type LastScan = { verdict: string; tool: string }

declare module 'claude-code' {
  interface PluginState {
    promptguard: {
      screened: number
      blocked: number
      last: LastScan | null
      posture: Posture | null
      ledgerOk: boolean | null
      isHidden: boolean
    }
  }
}
