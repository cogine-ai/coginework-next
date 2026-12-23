export type ChannelId = 'telegram' | 'feishu'
export type ChannelConnection = {
  channel: ChannelId
  state: 'webhook' | 'connecting' | 'connected' | 'reconnecting' | 'failed'
  inputs?: boolean
  files: boolean
}
export type Destination = {
  id: string
  label: string
  enabled: boolean
  available: boolean
  revision: number
  files: boolean
}
export type Delivery = {
  id: string
  routeId: string
  revision: number
  taskId: string
  turnId: string
  state: 'pending' | 'sending' | 'declined' | 'unknown' | 'sent' | 'detached'
  kind: 'question' | 'answer' | 'file'
  created: number
  updated: number
  message?: number | string
  remoteId?: number | string
  confirmedByOwner?: boolean
  attempts: number
  summary: string
}
export type DeliveryPage = { deliveries: Delivery[]; before?: number }
