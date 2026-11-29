/* eslint-disable sort-keys */
/**
 * Agent bridge for agent-wechat: talks to a running `wx serve` daemon over
 * HTTP/SSE and emits Wechaty-oriented events for the Puppet layer.
 */

import { randomUUID } from 'crypto'
import { EventEmitter } from 'events'
import * as PUPPET from 'wechaty-puppet'
import { log } from 'wechaty-puppet'

import type { BridgeInterface } from '../../schemas/bridge.js'
import { AgentWechatApiError, AgentWechatClient } from './client.js'
import type {
  MediaAsset,
  MediaKind,
  NativeContact,
  NativeContactRequest,
  NativeGroup,
  NativeGroupMember,
  NativeMessage,
  NativeOperation,
} from './types.js'

export type AgentWechatBridgeOptions = {
  /** Daemon origin, e.g. http://127.0.0.1:6174 */
  baseUrl: string
  /** Bearer token (read + send + media; admin for group edits) */
  token: string
  /** Daemon account id from GET /v1/accounts */
  account: string
  /** Optional WeChat username; otherwise taken from account.ownUsername */
  selfId?: string
  /** Consumer name used when acknowledging event cursors */
  consumerName?: string
  /** Media job wait budget (ms); default 120s for sends, up to 1h for large files via options */
  mediaWaitMs?: number
}

export type ContactMap = { [k: string]: PUPPET.payloads.Contact }
export type RoomMap = { [k: string]: PUPPET.payloads.Room }

/** Extra metadata kept beside Wechaty message payloads (for recall / media). */
export type MessageMeta = {
  serverId: string | null
  nativeType: number
  appMessageType?: number
}

function isGroupId (id: string): boolean {
  return id.endsWith('@chatroom')
}

function isAccountOnline (account: { connected?: boolean; connection?: string }): boolean {
  if (account.connection) {
    return account.connection === 'online'
  }
  return account.connected === true
}

function newKey (prefix: string): string {
  return `${prefix}:${randomUUID()}`
}

function guessMediaKind (name: string, mime?: string): MediaKind {
  const lower = name.toLowerCase()
  const type = (mime || '').toLowerCase()
  if (type.startsWith('image/') || /\.(jpe?g|png|gif|webp)$/.test(lower)) return 'image'
  if (type.startsWith('video/') || /\.(mp4|mov|m4v|3gp|3g2|mj2)$/.test(lower)) return 'video'
  if (
    type.startsWith('audio/')
    || /\.(wav|mp3|m4a|aac|flac|ogg|opus|webm|caf|amr)$/.test(lower)
  ) {
    // Ordinary audio as file unless caller opts into voice; Wechaty FileBox audio → voice
    return 'voice'
  }
  return 'file'
}

class Bridge extends EventEmitter implements BridgeInterface {

  private readonly client: AgentWechatClient
  private readonly account: string
  private readonly consumerName: string
  private readonly mediaWaitMs: number
  private selfId: string
  private selfName: string
  private streamAbort?: AbortController
  private streamLoop?: Promise<void>
  private loggedIn = false
  /** messageId → WeChat serverId / native type for recall and media */
  readonly messageMeta: Map<string, MessageMeta> = new Map()
  /** weixin/query → discovery recipientRef for friendshipAdd */
  private readonly friendshipRefs: Map<string, { recipientRef: string; expiresAt: number }> = new Map()
  /** friendshipId (contact-request id) → payload cache for Wechaty friendship */
  readonly friendshipStore: Map<string, PUPPET.payloads.Friendship> = new Map()

  constructor (options: AgentWechatBridgeOptions) {
    super()
    if (!options.baseUrl.trim()) throw new Error('baseUrl is required')
    if (!options.token.trim()) throw new Error('token is required')
    if (!options.account.trim()) throw new Error('account is required')

    this.client = new AgentWechatClient({
      baseUrl: options.baseUrl.trim(),
      token: options.token.trim(),
    })
    this.account = options.account.trim()
    this.consumerName = options.consumerName?.trim() || 'puppet-bridge'
    this.mediaWaitMs = options.mediaWaitMs ?? 120_000
    this.selfId = options.selfId?.trim() || ''
    this.selfName = this.selfId || this.account
  }

  getSelfInfo (): PUPPET.payloads.Contact {
    return {
      alias: '',
      avatar: '',
      friend: true,
      gender: PUPPET.types.ContactGender.Unknown,
      id: this.selfId,
      name: this.selfName,
      phone: [],
      type: PUPPET.types.Contact.Individual,
    }
  }

  async login (): Promise<void> {
    log.info('AgentWechatBridge', 'login() connecting to daemon…')
    const status = await this.client.status()
    // agent-wechat reports `ready` while the HTTP API is accepting requests.
    if (status.state !== 'ready' && status.state !== 'serving') {
      throw new Error(`daemon is not ready (state=${status.state})`)
    }

    const account = await this.client.account(this.account)
    const ownUsername = typeof account.ownUsername === 'string' ? account.ownUsername.trim() : ''
    if (!this.selfId) {
      if (!ownUsername) {
        throw new Error(
          `account ${this.account} has no ownUsername; pass selfId or ensure the account is logged into WeChat`,
        )
      }
      this.selfId = ownUsername
      this.selfName = (typeof account.alias === 'string' && account.alias.trim())
        ? account.alias.trim()
        : ownUsername
    } else if (ownUsername && ownUsername !== this.selfId) {
      log.warn(
        'AgentWechatBridge',
        'configured selfId %s differs from account.ownUsername %s; using configured selfId',
        this.selfId,
        ownUsername,
      )
    }

    if (!isAccountOnline(account)) {
      log.info('AgentWechatBridge', 'account not online; calling POST /connect')
      try {
        await this.client.connect(this.account)
        const again = await this.client.account(this.account)
        if (!isAccountOnline(again)) {
          throw new Error(
            `account ${this.account} is not online after connect (connection=${again.connection ?? 'unknown'})`,
          )
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        throw new Error(`account ${this.account} is not connected to WeChat: ${detail}`)
      }
    }

    this.loggedIn = true
    this.emit('login', this.getSelfInfo())
    this.startEventStream()
    this.emit('ready')
  }

  async logout (): Promise<void> {
    log.info('AgentWechatBridge', 'logout()')
    this.loggedIn = false
    this.streamAbort?.abort()
    this.streamAbort = undefined
    if (this.streamLoop) {
      try { await this.streamLoop } catch { /* ignore */ }
      this.streamLoop = undefined
    }
    this.emit('logout')
  }

  async loadContactList (): Promise<{ message: string; contactList: ContactMap }> {
    const contactList: ContactMap = {}
    contactList[this.selfId] = this.getSelfInfo()

    let cursor: string | undefined
    for (let page = 0; page < 200; page++) {
      const result = await this.client.contacts(this.account, { cursor, limit: 100 })
      for (const item of result.items) {
        if ((item as { deleted?: boolean }).deleted) continue
        if (!item.id || !item.username) continue
        contactList[item.id] = this.toContactPayload(item)
      }
      if (!result.nextCursor) break
      cursor = result.nextCursor
    }

    return { contactList, message: 'ok' }
  }

  async loadRoomList (): Promise<{ message: string; roomList: RoomMap }> {
    const roomList: RoomMap = {}
    let cursor: string | undefined
    for (let page = 0; page < 200; page++) {
      const result = await this.client.groups(this.account, { cursor, limit: 100 })
      for (const item of result.items) {
        if ((item as { deleted?: boolean }).deleted) continue
        if (!item.id) continue
        const members = await this.loadRoomMembersSafe(item.id)
        roomList[item.id] = this.toRoomPayload(item, members)
        for (const member of members) {
          this.emit('contact-hint', this.toContactPayloadFromMember(member))
        }
      }
      if (!result.nextCursor) break
      cursor = result.nextCursor
    }
    return { message: 'ok', roomList }
  }

  async loadRoomMemberList (roomId: string): Promise<string[]> {
    const members = await this.loadRoomMembersSafe(roomId)
    return members.map(member => member.id)
  }

  async loadRoomMemberPayload (
    roomId: string,
    contactId: string,
  ): Promise<PUPPET.payloads.RoomMember> {
    const members = await this.loadRoomMembersSafe(roomId)
    const member = members.find(item => item.id === contactId)
    if (member) {
      this.emit('contact-hint', this.toContactPayloadFromMember(member))
      return {
        avatar: '',
        id: member.id,
        inviterId: member.id,
        name: member.displayName || member.nickname || member.username || member.id,
        roomAlias: member.roomDisplayName || member.displayName || '',
      }
    }
    return {
      avatar: '',
      id: contactId,
      inviterId: contactId,
      name: contactId,
      roomAlias: '',
    }
  }

  async messageSendText (
    wxid: string,
    text: string,
    mentionIdList?: string[],
  ): Promise<any> {
    if (!text) throw new Error('text must be non-empty')
    const key = newKey('puppet-bridge-text')
    log.verbose('AgentWechatBridge', 'messageSendText(%s) key=%s mentions=%s', wxid, key, mentionIdList?.join(',') || '-')
    try {
      const mentions = mentionIdList && mentionIdList.length > 0
        ? { userIds: mentionIdList }
        : undefined
      const intent = await this.client.sendText(
        this.account,
        wxid,
        text,
        key,
        mentions ? { mentions } : undefined,
      )
      // Brief readback for serverId / local message id when available.
      let latest = intent
      if (latest.state !== 'accepted' && latest.state !== 'failed' && latest.state !== 'needs_review') {
        try {
          for (let i = 0; i < 10; i++) {
            await sleep(400)
            latest = await this.client.sendByKey(this.account, key)
            if ([ 'accepted', 'failed', 'needs_review', 'cancelled' ].includes(latest.state)) break
          }
        } catch { /* keep original intent */ }
      }
      const messageId = latest.localMessageId || latest.id
      this.messageMeta.set(messageId, {
        nativeType: 1,
        serverId: latest.serverId,
      })
      return { messageId, serverId: latest.serverId }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(
        `send outcome uncertain; look up key ${key} via daemon (do not resend with a new key): ${detail}`,
      )
    }
  }

  async messageSendFile (
    wxid: string,
    bytes: Uint8Array,
    filename: string,
    mimeType?: string,
    asVoice = false,
  ): Promise<{ messageId: string; serverId: string | null }> {
    const kind = asVoice ? 'voice' : guessMediaKind(filename, mimeType)
    const key = newKey(`puppet-bridge-${kind}`)
    log.verbose('AgentWechatBridge', 'messageSendFile(%s, %s, %s) key=%s', wxid, filename, kind, key)
    try {
      const source = await this.client.upload(
        this.account,
        bytes,
        filename,
        mimeType || 'application/octet-stream',
      )
      const job = await this.client.sendMedia(this.account, {
        threadId: wxid,
        kind,
        sourceId: source.id,
        standardSourceId: null,
        thumbnailSourceId: null,
        playSeconds: null,
        durationMs: null,
      }, key)
      const waitMs = kind === 'file' || kind === 'video' ? Math.max(this.mediaWaitMs, 600_000) : this.mediaWaitMs
      const done = await this.client.waitJob(this.account, job.id, waitMs)
      if (done.state === 'needs_review') {
        throw new Error(
          `media send needs_review for key ${key} job ${done.id}; inspect before retrying with a new key`,
        )
      }
      if (done.state !== 'accepted' && done.state !== 'available') {
        throw new Error(
          `media send ended in state ${done.state}${done.reason ? ` (${done.reason})` : ''}; key ${key}`,
        )
      }
      const messageId = done.id
      this.messageMeta.set(messageId, {
        nativeType: kind === 'image' ? 3 : kind === 'voice' ? 34 : kind === 'video' ? 43 : 49,
        serverId: done.serverMessageId,
      })
      return { messageId, serverId: done.serverMessageId }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(
        `media send outcome uncertain; look up key ${key} via daemon (do not resend with a new key): ${detail}`,
      )
    }
  }

  async messageSendUrl (
    wxid: string,
    urlLink: PUPPET.payloads.UrlLink,
  ): Promise<any> {
    const key = newKey('puppet-bridge-share')
    try {
      const intent = await this.client.sendShare(this.account, {
        kind: 'share',
        threadId: wxid,
        title: urlLink.title || urlLink.url,
        url: urlLink.url,
        ...(urlLink.description ? { description: urlLink.description } : {}),
        ...(urlLink.thumbnailUrl ? { thumbnailUrl: urlLink.thumbnailUrl } : {}),
      }, key)
      const messageId = intent.localMessageId || intent.id
      this.messageMeta.set(messageId, { nativeType: 49, serverId: intent.serverId, appMessageType: 5 })
      return { messageId, serverId: intent.serverId }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(
        `share send outcome uncertain; look up key ${key} via daemon (do not resend with a new key): ${detail}`,
      )
    }
  }

  async messageRecall (messageId: string): Promise<boolean> {
    const meta = this.messageMeta.get(messageId)
    if (!meta?.serverId) {
      log.error('AgentWechatBridge', 'messageRecall: no serverId for %s', messageId)
      return false
    }
    const key = newKey('puppet-bridge-recall')
    try {
      await this.client.recallMessage(this.account, messageId, meta.serverId, key)
      return true
    } catch (error) {
      log.error(
        'AgentWechatBridge',
        'messageRecall failed: %s',
        error instanceof Error ? error.message : String(error),
      )
      return false
    }
  }

  async downloadMessageMedia (
    messageId: string,
    quality: 'best' | 'original' | 'thumbnail' | 'normal' = 'best',
  ): Promise<{ bytes: Uint8Array; filename: string; contentType: string }> {
    let assets = (await this.client.mediaAssets(this.account, messageId)).items
    let asset = pickAsset(assets, quality)
    if (!asset) {
      throw new Error(`no media asset for message ${messageId}`)
    }

    if (asset.state !== 'available') {
      const job = await this.client.transferMedia(this.account, messageId, quality, asset.id)
      const done = await this.client.waitJob(
        this.account,
        job.id,
        Math.max(this.mediaWaitMs, 600_000),
      )
      if (done.state !== 'available' && done.state !== 'accepted') {
        throw new Error(
          `media download ended in state ${done.state}${done.reason ? ` (${done.reason})` : ''}`,
        )
      }
      assets = (await this.client.mediaAssets(this.account, messageId)).items
      asset = pickAsset(assets, quality) || asset
    }

    if (asset.state !== 'available') {
      throw new Error(`media asset ${asset.id} is ${asset.state}`)
    }

    const content = await this.client.mediaContent(this.account, asset.id)
    return {
      bytes: content.bytes,
      contentType: content.contentType,
      filename: asset.filename || `${messageId}.bin`,
    }
  }

  async roomCreate (contactIdList: string[], topic?: string): Promise<string> {
    const key = newKey('puppet-bridge-group-create')
    const op = await this.client.createGroup(this.account, contactIdList, topic, key)
    const result = op.result as { groupId?: string; roomId?: string } | undefined
    const groupId = result?.groupId || result?.roomId
    if (typeof groupId === 'string' && groupId) return groupId
    // Fall back to operation inspection
    try {
      const latest = await this.client.operation(this.account, op.id)
      const r = latest.result as { groupId?: string; roomId?: string } | undefined
      if (typeof r?.groupId === 'string') return r.groupId
      if (typeof r?.roomId === 'string') return r.roomId
    } catch { /* ignore */ }
    throw new Error(`group create did not return a room id (operation ${op.id}, key ${key})`)
  }

  async roomAdd (roomId: string, contactId: string): Promise<void> {
    await this.client.addGroupMembers(this.account, roomId, [ contactId ], newKey('puppet-bridge-group-add'))
  }

  async roomDel (roomId: string, contactId: string): Promise<void> {
    await this.client.removeGroupMembers(this.account, roomId, [ contactId ], newKey('puppet-bridge-group-del'))
  }

  async roomQuit (roomId: string): Promise<void> {
    await this.client.leaveGroup(this.account, roomId, newKey('puppet-bridge-group-leave'))
  }

  async roomTopicSet (roomId: string, topic: string): Promise<void> {
    await this.client.renameGroup(this.account, roomId, topic, newKey('puppet-bridge-group-rename'))
  }

  async roomAnnounceClear (roomId: string): Promise<void> {
    await this.client.clearGroupAnnouncement(this.account, roomId, newKey('puppet-bridge-group-announce'))
  }

  async contactAliasSet (contactId: string, alias: string | null): Promise<void> {
    const contact = await this.client.contact(this.account, contactId)
    if (!contact.privacyVersion) {
      throw new Error(`contact ${contactId} has no privacyVersion; refresh the contact first`)
    }
    await this.client.updateContactRemark(
      this.account,
      contactId,
      alias,
      contact.privacyVersion,
      newKey('puppet-bridge-remark'),
    )
  }


  // --- BridgeInterface: session / callbacks ---------------------------------

  async reconnection (): Promise<void> {
    log.info('AgentWechatBridge', 'reconnection() via POST /connect')
    await this.client.connect(this.account)
    if (this.loggedIn && !this.streamAbort) {
      this.startEventStream()
    }
  }

  async checkOnline (): Promise<boolean> {
    try {
      const account = await this.client.account(this.account)
      return isAccountOnline(account)
    } catch (error) {
      log.warn(
        'AgentWechatBridge',
        'checkOnline failed: %s',
        error instanceof Error ? error.message : String(error),
      )
      return false
    }
  }

  async setCallbackHost (_host: string): Promise<void> {
    log.verbose('AgentWechatBridge', 'setCallbackHost() no-op (daemon uses SSE, not HTTP callbacks)')
  }

  async setCallback (_url: string): Promise<void> {
    log.verbose('AgentWechatBridge', 'setCallback() no-op (daemon uses SSE, not HTTP callbacks)')
  }

  /**
   * agent-wechat QR login needs the `login` token scope and an active login
   * attempt. This bridge assumes an already-connected account, so no QR is
   * available here.
   */
  async contactSelfQRCode (): Promise<string> {
    log.verbose('AgentWechatBridge', 'contactSelfQRCode() unavailable without an active login attempt')
    return ''
  }

  // --- BridgeInterface: unsupported sends ----------------------------------

  async messageSendContact (_wxid: string, _contactId: string): Promise<void> {
    throw new Error('messageSendContact (contact card) is not supported by agent-wechat')
  }

  async messageSendMiniProgram (
    _wxid: string,
    _miniProgramPayload: PUPPET.payloads.MiniProgram,
  ): Promise<void> {
    throw new Error('messageSendMiniProgram is not supported by agent-wechat')
  }

  async messageSendLocation (
    _wxid: string,
    _locationPayload: PUPPET.payloads.Location,
  ): Promise<void> {
    throw new Error('messageSendLocation is not supported by agent-wechat')
  }

  /**
   * Re-send a previously seen message by type. Relies on messageMeta /
   * downloadMessageMedia for media; text/URL need the caller to supply
   * cached payload text via messageForwardFromPayload when available.
   */
  async messageForward (
    wxid: string,
    messageId: string,
    messageType: PUPPET.types.Message,
  ): Promise<any> {
    log.verbose('AgentWechatBridge', 'messageForward(%s, %s, %s)', wxid, messageId, messageType)
    if ([
      PUPPET.types.Message.Image,
      PUPPET.types.Message.Attachment,
      PUPPET.types.Message.Video,
      PUPPET.types.Message.Audio,
    ].includes(messageType)) {
      const file = await this.downloadMessageMedia(messageId, 'best')
      const asVoice = messageType === PUPPET.types.Message.Audio
      return this.messageSendFile(wxid, file.bytes, file.filename, file.contentType, asVoice)
    }
    throw new Error(
      `messageForward: type ${messageType} needs cached text/URL payload; use puppet-layer forward for text/url`,
    )
  }

  async messageSendImage (
    wxid: string,
    bytes: Uint8Array,
    filename: string,
    mimeType?: string,
  ): Promise<{ messageId: string; serverId: string | null }> {
    return this.messageSendFile(wxid, bytes, filename, mimeType || 'image/jpeg', false)
  }

  async messageSendVoice (
    wxid: string,
    bytes: Uint8Array,
    filename: string,
    mimeType?: string,
  ): Promise<{ messageId: string; serverId: string | null }> {
    return this.messageSendFile(wxid, bytes, filename, mimeType || 'audio/silk', true)
  }

  async messageSendVideo (
    wxid: string,
    bytes: Uint8Array,
    filename: string,
    mimeType?: string,
  ): Promise<{ messageId: string; serverId: string | null }> {
    return this.messageSendFile(wxid, bytes, filename, mimeType || 'video/mp4', false)
  }

  // --- Lookups / refresh ---------------------------------------------------

  async getContact (contactId: string): Promise<PUPPET.payloads.Contact> {
    const contact = await this.client.contact(this.account, contactId)
    return this.toContactPayload(contact)
  }

  async getRoom (roomId: string): Promise<PUPPET.payloads.Room> {
    const group = await this.client.group(this.account, roomId)
    const members = await this.loadRoomMembersSafe(roomId)
    return this.toRoomPayload(group, members)
  }

  async getMessage (messageId: string): Promise<PUPPET.payloads.Message> {
    const stored = await this.client.message(this.account, messageId)
    this.messageMeta.set(stored.id, {
      appMessageType: stored.appMessageType,
      nativeType: stored.type,
      serverId: stored.serverId,
    })
    return this.toMessagePayload(stored)
  }

  async refreshContact (contactId: string): Promise<PUPPET.payloads.Contact> {
    await this.client.refreshContact(this.account, contactId)
    return this.getContact(contactId)
  }

  async refreshRoom (roomId: string): Promise<PUPPET.payloads.Room> {
    await this.client.refreshGroup(this.account, roomId)
    await this.client.refreshGroupMembers(this.account, roomId).catch(() => undefined)
    return this.getRoom(roomId)
  }

  async syncContacts (): Promise<NativeOperation> {
    return this.client.syncContacts(this.account)
  }

  async syncGroups (): Promise<NativeOperation> {
    return this.client.syncGroups(this.account)
  }

  // --- Avatars -------------------------------------------------------------

  async contactAvatarGet (contactId: string, refresh = false): Promise<{ bytes: Uint8Array; contentType: string; filename: string }> {
    if (refresh) {
      await this.client.refreshAvatar(this.account, contactId).catch(() => undefined)
    }
    try {
      const avatar = await this.client.avatar(this.account, contactId)
      const ext = avatar.contentType.includes('png') ? 'png' : 'jpg'
      return { bytes: avatar.bytes, contentType: avatar.contentType, filename: `${contactId}.${ext}` }
    } catch (error) {
      if (!refresh) {
        await this.client.refreshAvatar(this.account, contactId)
        const avatar = await this.client.avatar(this.account, contactId)
        const ext = avatar.contentType.includes('png') ? 'png' : 'jpg'
        return { bytes: avatar.bytes, contentType: avatar.contentType, filename: `${contactId}.${ext}` }
      }
      throw error
    }
  }

  async roomAvatarGet (roomId: string, refresh = false): Promise<{ bytes: Uint8Array; contentType: string; filename: string }> {
    if (refresh) {
      await this.client.refreshAvatar(this.account, roomId).catch(() => undefined)
    }
    const avatar = await this.client.avatar(this.account, roomId)
    const ext = avatar.contentType.includes('png') ? 'png' : 'jpg'
    return { bytes: avatar.bytes, contentType: avatar.contentType, filename: `${roomId}.${ext}` }
  }

  // --- Room extras ---------------------------------------------------------

  async roomAnnounceGet (roomId: string): Promise<string> {
    const group = await this.client.group(this.account, roomId)
    return group.announcement || ''
  }

  async roomMyNameSet (roomId: string, displayName: string): Promise<void> {
    await this.client.setMyGroupName(
      this.account,
      roomId,
      displayName,
      newKey('puppet-bridge-my-name'),
    )
  }

  async roomMyNameGet (roomId: string): Promise<string> {
    const group = await this.client.group(this.account, roomId)
    return group.myDisplayName || ''
  }

  // --- Conversation read / mute / pin --------------------------------------

  async conversationReadMark (threadId: string): Promise<void> {
    const thread = await this.client.thread(this.account, threadId)
    await this.client.markRead(this.account, threadId, thread.readStateVersion)
  }

  async conversationMuteSet (threadId: string, muted: boolean): Promise<void> {
    await this.client.setThreadMuted(
      this.account,
      threadId,
      muted,
      newKey('puppet-bridge-mute'),
    )
  }

  async conversationPinSet (threadId: string, pinned: boolean): Promise<void> {
    await this.client.setThreadPinned(
      this.account,
      threadId,
      pinned,
      newKey('puppet-bridge-pin'),
    )
  }

  // --- Friendship / contact requests ---------------------------------------

  async friendshipSearchWeixin (weixin: string): Promise<string | null> {
    const query = weixin.trim()
    if (!query) return null
    const result = await this.client.searchContacts(this.account, query)
    if (result.recipientRef) {
      this.friendshipRefs.set(query, {
        expiresAt: result.expiresAt * 1000,
        recipientRef: result.recipientRef,
      })
      if (result.contactId) {
        this.friendshipRefs.set(result.contactId, {
          expiresAt: result.expiresAt * 1000,
          recipientRef: result.recipientRef,
        })
      }
    }
    if (result.contactId) return result.contactId
    // Synthetic id so Wechaty can call friendshipAdd(contactId, hello)
    if (result.recipientRef) {
      const synthetic = `search:${query}`
      this.friendshipRefs.set(synthetic, {
        expiresAt: result.expiresAt * 1000,
        recipientRef: result.recipientRef,
      })
      return synthetic
    }
    return null
  }

  async friendshipAdd (contactId: string, hello: string): Promise<void> {
    let ref = this.friendshipRefs.get(contactId)
    if (!ref || ref.expiresAt < Date.now()) {
      const searchId = contactId.startsWith('search:') ? contactId.slice('search:'.length) : contactId
      const result = await this.client.searchContacts(this.account, searchId)
      if (!result.recipientRef) {
        throw new Error(
          `friendshipAdd: no recipientRef for ${contactId}; search did not return sendable verification material`,
        )
      }
      ref = { expiresAt: result.expiresAt * 1000, recipientRef: result.recipientRef }
      this.friendshipRefs.set(contactId, ref)
    }
    await this.client.sendContactRequest(
      this.account,
      ref.recipientRef,
      hello,
      newKey('puppet-bridge-friend-add'),
    )
  }

  async friendshipAccept (friendshipId: string): Promise<void> {
    const request = await this.client.contactRequest(this.account, friendshipId)
    if (!request.version) {
      throw new Error(`friendshipAccept: contact-request ${friendshipId} has no version`)
    }
    await this.client.acceptContactRequest(
      this.account,
      friendshipId,
      request.version,
      newKey('puppet-bridge-friend-accept'),
    )
  }

  async loadFriendshipList (): Promise<PUPPET.payloads.Friendship[]> {
    const list: PUPPET.payloads.Friendship[] = []
    let cursor: string | undefined
    for (let page = 0; page < 50; page++) {
      const result = await this.client.contactRequests(this.account, { cursor, limit: 100 })
      for (const item of result.items) {
        if (!item || typeof item !== 'object' || !item.id || (item as { deleted?: boolean }).deleted) continue
        // Keep outgoing history; for incoming only surface actionable requests.
        if (item.direction !== 'outgoing' && item.actionable === false) continue
        const payload = this.toFriendshipPayload(item)
        this.friendshipStore.set(payload.id, payload)
        list.push(payload)
      }
      if (!result.nextCursor) break
      cursor = result.nextCursor
    }
    return list
  }

  async getFriendship (friendshipId: string): Promise<PUPPET.payloads.Friendship> {
    const cached = this.friendshipStore.get(friendshipId)
    if (cached) return cached
    const request = await this.client.contactRequest(this.account, friendshipId)
    const payload = this.toFriendshipPayload(request)
    this.friendshipStore.set(payload.id, payload)
    return payload
  }

  private async loadRoomMembersSafe (roomId: string): Promise<NativeGroupMember[]> {
    const members: NativeGroupMember[] = []
    try {
      let cursor: string | undefined
      for (let page = 0; page < 50; page++) {
        const result = await this.client.groupMembers(this.account, roomId, { cursor, limit: 100 })
        for (const item of result.items) {
          if (item.id) members.push(item)
        }
        if (!result.nextCursor) break
        cursor = result.nextCursor
      }
    } catch (error) {
      log.warn(
        'AgentWechatBridge',
        'loadRoomMembersSafe(%s) failed: %s',
        roomId,
        error instanceof Error ? error.message : String(error),
      )
    }
    return members
  }

  private startEventStream (): void {
    this.streamAbort?.abort()
    const abort = new AbortController()
    this.streamAbort = abort
    this.streamLoop = this.runEventStream(abort.signal)
  }

  /* eslint-disable @typescript-eslint/no-unnecessary-condition -- AbortSignal.aborted is mutable */
  private async runEventStream (signal: AbortSignal): Promise<void> {
    let backoffMs = 250
    while (this.loggedIn) {
      if (signal.aborted) return
      try {
        log.info('AgentWechatBridge', 'SSE watch starting (newest=true)')
        for await (const event of this.client.watch(this.account, signal, { newest: true })) {
          backoffMs = 250
          await this.handleEvent(event)
        }
        log.warn('AgentWechatBridge', 'SSE watch ended; reconnecting')
      } catch (error) {
        if (signal.aborted) return
        const message = error instanceof Error ? error.message : String(error)
        log.error('AgentWechatBridge', 'SSE watch error: %s', message)
        this.emit('error', error)
        if (error instanceof AgentWechatApiError && (error.status === 401 || error.status === 403)) {
          this.loggedIn = false
          this.emit('logout')
          return
        }
      }
      try {
        await sleep(backoffMs, signal)
      } catch {
        return
      }
      backoffMs = Math.min(backoffMs * 2, 30_000)
    }
  }
  /* eslint-enable @typescript-eslint/no-unnecessary-condition */

  private async handleEvent (event: { cursor: string; kind: string; data: Record<string, unknown>; createdAt: string }): Promise<void> {
    try {
      if (event.kind === 'message.committed') {
        await this.handleCommittedMessage(event)
      } else if (event.kind === 'message.recalled') {
        const messageId = event.data['messageId']
        if (typeof messageId === 'string') {
          this.emit('message-recalled', messageId)
        }
      }
      await this.client.ack(this.account, this.consumerName, event.cursor).catch(() => undefined)
    } catch (error) {
      log.error(
        'AgentWechatBridge',
        'handleEvent(%s) failed: %s',
        event.kind,
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  private async handleCommittedMessage (event: { data: Record<string, unknown> }): Promise<void> {
    const messageId = event.data['messageId']
    if (typeof messageId !== 'string' || !messageId) return

    const origin = typeof event.data['origin'] === 'string' ? event.data['origin'] : 'unknown'
    const directionHint = typeof event.data['direction'] === 'string' ? event.data['direction'] : undefined
    if (origin !== 'live') return
    if (directionHint && directionHint !== 'incoming') return

    const stored = await this.client.message(this.account, messageId)
    if (stored.direction !== 'incoming') return
    if (stored.senderId && stored.senderId === this.selfId) return

    this.messageMeta.set(stored.id, {
      appMessageType: stored.appMessageType,
      nativeType: stored.type,
      serverId: stored.serverId,
    })

    const payload = this.toMessagePayload(stored)
    this.emit('message', payload)
  }

  private toMessagePayload (message: NativeMessage): PUPPET.payloads.Message {
    const roomId = isGroupId(message.threadId) ? message.threadId : ''
    const talkerId = message.senderId
      || (roomId ? '' : message.threadId)
      || 'unknown'
    const listenerId = roomId ? '' : this.selfId
    const mentionIdList = message.mentions?.userIds?.filter((id): id is string => typeof id === 'string') ?? []
    if (message.mentions?.self === true && !mentionIdList.includes(this.selfId)) {
      mentionIdList.push(this.selfId)
    }

    let type = PUPPET.types.Message.Unknown
    let text = message.body ?? ''
    if (message.type === 1) {
      type = PUPPET.types.Message.Text
    } else if (message.type === 3) {
      type = PUPPET.types.Message.Image
    } else if (message.type === 34) {
      type = PUPPET.types.Message.Audio
    } else if (message.type === 43) {
      type = PUPPET.types.Message.Video
    } else if (message.type === 47) {
      type = PUPPET.types.Message.Emoticon
    } else if (message.type === 48) {
      type = PUPPET.types.Message.Location
      if (message.location) text = JSON.stringify(message.location)
    } else if (message.type === 49) {
      if (message.appMessageType === 5 && message.link) {
        type = PUPPET.types.Message.Url
        text = JSON.stringify(message.link)
      } else if (message.appMessageType === 6) {
        type = PUPPET.types.Message.Attachment
      } else {
        type = PUPPET.types.Message.Attachment
      }
    }

    const timestamp = message.createdAt ? Date.parse(message.createdAt) : Date.now()

    return {
      id: message.id,
      listenerId,
      mentionIdList,
      roomId,
      talkerId,
      text,
      timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
      type,
    }
  }

  private toContactPayload (contact: NativeContact): PUPPET.payloads.Contact {
    return {
      alias: contact.remark || contact.alias || '',
      avatar: '',
      friend: contact.relation === 'friend',
      gender: PUPPET.types.ContactGender.Unknown,
      id: contact.id,
      name: contact.displayName || contact.nickname || contact.username || contact.id,
      phone: [],
      type: PUPPET.types.Contact.Individual,
      weixin: contact.alias || undefined,
    }
  }

  private toContactPayloadFromMember (member: NativeGroupMember): PUPPET.payloads.Contact {
    return {
      alias: '',
      avatar: '',
      friend: false,
      gender: PUPPET.types.ContactGender.Unknown,
      id: member.id,
      name: member.displayName || member.roomDisplayName || member.nickname || member.username || member.id,
      phone: [],
      type: PUPPET.types.Contact.Individual,
    }
  }

  private toFriendshipPayload (request: NativeContactRequest): PUPPET.payloads.Friendship {
    const hello = typeof request.message === 'string' ? request.message : ''
    const timestamp = typeof request.updatedAt === 'number'
      ? request.updatedAt * 1000
      : Date.now()
    if (request.direction === 'outgoing') {
      return {
        contactId: request.peerId,
        hello,
        id: request.id,
        timestamp,
        type: PUPPET.types.Friendship.Confirm,
      }
    }
    return {
      contactId: request.peerId,
      hello,
      id: request.id,
      ticket: request.version || request.id,
      timestamp,
      type: PUPPET.types.Friendship.Receive,
    }
  }

  private toRoomPayload (group: NativeGroup, members: NativeGroupMember[]): PUPPET.payloads.Room {
    return {
      adminIdList: group.administratorIds ?? [],
      avatar: '',
      external: false,
      id: group.id,
      memberIdList: members.map(member => member.id),
      ownerId: group.ownerId || '',
      topic: group.displayName || group.name || group.remark || group.id,
    }
  }

}

function pickAsset (assets: MediaAsset[], quality: string): MediaAsset | undefined {
  if (assets.length === 0) return undefined
  const preferred = assets.find(a => a.variant === quality && a.state === 'available')
    || assets.find(a => a.state === 'available')
    || assets.find(a => a.variant === quality)
    || assets[0]
  return preferred
}

function sleep (ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error('aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export { Bridge }
export type { NativeOperation }
export default Bridge
