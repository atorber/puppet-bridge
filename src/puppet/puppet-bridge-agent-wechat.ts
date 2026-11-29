/* eslint-disable sort-keys */
/**
 * Wechaty Puppet backed by a running agent-wechat daemon (HTTP API v1 + SSE).
 *
 * Supported: text (+ @mentions), image/file/video/voice send & download,
 * URL card send, message recall, contact/room lists, room create/add/del/quit/rename,
 * contact remark/avatar, room announce get/clear, friendship search/add/accept,
 * conversation read-mark. MiniProgram / location / contact-card send and tags remain unsupported.
 * (Mute/pin and room my-name live on the Bridge; Wechaty has no matching puppet APIs.)
 */

import * as PUPPET from 'wechaty-puppet'
import { log } from 'wechaty-puppet'
import { FileBox, type FileBoxInterface } from 'file-box'

import {
  CHATIE_OFFICIAL_ACCOUNT_QRCODE,
  qrCodeForChatie,
  VERSION,
} from '../config.js'

import {
  Bridge,
  type AgentWechatBridgeOptions,
} from '../agents/agent-wechat/mod.js'

export type PuppetBridgeOptions = PUPPET.PuppetOptions & AgentWechatBridgeOptions

class PuppetBridge extends PUPPET.Puppet {

  static override readonly VERSION = VERSION

  private messageStore: { [k: string]: PUPPET.payloads.Message }
  private roomStore: { [k: string]: PUPPET.payloads.Room }
  private contactStore: { [k: string]: PUPPET.payloads.Contact }
  private scanEventData?: PUPPET.payloads.EventScan
  private selfInfo: PUPPET.payloads.Contact
  private bridge: Bridge

  constructor (
    public override options: PuppetBridgeOptions,
  ) {
    const missing: string[] = []
    if (!options.baseUrl.trim()) missing.push('baseUrl')
    if (!options.token.trim()) missing.push('token')
    if (!options.account.trim()) missing.push('account')
    if (missing.length > 0) {
      throw new Error(
        `Missing required parameters: ${missing.join(', ')}. `
        + 'Set AGENT_WECHAT_URL, AGENT_WECHAT_TOKEN, AGENT_WECHAT_ACCOUNT '
        + '(or pass baseUrl / token / account).',
      )
    }

    log.info('PuppetAgentWechat', 'options %s', JSON.stringify({
      ...options,
      token: '***',
    }))
    super(options)

    this.bridge = new Bridge({
      account: options.account,
      baseUrl: options.baseUrl,
      consumerName: options.consumerName,
      mediaWaitMs: options.mediaWaitMs,
      selfId: options.selfId,
      token: options.token,
    })

    this.messageStore = {}
    this.roomStore = {}
    this.contactStore = {}
    this.selfInfo = {
      alias: '',
      avatar: '',
      friend: true,
      gender: PUPPET.types.ContactGender.Unknown,
      id: options.selfId || options.account,
      name: options.selfId || options.account,
      phone: [],
      type: PUPPET.types.Contact.Individual,
    }
    this.contactStore[this.selfInfo.id] = this.selfInfo
  }

  override version () {
    return VERSION
  }

  async onStart () {
    log.verbose('PuppetAgentWechat', 'onStart()')

    this.scanEventData = {
      qrcode: '',
      status: PUPPET.types.ScanStatus.Unknown,
    }
    this.emit('scan', this.scanEventData)

    // Avoid duplicate handlers if start() is called again after stop().
    this.bridge.removeAllListeners()
    this.bindBridgeEvents()

    await this.bridge.login()
  }

  private bindBridgeEvents (): void {
    this.bridge.on('login', (self: PUPPET.payloads.Contact) => {
      this.selfInfo = self
      this.contactStore[self.id] = self
      this.onLogin().catch(e => {
        log.error('PuppetAgentWechat', 'onLogin fail: %s', e)
      })
    })

    this.bridge.on('ready', () => {
      this.onAgentReady().catch(e => {
        log.error('PuppetAgentWechat', 'onAgentReady fail: %s', e)
      })
    })

    this.bridge.on('logout', () => {
      void this.onLogout(0).catch(e => {
        log.error('PuppetAgentWechat', 'onLogout fail: %s', e)
      })
    })

    this.bridge.on('error', e => {
      try {
        this.emit('error', { data: JSON.stringify(e as any) })
      } catch (err) {
        log.error('PuppetAgentWechat', 'emit error fail: %s', err)
      }
    })

    this.bridge.on('message', (payload: PUPPET.payloads.Message) => {
      this.onHookRecvMsg(payload)
    })

    this.bridge.on('message-recalled', (messageId: string) => {
      log.info('PuppetAgentWechat', 'message recalled: %s', messageId)
      const cached = this.messageStore[messageId]
      if (cached) {
        cached.text = ''
        cached.type = PUPPET.types.Message.Recalled
      }
      void this.messagePayloadDirty(messageId).catch(() => undefined)
    })

    this.bridge.on('contact-hint', (contact: PUPPET.payloads.Contact) => {
      if (!this.contactStore[contact.id]) {
        this.contactStore[contact.id] = contact
      }
    })
  }

  private async onAgentReady () {
    log.verbose('PuppetAgentWechat', 'onAgentReady()')
    this.emit('ready')
  }

  private async onLogin () {
    log.verbose('PuppetAgentWechat', 'onLogin()')
    if (this.isLoggedIn) {
      log.info('PuppetAgentWechat', 'already logged in')
      return
    }

    try {
      const contacts = await this.bridge.loadContactList()
      Object.assign(this.contactStore, contacts.contactList)
      this.selfInfo = this.bridge.getSelfInfo()
      this.contactStore[this.selfInfo.id] = this.selfInfo
    } catch (error) {
      log.error('PuppetAgentWechat', 'loadContactList fail: %s', error)
    }

    try {
      const rooms = await this.bridge.loadRoomList()
      Object.assign(this.roomStore, rooms.roomList)
    } catch (error) {
      log.error('PuppetAgentWechat', 'loadRoomList fail: %s', error)
    }

    let pendingFriendships: PUPPET.payloads.Friendship[] = []
    try {
      pendingFriendships = await this.bridge.loadFriendshipList()
      log.info('PuppetAgentWechat', 'cached %s contact-request(s)', pendingFriendships.length)
    } catch (error) {
      log.warn('PuppetAgentWechat', 'loadFriendshipList fail: %s', error)
    }

    await super.login(this.selfInfo.id)

    for (const friendship of pendingFriendships) {
      if (friendship.type !== PUPPET.types.Friendship.Receive) continue
      this.emit('friendship', { friendshipId: friendship.id })
    }
  }

  private async onLogout (reasonNum: number) {
    await super.logout(reasonNum ? 'Kicked by server' : 'logout')
  }

  async onStop () {
    log.verbose('PuppetAgentWechat', 'onStop()')
    try {
      if (this.isLoggedIn) {
        await this.bridge.logout()
        await this.logout()
      } else {
        await this.bridge.logout().catch(() => undefined)
      }
    } finally {
      this.bridge.removeAllListeners()
    }
  }

  override ding (data?: string): void {
    log.silly('PuppetAgentWechat', 'ding(%s)', data || '')
    setTimeout(() => this.emit('dong', { data: data || '' }), 1000)
  }

  notSupported (name: string): void {
    log.info(`PuppetAgentWechat: ${name} is not supported yet.`)
  }

  private onHookRecvMsg (payload: PUPPET.payloads.Message) {
    log.verbose('PuppetAgentWechat', 'onHookRecvMsg id=%s type=%s talker=%s room=%s',
      payload.id, payload.type, payload.talkerId, payload.roomId || '-')

    if (!this.contactStore[payload.talkerId]) {
      this.contactStore[payload.talkerId] = {
        alias: '',
        avatar: '',
        friend: false,
        gender: PUPPET.types.ContactGender.Unknown,
        id: payload.talkerId,
        name: payload.talkerId,
        phone: [],
        type: PUPPET.types.Contact.Individual,
      }
    }

    if (payload.roomId && !this.roomStore[payload.roomId]) {
      this.roomStore[payload.roomId] = {
        adminIdList: [],
        avatar: '',
        external: false,
        id: payload.roomId,
        memberIdList: [ payload.talkerId, this.selfInfo.id ],
        ownerId: '',
        topic: payload.roomId,
      }
    }

    this.messageStore[payload.id] = payload

    if (this.isLoggedIn) {
      this.emit('message', { messageId: payload.id })
    } else {
      log.warn('PuppetAgentWechat', 'received message before login; cached only')
    }
  }

  private cacheOutgoing (
    conversationId: string,
    text: string,
    type: PUPPET.types.Message,
    messageId: string,
  ): void {
    const isGroup = conversationId.endsWith('@chatroom')
    this.messageStore[messageId] = {
      id: messageId,
      listenerId: isGroup ? '' : conversationId,
      roomId: isGroup ? conversationId : '',
      talkerId: this.selfInfo.id,
      text,
      timestamp: Date.now(),
      type,
    }
  }

  override async messageRawPayloadParser (payload: PUPPET.payloads.Message) {
    return payload
  }

  override async messageRawPayload (id: string): Promise<PUPPET.payloads.Message> {
    const cached = this.messageStore[id]
    if (cached) return cached
    try {
      const payload = await this.bridge.getMessage(id)
      this.messageStore[id] = payload
      return payload
    } catch (error) {
      throw new Error(
        `message ${id} not found: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  override async messageContact (): Promise<string> {
    this.notSupported('messageContact')
    throw new Error('messageContact is not supported by agent-wechat')
  }

  override async messageSendText (
    conversationId: string,
    text: string,
    mentionIdList?: string[],
  ): Promise<void | string> {
    log.verbose('PuppetAgentWechat', 'messageSendText(%s, %s)', conversationId, text)
    const result = await this.bridge.messageSendText(conversationId, text, mentionIdList)
    this.cacheOutgoing(conversationId, text, PUPPET.types.Message.Text, result.messageId)
    return result.messageId
  }

  override async messageSendFile (
    conversationId: string,
    file: FileBoxInterface,
  ): Promise<void | string> {
    log.verbose('PuppetAgentWechat', 'messageSendFile(%s, %s)', conversationId, file.name)
    const buffer = await file.toBuffer()
    const mime = typeof (file as any).mediaType === 'string' ? (file as any).mediaType as string : undefined
    const name = file.name || 'file.bin'
    const asVoice = Boolean((file as any).metadata?.voice)
      || (mime?.startsWith('audio/') === true && /\.(silk|amr)$/i.test(name))

    const result = await this.bridge.messageSendFile(
      conversationId,
      new Uint8Array(buffer),
      name,
      mime,
      asVoice,
    )
    let type = PUPPET.types.Message.Attachment
    if (/\.(jpe?g|png|gif|webp)$/i.test(name) || mime?.startsWith('image/')) type = PUPPET.types.Message.Image
    else if (/\.(mp4|mov)$/i.test(name) || mime?.startsWith('video/')) type = PUPPET.types.Message.Video
    else if (asVoice || mime?.startsWith('audio/')) type = PUPPET.types.Message.Audio

    this.cacheOutgoing(conversationId, name, type, result.messageId)
    return result.messageId
  }

  override async messageSendContact (): Promise<void> {
    this.notSupported('messageSendContact')
    throw new Error('messageSendContact is not supported by agent-wechat')
  }

  override async messageSendUrl (
    conversationId: string,
    urlLinkPayload: PUPPET.payloads.UrlLink,
  ): Promise<void | string> {
    log.verbose('PuppetAgentWechat', 'messageSendUrl(%s)', conversationId)
    const result = await this.bridge.messageSendUrl(conversationId, urlLinkPayload)
    this.cacheOutgoing(conversationId, JSON.stringify(urlLinkPayload), PUPPET.types.Message.Url, result.messageId)
    return result.messageId
  }

  override async messageSendMiniProgram (): Promise<void> {
    this.notSupported('messageSendMiniProgram')
    throw new Error('messageSendMiniProgram is not supported by agent-wechat')
  }

  override async messageSendLocation (): Promise<void> {
    this.notSupported('messageSendLocation')
    throw new Error('messageSendLocation is not supported by agent-wechat')
  }

  override async messageRecall (messageId: string): Promise<boolean> {
    log.verbose('PuppetAgentWechat', 'messageRecall(%s)', messageId)
    return this.bridge.messageRecall(messageId)
  }

  override async messageFile (id: string): Promise<FileBoxInterface> {
    const message = this.messageStore[id]
    log.verbose('PuppetAgentWechat', 'messageFile(%s) type=%s', id, message?.type)
    const downloaded = await this.bridge.downloadMessageMedia(id, 'best')
    return FileBox.fromBuffer(
      Buffer.from(downloaded.bytes),
      downloaded.filename,
    )
  }

  override async messageImage (
    id: string,
    type: PUPPET.types.Image,
  ): Promise<FileBoxInterface> {
    const quality = type === PUPPET.types.Image.Thumbnail ? 'thumbnail' : 'best'
    const downloaded = await this.bridge.downloadMessageMedia(id, quality)
    return FileBox.fromBuffer(
      Buffer.from(downloaded.bytes),
      downloaded.filename,
    )
  }

  override async messageUrl (messageId: string): Promise<PUPPET.payloads.UrlLink> {
    const message = this.messageStore[messageId]
    if (!message?.text) throw new Error(`messageUrl: no payload for ${messageId}`)
    try {
      const link = JSON.parse(message.text) as PUPPET.payloads.UrlLink
      if (link.url) return link
    } catch { /* fall through */ }
    throw new Error(`messageUrl: message ${messageId} is not a URL card`)
  }

  override async messageMiniProgram (): Promise<PUPPET.payloads.MiniProgram> {
    this.notSupported('messageMiniProgram')
    throw new Error('messageMiniProgram is not supported')
  }

  override async messageLocation (messageId: string): Promise<PUPPET.payloads.Location> {
    const message = this.messageStore[messageId]
    if (!message?.text) throw new Error(`messageLocation: no payload for ${messageId}`)
    try {
      const loc = JSON.parse(message.text) as PUPPET.payloads.Location
      if (typeof loc.latitude === 'number' && typeof loc.longitude === 'number') return loc
    } catch { /* fall through */ }
    throw new Error(`messageLocation: message ${messageId} is not a location`)
  }

  override async messageForward (
    conversationId: string,
    messageId: string,
  ): Promise<void | string> {
    const cur = this.messageStore[messageId]
    if (!cur) throw new Error(`messageForward: unknown message ${messageId}`)
    if (cur.type === PUPPET.types.Message.Text && cur.text) {
      return this.messageSendText(conversationId, cur.text)
    }
    if (cur.type === PUPPET.types.Message.Url && cur.text) {
      try {
        const link = JSON.parse(cur.text) as PUPPET.payloads.UrlLink
        return this.messageSendUrl(conversationId, link)
      } catch { /* fall through */ }
    }
    if ([
      PUPPET.types.Message.Image,
      PUPPET.types.Message.Attachment,
      PUPPET.types.Message.Video,
      PUPPET.types.Message.Audio,
    ].includes(cur.type)) {
      const downloaded = await this.bridge.downloadMessageMedia(messageId, 'best')
      const asVoice = cur.type === PUPPET.types.Message.Audio
      const result = await this.bridge.messageSendFile(
        conversationId,
        downloaded.bytes,
        downloaded.filename,
        downloaded.contentType,
        asVoice,
      )
      this.cacheOutgoing(conversationId, downloaded.filename, cur.type, result.messageId)
      return result.messageId
    }
    this.notSupported('messageForward')
    throw new Error(`messageForward: unsupported type ${cur.type}`)
  }

  override async contactList (): Promise<string[]> {
    return Object.keys(this.contactStore)
  }

  override async contactRawPayload (id: string): Promise<PUPPET.payloads.Contact | undefined> {
    const cached = this.contactStore[id]
    if (cached) return cached
    try {
      const contact = await this.bridge.getContact(id)
      this.contactStore[id] = contact
      return contact
    } catch {
      return undefined
    }
  }

  override async contactRawPayloadParser (payload: PUPPET.payloads.Contact) {
    return payload
  }

  override async contactSelfName (name: string): Promise<void> {
    this.notSupported('contactSelfName')
    void name
  }

  override async contactSelfQRCode (): Promise<string> {
    const qr = await this.bridge.contactSelfQRCode()
    return qr || CHATIE_OFFICIAL_ACCOUNT_QRCODE
  }

  override async contactSelfSignature (): Promise<void> {
    this.notSupported('contactSelfSignature')
  }

  override async contactAlias(contactId: string): Promise<string>
  override async contactAlias(contactId: string, alias: string | null): Promise<void>
  override async contactAlias (contactId: string, alias?: string | null): Promise<void | string> {
    if (alias === undefined) {
      const contact = await this.contactRawPayload(contactId)
      return contact?.alias || ''
    }
    await this.bridge.contactAliasSet(contactId, alias)
    const contact = this.contactStore[contactId]
    if (contact) {
      contact.alias = alias || ''
    } else {
      this.contactStore[contactId] = {
        alias: alias || '',
        avatar: '',
        friend: true,
        gender: PUPPET.types.ContactGender.Unknown,
        id: contactId,
        name: contactId,
        phone: [],
        type: PUPPET.types.Contact.Individual,
      }
    }
  }

  override async contactAvatar(contactId: string): Promise<FileBoxInterface>
  override async contactAvatar(contactId: string, file: FileBoxInterface): Promise<void>
  override async contactAvatar (
    contactId: string,
    file?: FileBoxInterface,
  ): Promise<void | FileBoxInterface> {
    if (file) {
      this.notSupported('contactAvatar set')
      throw new Error('setting a contact avatar is not supported by agent-wechat')
    }
    try {
      const avatar = await this.bridge.contactAvatarGet(contactId)
      return FileBox.fromBuffer(Buffer.from(avatar.bytes), avatar.filename)
    } catch (error) {
      log.warn(
        'PuppetAgentWechat',
        'contactAvatar(%s) failed: %s',
        contactId,
        error instanceof Error ? error.message : String(error),
      )
      return qrCodeForChatie()
    }
  }

  override async roomList (): Promise<string[]> {
    return Object.keys(this.roomStore)
  }

  override async roomRawPayload (id: string): Promise<PUPPET.payloads.Room | undefined> {
    const cached = this.roomStore[id]
    if (cached) return cached
    try {
      const room = await this.bridge.getRoom(id)
      this.roomStore[id] = room
      return room
    } catch {
      return undefined
    }
  }

  override async roomRawPayloadParser (payload: PUPPET.payloads.Room) {
    return payload
  }

  override async roomMemberList (roomId: string): Promise<string[]> {
    const cached = this.roomStore[roomId]?.memberIdList
    if (cached && cached.length > 0) return cached
    try {
      const members = await this.bridge.loadRoomMemberList(roomId)
      if (this.roomStore[roomId]) {
        this.roomStore[roomId]!.memberIdList = members
      }
      return members
    } catch {
      return []
    }
  }

  override async roomMemberRawPayload (
    roomId: string,
    contactId: string,
  ): Promise<PUPPET.payloads.RoomMember> {
    try {
      return await this.bridge.loadRoomMemberPayload(roomId, contactId)
    } catch {
      const contact = this.contactStore[contactId]
      return {
        avatar: '',
        id: contactId,
        inviterId: contactId,
        name: contact?.name || contactId,
        roomAlias: contact?.name || '',
      }
    }
  }

  override async roomMemberRawPayloadParser (
    rawPayload: PUPPET.payloads.RoomMember,
  ): Promise<PUPPET.payloads.RoomMember> {
    return rawPayload
  }

  override async roomAvatar (roomId: string): Promise<FileBoxInterface> {
    try {
      const avatar = await this.bridge.roomAvatarGet(roomId)
      return FileBox.fromBuffer(Buffer.from(avatar.bytes), avatar.filename)
    } catch (error) {
      log.warn(
        'PuppetAgentWechat',
        'roomAvatar(%s) failed: %s',
        roomId,
        error instanceof Error ? error.message : String(error),
      )
      const payload = await this.roomPayload(roomId)
      if (payload.avatar) return FileBox.fromUrl(payload.avatar)
      return qrCodeForChatie()
    }
  }

  override async roomTopic(roomId: string): Promise<string>
  override async roomTopic(roomId: string, topic: string): Promise<void>
  override async roomTopic (roomId: string, topic?: string): Promise<void | string> {
    const payload = await this.roomPayload(roomId)
    if (!topic) return payload.topic
    await this.bridge.roomTopicSet(roomId, topic)
    if (this.roomStore[roomId]) this.roomStore[roomId]!.topic = topic
  }

  override async roomAnnounce(roomId: string): Promise<string>
  override async roomAnnounce(roomId: string, text: string): Promise<void>
  override async roomAnnounce (roomId: string, text?: string): Promise<void | string> {
    if (text === '') {
      await this.bridge.roomAnnounceClear(roomId)
      return
    }
    if (text) {
      this.notSupported('roomAnnounce set')
      throw new Error('setting a group announcement is not supported; only clear (empty string) is available')
    }
    return this.bridge.roomAnnounceGet(roomId)
  }

  override async roomCreate (
    contactIdList: string[],
    topic?: string,
  ): Promise<string> {
    log.verbose('PuppetAgentWechat', 'roomCreate(%s, %s)', contactIdList.join(','), topic || '')
    const roomId = await this.bridge.roomCreate(contactIdList, topic)
    this.roomStore[roomId] = {
      adminIdList: [],
      avatar: '',
      external: false,
      id: roomId,
      memberIdList: [ ...contactIdList, this.selfInfo.id ],
      ownerId: this.selfInfo.id,
      topic: topic || roomId,
    }
    return roomId
  }

  override async roomAdd (roomId: string, contactId: string): Promise<void> {
    await this.bridge.roomAdd(roomId, contactId)
    const room = this.roomStore[roomId]
    if (room && !room.memberIdList.includes(contactId)) {
      room.memberIdList.push(contactId)
    }
  }

  override async roomDel (roomId: string, contactId: string): Promise<void> {
    await this.bridge.roomDel(roomId, contactId)
    const room = this.roomStore[roomId]
    if (room) {
      room.memberIdList = room.memberIdList.filter(id => id !== contactId)
    }
  }

  override async roomQuit (roomId: string): Promise<void> {
    await this.bridge.roomQuit(roomId)
    delete this.roomStore[roomId]
  }

  override async roomQRCode (roomId: string): Promise<string> {
    return `${roomId} (QR not available via agent-wechat)`
  }

  override async roomInvitationAccept (): Promise<void> {
    this.notSupported('roomInvitationAccept')
  }

  override async roomInvitationRawPayload (): Promise<any> {
    return {}
  }

  override async roomInvitationRawPayloadParser (rawPayload: any): Promise<PUPPET.payloads.RoomInvitation> {
    return rawPayload
  }

  override async friendshipRawPayload (id: string): Promise<PUPPET.payloads.Friendship> {
    return this.bridge.getFriendship(id)
  }

  override async friendshipRawPayloadParser (
    rawPayload: PUPPET.payloads.Friendship,
  ): Promise<PUPPET.payloads.Friendship> {
    return rawPayload
  }

  override async friendshipSearchPhone (): Promise<null> {
    // Phone lookup has not been verified on the agent-wechat search API.
    return null
  }

  override async friendshipSearchHandle (handle: string): Promise<string | null> {
    return this.friendshipSearchWeixin(handle)
  }

  override async friendshipSearchWeixin (weixin: string): Promise<string | null> {
    return this.bridge.friendshipSearchWeixin(weixin)
  }

  override async friendshipAdd (
    contactId: string,
    option?: PUPPET.types.FriendshipAddOptions | string,
  ): Promise<void> {
    let hello = ''
    if (typeof option === 'string') {
      hello = option
    } else if (option && typeof option === 'object' && typeof option.hello === 'string') {
      hello = option.hello
    }
    await this.bridge.friendshipAdd(contactId, hello)
  }

  override async friendshipAccept (friendshipId: string): Promise<void> {
    await this.bridge.friendshipAccept(friendshipId)
  }

  override async conversationReadMark (
    conversationId: string,
    hasRead = true,
  ): Promise<void | boolean> {
    if (!hasRead) {
      this.notSupported('conversationReadMark unread')
      return false
    }
    await this.bridge.conversationReadMark(conversationId)
    return true
  }

  override async tagContactAdd (): Promise<void> { this.notSupported('tagContactAdd') }
  override async tagContactRemove (): Promise<void> { this.notSupported('tagContactRemove') }
  override async tagContactDelete (): Promise<void> { this.notSupported('tagContactDelete') }
  override async tagContactList (): Promise<string[]> { return [] }

}

export { PuppetBridge }
export default PuppetBridge
