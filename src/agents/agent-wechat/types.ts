/** Minimal daemon shapes used by the agent-wechat bridge (HTTP API v1). */

export interface NativePage<T> {
  items: T[]
  nextCursor: string | null
}

export interface NativeAccount {
  id: string
  alias?: string | null
  /** Present on some older payloads; prefer `connection`. */
  connected?: boolean
  /**
   * Live link state from the daemon, e.g. `online`, `disconnected`,
   * `connecting`.
   */
  connection?: string
  authenticated?: boolean
  ownUsername?: string | null
  contactSyncReady?: boolean
  [key: string]: unknown
}

export interface NativeContact {
  id: string
  username: string
  displayName: string | null
  nickname?: string | null
  remark?: string | null
  alias?: string | null
  relation?: string
  privacyVersion?: string
  deleted?: boolean
}

export interface NativeGroup {
  id: string
  roomId: string
  displayName: string | null
  ownerId?: string | null
  administratorIds?: string[] | null
  announcement?: string | null
  name?: string | null
  remark?: string | null
  isInGroup?: boolean | null
  myDisplayName?: string | null
  deleted?: boolean
}

export interface NativeGroupMember {
  id: string
  username: string
  displayName: string | null
  roomDisplayName?: string | null
  nickname?: string | null
}

export interface NativeMessage {
  id: string
  accountId: string
  threadId: string
  serverId: string | null
  senderId: string | null
  type: number
  appMessageType?: number
  direction: string | null
  body: string | null
  createdAt: string | null
  link?: {
    title?: string | null
    url?: string | null
    description?: string | null
    thumbnailUrl?: string | null
  } | null
  location?: {
    latitude?: number
    longitude?: number
    name?: string | null
    address?: string | null
  } | null
  mentions?: {
    self?: boolean | null
    all?: boolean | null
    userIds?: string[] | null
  }
}

export interface NativeEvent {
  cursor: string
  kind: string
  data: Record<string, unknown>
  createdAt: string
}

export interface NativeSendIntent {
  id: string
  accountId: string
  destination: string
  state: string
  clientId: string | null
  serverId: string | null
  errorCode: string | null
  createdAt: string
  localMessageId?: string | null
}

export interface NativeStatus {
  state: string
  [key: string]: unknown
}

export interface NativeOperation {
  id: string
  accountId: string
  kind: string
  state: string
  result?: Record<string, unknown>
  [key: string]: unknown
}

export type MediaKind = 'image' | 'file' | 'video' | 'voice' | 'sticker'
export type MediaVariant = 'best' | 'original' | 'standard' | 'thumbnail' | 'preview' | 'normal'

export interface OwnedMediaSource {
  id: string
  name: string
  mediaType: string
  byteLength: number
  sha256: string
}

export interface MediaSendRequest {
  threadId: string
  kind: MediaKind
  sourceId: string
  standardSourceId?: string | null
  thumbnailSourceId?: string | null
  playSeconds?: number | null
  durationMs?: number | null
  videoQuality?: 'normal' | 'original'
  imageQuality?: 'standard' | 'original'
}

export interface MediaAsset {
  id: string
  accountId: string
  messageId: string | null
  kind: MediaKind
  variant: string
  state: string
  contentType: string | null
  byteLength: number | null
  filename: string | null
  contentUrl: string | null
  retryable: boolean
  jobId: string | null
  reason: string | null
}

export interface MediaJob {
  id: string
  accountId: string
  kind: string
  state: string
  phase: string
  attempts: number
  retryable: boolean
  reason: string | null
  assetId: string | null
  sourceId: string | null
  threadId: string | null
  serverMessageId: string | null
  result: unknown
  createdAt: string
}

export interface ShareSendRequest {
  kind: 'share'
  threadId: string
  title: string
  url: string
  description?: string
  thumbnailUrl?: string
}

export interface TextSendOptions {
  mentions?: {
    userIds?: string[]
    all?: boolean
  }
}

export interface NativeContactSearch {
  displayName: string
  recipientRef: string | null
  expiresAt: number
  source: string
  contactId: string | null
  request?: { id: string; expectedVersion?: string } | null
}

export interface NativeContactRequest {
  id: string
  peerId: string
  displayName: string
  direction: string
  message?: string
  version: string
  updatedAt?: number
  actionable?: boolean
  isContact?: boolean
  state?: string
}

export interface NativeThread {
  id: string
  accountId: string
  peerId: string
  kind: string
  displayName: string | null
  readStateVersion: string
  muted?: boolean | null
  pinned?: boolean | null
}
