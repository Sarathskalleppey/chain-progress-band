export type ChainView = {
  pct: number
  stage: string
  detail: string
  left: string
  bad: number
  done: boolean
}

export type UsageLimit = {
  kind: string
  percentUsed: number
  resetsAt?: string
}

export type UsageView = {
  limits: UsageLimit[]
  contextPercent: number | null
  now: number
}

// How full a window is, as the band colours it and the toast announces it.
export type Level = 'ok' | 'warn' | 'low'

declare module 'claude-code' {
  interface PluginState {
    'chain-progress-band': {
      chain: ChainView | null
      usage: UsageView | null
      dir: string | null
      // The level each window was last announced at, by its kind, so a toast
      // is raised when one worsens and not on every measurement after.
      levels: Record<string, Level>
    }
  }
}
