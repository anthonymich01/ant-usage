export type UsageWindow = { kind: string; percentUsed: number; resetsAt?: string }

export type ContextFill = { percent: number; isToCompaction: boolean }

export type UsageReading = {
  windows: UsageWindow[]
  context: ContextFill | null
}

declare module 'claude-code' {
  interface PluginState {
    'ant-usage': { reading: UsageReading | null; now: number }
  }
}
