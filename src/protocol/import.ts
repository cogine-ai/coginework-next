export type OriginLabel = { source: string; space: string; withMemory: boolean }
export type ImportPreview = OriginLabel & {
  ticket: string
  mode: 'preview' | 'applied'
  added: {
    agents: number
    tasks: number
    turns: number
    partialTasks: number
    methods: number
    pausedSchedules: number
  }
  attachments: {
    inputs: number
    outputs: number
    missing: number
    repairedTasks: number
    bytes: number
  }
  conflicts: number
  unchanged: number
  notices: { record: string; reason: string }[]
  noticeCount: number
  firstAgent?: string
  firstTask?: string
}
