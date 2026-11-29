/**
 * Raw Agent Bridge smoke test (no Wechaty): login, list contacts/rooms, listen for messages.
 *
 * Environment: AGENT_WECHAT_URL, AGENT_WECHAT_TOKEN, AGENT_WECHAT_ACCOUNT
 */

import { Bridge } from '../src/agents/agent-wechat/mod.js'

import 'dotenv/config.js'

async function main () {
  const baseUrl = process.env['AGENT_WECHAT_URL'] || 'http://127.0.0.1:6174'
  const token = process.env['AGENT_WECHAT_TOKEN'] || ''
  const account = process.env['AGENT_WECHAT_ACCOUNT'] || ''

  if (!token || !account) {
    console.error('Set AGENT_WECHAT_TOKEN and AGENT_WECHAT_ACCOUNT')
    process.exit(1)
  }

  const bridge = new Bridge({ account, baseUrl, token })

  bridge.on('login', self => {
    console.log('login', self)
  })
  bridge.on('ready', () => {
    console.log('ready')
  })
  bridge.on('message', payload => {
    console.log('message', JSON.stringify(payload, null, 2))
  })
  bridge.on('error', error => {
    console.error('error', error)
  })
  bridge.on('logout', () => {
    console.log('logout')
  })

  await bridge.login()

  const contacts = await bridge.loadContactList()
  console.log('contacts', Object.keys(contacts.contactList).length)

  const rooms = await bridge.loadRoomList()
  console.log('rooms', Object.keys(rooms.roomList).length)

  console.log('listening for live messages (Ctrl+C to stop)…')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
