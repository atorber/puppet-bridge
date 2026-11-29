/**
 * Wechaty bot using the agent-wechat daemon via PuppetAgentWechat.
 *
 * Prerequisites:
 *   1. wx serve is running (default http://127.0.0.1:6174)
 *   2. An account is connected / logged in
 *   3. A token with read + send + media scopes exists
 *
 * Environment:
 *   AGENT_WECHAT_URL       Daemon origin (default http://127.0.0.1:6174)
 *   AGENT_WECHAT_TOKEN     Bearer token (required)
 *   AGENT_WECHAT_ACCOUNT   Daemon account id (required)
 */

import {
  Contact,
  Message,
  WechatyBuilder,
  log,
  types,
} from 'wechaty'
import { FileBox } from 'file-box'

import { PuppetAgentWechat as PuppetBridge } from '../src/mod.js'

import 'dotenv/config.js'

const baseUrl = process.env['AGENT_WECHAT_URL'] || 'http://127.0.0.1:6174'
const token = process.env['AGENT_WECHAT_TOKEN'] || ''
const account = process.env['AGENT_WECHAT_ACCOUNT'] || ''

if (!token || !account) {
  console.error('Set AGENT_WECHAT_TOKEN and AGENT_WECHAT_ACCOUNT before starting.')
  process.exit(1)
}

const puppet = new PuppetBridge({
  account,
  baseUrl,
  token,
})

const bot = WechatyBuilder.build({
  name: 'agent-wechat-bridge-bot',
  puppet,
})

async function onLogin (user: Contact) {
  log.info('onLogin', `${user} id=${user.id}`)
}

async function onMessage (msg: Message) {
  log.info('onMessage', msg.toString())
  const room = msg.room()
  if (room) {
    log.info('room', await room.topic(), room.id)
  }

  if (msg.text() === 'ding') {
    const reply = await msg.say(`${new Date().toLocaleString()} dong`)
    log.info('reply', reply)
  }

  if (msg.text() === 'jpg') {
    const fileBox = FileBox.fromUrl(
      'https://bce.bdstatic.com/doc/IOTSTACK/IoTPlatform/0-0-1_abfce11.png',
    )
    await msg.say(fileBox)
  }

  // Download inbound media attachments
  if ([
    types.Message.Image,
    types.Message.Attachment,
    types.Message.Video,
    types.Message.Audio,
  ].includes(msg.type())) {
    try {
      const file = await msg.toFileBox()
      log.info('inbound media', file.name, file.size)
    } catch (error) {
      log.error('media download failed', error)
    }
  }
}

bot.on('login', onLogin)
bot.on('message', onMessage)
bot.on('error', error => log.error('bot error', error))

bot.start()
  .then(() => log.info('bot started (agent-wechat)'))
  .catch(error => {
    log.error('bot start failed', error)
    process.exit(1)
  })
