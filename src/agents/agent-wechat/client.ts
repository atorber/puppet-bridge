/* eslint-disable sort-keys */
/**
 * Self-contained HTTP + SSE client for the agent-wechat daemon API v1.
 * Couples only to the public `/v1` contract — no workspace SDK dependency.
 */

import axios, { type AxiosInstance } from 'axios'
import http from 'http'
import https from 'https'
import { URL } from 'url'

import type {
  MediaAsset,
  MediaJob,
  MediaSendRequest,
  MediaVariant,
  NativeAccount,
  NativeContact,
  NativeEvent,
  NativeGroup,
  NativeGroupMember,
  NativeMessage,
  NativeOperation,
  NativePage,
  NativeSendIntent,
  NativeStatus,
  OwnedMediaSource,
  ShareSendRequest,
  TextSendOptions,
  NativeContactSearch,
  NativeContactRequest,
  NativeThread,
} from './types.js'

export class AgentWechatApiError extends Error {

  readonly status: number
  readonly code: string

  constructor (status: number, code: string, message?: string) {
    super(message || `daemon request failed: ${status} ${code}`)
    this.name = 'AgentWechatApiError'
    this.status = status
    this.code = code
  }

}

export interface AgentWechatClientOptions {
  /** Daemon origin, e.g. http://127.0.0.1:6174 */
  baseUrl: string
  /** Bearer token with read + send (+ media/admin as needed) */
  token: string
  timeoutMs?: number
  mediaTimeoutMs?: number
}

function encodePathSegment (value: string): string {
  return encodeURIComponent(value)
}

const TERMINAL_JOB_STATES = new Set([
  'available',
  'accepted',
  'failed',
  'needs_review',
  'cancelled',
  'expired',
  'unsupported',
])

export class AgentWechatClient {

  private readonly origin: string
  private readonly token: string
  private readonly http: AxiosInstance
  private readonly timeoutMs: number
  private readonly mediaTimeoutMs: number

  constructor (options: AgentWechatClientOptions) {
    const url = new URL(options.baseUrl)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error(`daemon URL must use http or https, got ${url.protocol}`)
    }
    if (url.username || url.password) {
      throw new Error('daemon URL must not contain credentials')
    }
    if (url.pathname !== '/' && url.pathname !== '') {
      throw new Error('daemon URL must be an origin (no path prefix)')
    }
    this.origin = url.origin
    this.token = options.token
    this.timeoutMs = options.timeoutMs ?? 30_000
    this.mediaTimeoutMs = options.mediaTimeoutMs ?? 3_600_000
    this.http = axios.create({
      baseURL: this.origin,
      timeout: this.timeoutMs,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${this.token}`,
      },
      maxRedirects: 0,
      validateStatus: () => true,
    })
  }

  async status (): Promise<NativeStatus> {
    return this.request<NativeStatus>('GET', '/v1/status')
  }

  async accounts (): Promise<{ items: NativeAccount[] }> {
    const payload = await this.request<{ items?: NativeAccount[] }>('GET', '/v1/accounts')
    if (!Array.isArray(payload.items)) {
      throw new AgentWechatApiError(500, 'unexpected_response', 'GET /v1/accounts returned no items array')
    }
    return { items: payload.items }
  }

  async account (accountId: string): Promise<NativeAccount> {
    return this.request<NativeAccount>('GET', `/v1/accounts/${encodePathSegment(accountId)}`)
  }

  async contacts (
    accountId: string,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<NativePage<NativeContact>> {
    return this.request<NativePage<NativeContact>>(
      'GET',
      `/v1/accounts/${encodePathSegment(accountId)}/contacts${this.pageQuery(options)}`,
    )
  }

  async contact (accountId: string, username: string): Promise<NativeContact> {
    return this.request<NativeContact>(
      'GET',
      `/v1/accounts/${encodePathSegment(accountId)}/contacts/${encodePathSegment(username)}`,
    )
  }

  async groups (
    accountId: string,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<NativePage<NativeGroup>> {
    return this.request<NativePage<NativeGroup>>(
      'GET',
      `/v1/accounts/${encodePathSegment(accountId)}/groups${this.pageQuery(options)}`,
    )
  }

  async groupMembers (
    accountId: string,
    roomId: string,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<NativePage<NativeGroupMember>> {
    return this.request<NativePage<NativeGroupMember>>(
      'GET',
      `/v1/accounts/${encodePathSegment(accountId)}/groups/${encodePathSegment(roomId)}/members${this.pageQuery(options)}`,
    )
  }

  async message (accountId: string, messageId: string): Promise<NativeMessage> {
    return this.request<NativeMessage>(
      'GET',
      `/v1/accounts/${encodePathSegment(accountId)}/messages/${encodePathSegment(messageId)}`,
    )
  }

  async sendText (
    accountId: string,
    threadId: string,
    text: string,
    idempotencyKey: string,
    options?: TextSendOptions,
  ): Promise<NativeSendIntent> {
    const body = options?.mentions
      ? { kind: 'text', threadId, text, mentions: options.mentions }
      : { threadId, text }
    return this.request<NativeSendIntent>(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/sends`,
      body,
      { 'Idempotency-Key': idempotencyKey },
    )
  }

  async sendByKey (accountId: string, key: string): Promise<NativeSendIntent> {
    return this.request<NativeSendIntent>(
      'GET',
      `/v1/accounts/${encodePathSegment(accountId)}/sends/by-idempotency-key?key=${encodeURIComponent(key)}`,
    )
  }

  async sendShare (
    accountId: string,
    input: ShareSendRequest,
    idempotencyKey: string,
  ): Promise<NativeSendIntent> {
    return this.request<NativeSendIntent>(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/sends`,
      input,
      { 'Idempotency-Key': idempotencyKey },
    )
  }

  async recallMessage (
    accountId: string,
    messageId: string,
    serverId: string,
    idempotencyKey: string,
  ): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/messages/${encodePathSegment(messageId)}/recall`,
      { serverId },
      { 'Idempotency-Key': idempotencyKey },
    )
  }

  async upload (
    accountId: string,
    bytes: Uint8Array,
    name: string,
    contentType = 'application/octet-stream',
  ): Promise<OwnedMediaSource> {
    const form = new FormData()
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    form.set('file', new Blob([ copy ], { type: contentType }), name)
    const response = await this.http.request({
      method: 'POST',
      url: `/v1/accounts/${encodePathSegment(accountId)}/uploads`,
      data: form,
      timeout: this.mediaTimeoutMs,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/json',
      },
      maxRedirects: 0,
      validateStatus: () => true,
    })
    if (response.status >= 400) {
      const apiCode = (response.data as { error?: { code?: string } } | undefined)?.error?.code
      throw new AgentWechatApiError(
        response.status,
        typeof apiCode === 'string' ? apiCode : 'api_error',
      )
    }
    return response.data as OwnedMediaSource
  }

  async sendMedia (
    accountId: string,
    input: MediaSendRequest,
    idempotencyKey: string,
  ): Promise<MediaJob> {
    return this.request<MediaJob>(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/sends`,
      {
        threadId: input.threadId,
        kind: input.kind,
        sourceId: input.sourceId,
        standardSourceId: input.standardSourceId ?? null,
        thumbnailSourceId: input.thumbnailSourceId ?? null,
        playSeconds: input.playSeconds ?? null,
        durationMs: input.durationMs ?? null,
        ...(input.videoQuality ? { videoQuality: input.videoQuality } : {}),
        ...(input.imageQuality ? { imageQuality: input.imageQuality } : {}),
      },
      { 'Idempotency-Key': idempotencyKey },
      this.mediaTimeoutMs,
    )
  }

  async mediaAssets (accountId: string, messageId: string): Promise<{ items: MediaAsset[] }> {
    return this.request<{ items: MediaAsset[] }>(
      'GET',
      `/v1/accounts/${encodePathSegment(accountId)}/messages/${encodePathSegment(messageId)}/media`,
    )
  }

  async transferMedia (
    accountId: string,
    messageId: string,
    quality: MediaVariant = 'best',
    assetId: string | null = null,
  ): Promise<MediaJob> {
    return this.request<MediaJob>(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/messages/${encodePathSegment(messageId)}/media-transfers`,
      { messageId, assetId, quality },
    )
  }

  async job (accountId: string, jobId: string): Promise<MediaJob> {
    return this.request<MediaJob>(
      'GET',
      `/v1/accounts/${encodePathSegment(accountId)}/jobs/${encodePathSegment(jobId)}`,
    )
  }

  async waitJob (
    accountId: string,
    jobId: string,
    timeoutMs = 60_000,
    pollIntervalMs = 600,
  ): Promise<MediaJob> {
    const deadline = Date.now() + timeoutMs
    let current = await this.job(accountId, jobId)
    while (!TERMINAL_JOB_STATES.has(current.state) && Date.now() < deadline) {
      await sleep(pollIntervalMs)
      current = await this.job(accountId, jobId)
    }
    return current
  }

  async mediaContent (
    accountId: string,
    assetId: string,
    maxBytes = 128 * 1024 * 1024,
  ): Promise<{ bytes: Uint8Array; contentType: string }> {
    const response = await this.http.request({
      method: 'GET',
      url: `/v1/accounts/${encodePathSegment(accountId)}/media/${encodePathSegment(assetId)}/content`,
      responseType: 'arraybuffer',
      timeout: this.mediaTimeoutMs,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: '*/*',
      },
      maxRedirects: 0,
      validateStatus: () => true,
      maxContentLength: maxBytes,
      maxBodyLength: maxBytes,
    })
    if (response.status >= 400) {
      throw new AgentWechatApiError(response.status, 'api_error', 'media content request failed')
    }
    const buffer = Buffer.from(response.data as ArrayBuffer)
    if (buffer.byteLength > maxBytes) {
      throw new AgentWechatApiError(500, 'unexpected_response', 'media content exceeds bound')
    }
    return {
      bytes: new Uint8Array(buffer),
      contentType: String(response.headers['content-type'] || 'application/octet-stream'),
    }
  }

  async createGroup (
    accountId: string,
    members: string[],
    name: string | undefined,
    key: string,
  ): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/groups`,
      { members, ...(name ? { name } : {}) },
      { 'Idempotency-Key': key },
    )
  }

  async renameGroup (
    accountId: string,
    groupId: string,
    name: string,
    key: string,
  ): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'PATCH',
      `/v1/accounts/${encodePathSegment(accountId)}/groups/${encodePathSegment(groupId)}`,
      { name },
      { 'Idempotency-Key': key },
    )
  }

  async leaveGroup (accountId: string, groupId: string, key: string): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/groups/${encodePathSegment(groupId)}/leave`,
      {},
      { 'Idempotency-Key': key },
    )
  }

  async addGroupMembers (
    accountId: string,
    groupId: string,
    members: string[],
    key: string,
  ): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/groups/${encodePathSegment(groupId)}/members`,
      { members },
      { 'Idempotency-Key': key },
    )
  }

  async removeGroupMembers (
    accountId: string,
    groupId: string,
    members: string[],
    key: string,
  ): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'DELETE',
      `/v1/accounts/${encodePathSegment(accountId)}/groups/${encodePathSegment(groupId)}/members`,
      { members },
      { 'Idempotency-Key': key },
    )
  }

  async clearGroupAnnouncement (
    accountId: string,
    groupId: string,
    key: string,
  ): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'DELETE',
      `/v1/accounts/${encodePathSegment(accountId)}/groups/${encodePathSegment(groupId)}/announcement`,
      {},
      { 'Idempotency-Key': key },
    )
  }

  async updateContactRemark (
    accountId: string,
    username: string,
    remark: string | null,
    expectedVersion: string,
    key: string,
  ): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'PATCH',
      `/v1/accounts/${encodePathSegment(accountId)}/contacts/${encodePathSegment(username)}`,
      { remark, expectedVersion },
      { 'Idempotency-Key': key },
    )
  }

  async operation (accountId: string, operationId: string): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'GET',
      `/v1/accounts/${encodePathSegment(accountId)}/operations/${encodePathSegment(operationId)}`,
    )
  }


  async connect (accountId: string): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/connect`,
      {},
    )
  }

  async group (accountId: string, groupId: string): Promise<NativeGroup> {
    return this.request<NativeGroup>(
      'GET',
      `/v1/accounts/${encodePathSegment(accountId)}/groups/${encodePathSegment(groupId)}`,
    )
  }

  async thread (accountId: string, threadId: string): Promise<NativeThread> {
    return this.request<NativeThread>(
      'GET',
      `/v1/accounts/${encodePathSegment(accountId)}/threads/${encodePathSegment(threadId)}`,
    )
  }

  async markRead (
    accountId: string,
    threadId: string,
    expectedVersion: string,
  ): Promise<unknown> {
    return this.request(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/threads/${encodePathSegment(threadId)}/read-state`,
      { expectedVersion },
    )
  }

  async searchContacts (accountId: string, query: string): Promise<NativeContactSearch> {
    return this.request<NativeContactSearch>(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/search/contacts`,
      { query },
    )
  }

  async contactRequests (
    accountId: string,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<NativePage<NativeContactRequest>> {
    return this.request<NativePage<NativeContactRequest>>(
      'GET',
      `/v1/accounts/${encodePathSegment(accountId)}/contact-requests${this.pageQuery(options)}`,
    )
  }

  async contactRequest (accountId: string, requestId: string): Promise<NativeContactRequest> {
    return this.request<NativeContactRequest>(
      'GET',
      `/v1/accounts/${encodePathSegment(accountId)}/contact-requests/${encodePathSegment(requestId)}`,
    )
  }

  async sendContactRequest (
    accountId: string,
    recipientRef: string,
    message: string,
    key: string,
  ): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/contact-requests`,
      { recipientRef, message },
      { 'Idempotency-Key': key },
    )
  }

  async acceptContactRequest (
    accountId: string,
    requestId: string,
    expectedVersion: string,
    key: string,
  ): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/contact-requests/${encodePathSegment(requestId)}/accept`,
      { expectedVersion },
      { 'Idempotency-Key': key },
    )
  }

  async setMyGroupName (
    accountId: string,
    groupId: string,
    displayName: string,
    key: string,
  ): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'PUT',
      `/v1/accounts/${encodePathSegment(accountId)}/groups/${encodePathSegment(groupId)}/my-name`,
      { displayName },
      { 'Idempotency-Key': key },
    )
  }

  async avatar (
    accountId: string,
    username: string,
  ): Promise<{ bytes: Uint8Array; contentType: string }> {
    const response = await this.http.request({
      method: 'GET',
      url: `/v1/accounts/${encodePathSegment(accountId)}/avatars/${encodePathSegment(username)}`,
      responseType: 'arraybuffer',
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'image/*',
      },
      maxRedirects: 0,
      validateStatus: () => true,
    })
    if (response.status >= 400) {
      throw new AgentWechatApiError(response.status, 'api_error', 'avatar request failed')
    }
    const contentType = String(response.headers['content-type'] || '')
    if (!contentType.startsWith('image/')) {
      throw new AgentWechatApiError(500, 'unexpected_response', 'cached avatar is not an image')
    }
    return {
      bytes: new Uint8Array(Buffer.from(response.data as ArrayBuffer)),
      contentType,
    }
  }

  async refreshAvatar (accountId: string, username: string, roomId?: string): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/avatars/${encodePathSegment(username)}/refresh`,
      roomId ? { roomId } : {},
    )
  }

  async refreshContact (accountId: string, username: string): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/contacts/${encodePathSegment(username)}/refresh`,
      {},
    )
  }

  async refreshGroup (accountId: string, groupId: string): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/groups/${encodePathSegment(groupId)}/refresh`,
      {},
    )
  }

  async refreshGroupMembers (accountId: string, groupId: string): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/groups/${encodePathSegment(groupId)}/members/refresh`,
      {},
    )
  }

  async syncContacts (accountId: string): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/contact-sync`,
      {},
    )
  }

  async syncGroups (accountId: string): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/group-sync`,
      {},
    )
  }


  async setThreadPinned (
    accountId: string,
    threadId: string,
    pinned: boolean,
    key: string,
  ): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'PUT',
      `/v1/accounts/${encodePathSegment(accountId)}/threads/${encodePathSegment(threadId)}/pin`,
      { pinned },
      { 'Idempotency-Key': key },
    )
  }

  async setThreadMuted (
    accountId: string,
    threadId: string,
    muted: boolean,
    key: string,
  ): Promise<NativeOperation> {
    return this.request<NativeOperation>(
      'PUT',
      `/v1/accounts/${encodePathSegment(accountId)}/threads/${encodePathSegment(threadId)}/notifications`,
      { muted },
      { 'Idempotency-Key': key },
    )
  }

  async ack (accountId: string, consumerId: string, cursor: string): Promise<void> {
    await this.request(
      'POST',
      `/v1/accounts/${encodePathSegment(accountId)}/consumers/${encodePathSegment(consumerId)}/ack`,
      { cursor },
    )
  }

  /**
   * Live SSE stream. With `newest: true` the daemon only sends events added
   * after the connection opens (no historical catch-up).
   */
  async * watch (
    accountId: string,
    signal: AbortSignal,
    options: { newest?: boolean; after?: string } = {},
  ): AsyncGenerator<NativeEvent> {
    const query = new URLSearchParams()
    if (options.newest) {
      query.set('newest', 'true')
    } else if (options.after !== undefined) {
      query.set('after', options.after)
    } else {
      query.set('newest', 'true')
    }
    const path = `/v1/accounts/${encodePathSegment(accountId)}/events/stream?${query}`
    const target = new URL(path, this.origin)
    const transport = target.protocol === 'https:' ? https : http

    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = transport.request(target, {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          Authorization: `Bearer ${this.token}`,
        },
      }, resolve)
      const onAbort = () => {
        req.destroy(new Error('SSE aborted'))
      }
      if (signal.aborted) {
        onAbort()
        reject(signal.reason ?? new Error('SSE aborted'))
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
      req.on('error', error => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      })
      req.end()
    })

    if ((response.statusCode ?? 500) >= 400) {
      const chunks: Buffer[] = []
      for await (const chunk of response) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      let code = 'stream_failed'
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { error?: { code?: string } }
        if (typeof body.error?.code === 'string') code = body.error.code
      } catch { /* ignore */ }
      throw new AgentWechatApiError(response.statusCode ?? 500, code)
    }

    const contentType = response.headers['content-type'] ?? ''
    if (!String(contentType).startsWith('text/event-stream')) {
      response.destroy()
      throw new AgentWechatApiError(500, 'unexpected_response', 'Expected native SSE response')
    }

    let buffer = ''
    let dataLines: string[] = []
    let eventType = ''
    let eventId = ''

    try {
      for await (const chunk of response) {
        if (signal.aborted) break
        buffer += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
        if (buffer.length > 1024 * 1024) {
          throw new AgentWechatApiError(500, 'unexpected_response', 'Native SSE frame exceeds its bound')
        }
        let newline: number
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).replace(/\r$/, '')
          buffer = buffer.slice(newline + 1)
          if (!line) {
            if (dataLines.length) {
              const payload = JSON.parse(dataLines.join('\n')) as Record<string, unknown>
              if (eventType === 'error') {
                const err = payload['error'] as { code?: string } | undefined
                const code = typeof err?.code === 'string' ? err.code : 'stream_failed'
                throw new AgentWechatApiError(code === 'event_cursor_expired' ? 410 : 500, code)
              }
              const kind = payload['kind']
              const data = payload['data']
              if (typeof kind !== 'string' || !data || typeof data !== 'object') {
                throw new AgentWechatApiError(500, 'unexpected_response', 'Invalid native event')
              }
              const cursor = typeof payload['cursor'] === 'string' && payload['cursor']
                ? payload['cursor']
                : eventId
              const createdAt = typeof payload['createdAt'] === 'string' ? payload['createdAt'] : ''
              yield {
                createdAt,
                cursor,
                data: data as Record<string, unknown>,
                kind,
              }
            }
            dataLines = []
            eventType = ''
            eventId = ''
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).replace(/^ /, ''))
          } else if (line.startsWith('event:')) {
            eventType = line.slice(6).trim()
          } else if (line.startsWith('id:')) {
            eventId = line.slice(3).trim()
          }
        }
      }
    } finally {
      response.destroy()
    }
  }

  private pageQuery (options: { cursor?: string; limit?: number }): string {
    const query = new URLSearchParams()
    if (options.cursor) query.set('cursor', options.cursor)
    if (options.limit) query.set('limit', String(options.limit))
    const text = query.toString()
    return text ? `?${text}` : ''
  }

  private async request<T> (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
    timeoutMs?: number,
  ): Promise<T> {
    const response = await this.http.request({
      method,
      url: path,
      data: body === undefined ? undefined : body,
      headers: extraHeaders,
      timeout: timeoutMs ?? this.timeoutMs,
    })
    if (response.status >= 400) {
      const apiCode = (response.data as { error?: { code?: string } } | undefined)?.error?.code
      throw new AgentWechatApiError(
        response.status,
        typeof apiCode === 'string' ? apiCode : 'api_error',
      )
    }
    return response.data as T
  }

}

function sleep (ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}
