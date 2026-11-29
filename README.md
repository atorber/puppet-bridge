# Puppet Bridge

<img alt="GitHub stars badge" src="https://img.shields.io/github/stars/atorber/puppet-bridge"> <img alt="GitHub forks badge" src="https://img.shields.io/github/forks/atorber/puppet-bridge"> [![NPM](https://github.com/atorber/puppet-bridge/workflows/NPM/badge.svg)](https://github.com/atorber/puppet-bridge/actions?query=workflow%3ANPM)
[![NPM Version](https://img.shields.io/npm/v/wechaty-puppet-bridge?color=brightgreen)](https://www.npmjs.com/package/wechaty-puppet-bridge)
[![npm (tag)](https://img.shields.io/npm/v/wechaty-puppet-bridge/next.svg)](https://www.npmjs.com/package/wechaty-puppet-bridge?activeTab=versions) ![npm downloads](https://img.shields.io/npm/dm/wechaty-puppet-bridge.svg)

<!-- <img src="./docs/images/core.png" alt="chatie puppet bridge" height="350" align="bottom" /> -->

## 简介

puppet-bridge 是一个虚拟的第三方Wechaty Puppet，实际上它只是一个桥接服务，它将GitHub中开源的机器人桥接到Wechaty，是开源IM bot搬运工

如果你想方便且高效的使用免费的机器人，那么它是一个很好的选择，它不需要token同时又能使用Wechaty进行聊天机器人开发。

获取更多信息：

- 站点文档（英文 / 简体中文）：[https://atorber.github.io/puppet-bridge/](https://atorber.github.io/puppet-bridge/)（需启用 GitHub Pages 后可用）
- 语雀文档：[项目文档](https://www.yuque.com/atorber/chatflow/mean34ibdoonvox4)

本地预览文档：

```bash
npm --prefix docs install
npm run docs:dev
```

## 示例代码

|源项目|WeChat|实例代码|安装|
|--|--|--|--|
|[agent-wechat](https://github.com/atorber/agent-wechat)|native daemon (`wx serve`)|[示例代码](./examples/ripe-wechaty-agent-wechat.ts)|见下方 agent-wechat 说明|
|[Devo919/Gewechat](https://github.com/Devo919/Gewechat)|iPad协议|[示例代码](./examples/ripe-wechaty-Devo919-Gewechat.ts) |npm i wechaty-puppet-bridge@0.16.0|
|[lich0821/WeChatFerry](https://github.com/lich0821/WeChatFerry)|v3.9.10.27|[示例代码](./examples/ripe-wechaty-lich0821-WeChatFerry-3091027.ts) |npm i wechaty-puppet-bridge@0.15.0|
|[jwping/wxbot](https://github.com/jwping/wxbot)|v3.9.8.25|[示例代码](./examples/ripe-wechaty-jwping-wxbot-3090825.ts)|npm i wechaty-puppet-bridge@0.15.0|
|[ttttupup/wxhelper](https://github.com/ttttupup/wxhelper/tree/dev-3.9.2.23)|v3.9.2.23|[示例代码](./examples/ripe-wechaty-ttttupup-wxhelper-3090223.ts)<br> (【以管理员身份运行】WeChat客户端)|npm i wechaty-puppet-bridge@0.15.0|
|[ttttupup/wxhelper](https://github.com/ttttupup/wxhelper/tree/dev-3.9.5.81)|v3.9.5.81|[示例代码](./examples/ripe-wechaty-ttttupup-wxhelper-3090581.ts)<br>(【以管理员身份运行】WeChat客户端)|npm i wechaty-puppet-bridge@0.15.0|
|[ttttupup/wxhelper](https://github.com/ttttupup/wxhelper/tree/dev-3.9.8.25)|v3.9.8.25|[示例代码](./examples/ripe-wechaty-atorber-fused-3090825.ts)<br>(【以管理员身份运行】WeChat客户端)|npm i wechaty-puppet-bridge@0.15.0|
|[ttttupup/wxhelper](https://github.com/ttttupup/wxhelper/tree/dev-3.9.10.19)|v3.9.10.19|[示例代码](./examples/ripe-bridge-ttttupup-wxhelper-3091019.ts)<br>(【以管理员身份运行】WeChat客户端)|npm i wechaty-puppet-bridge@0.15.0|

## 使用NPM包

puppet-bridge 已经在[npmjs.com](https://www.npmjs.com/package/wechaty-puppet-bridge)上发布了安装包，Wechaty用户可以直接安装使用

```shell
npm i wechaty-puppet-bridge@0.16.0
```

## 机器人支持

1. Wechat-bot 馈人玫瑰之手，历久犹有余香 [cixingguangming55555/wechat-bot](https://github.com/cixingguangming55555/wechat-bot)

2. wxbot - 聊天机器人 [jwping/wxbot](https://github.com/jwping/wxbot)

3. wxhelper - PC端微信逆向学习 [ttttupup/wxhelper](https://github.com/ttttupup/wxhelper)

4. WeChatFerry - 一个玩微信的工具 [lich0821/WeChatFerry](https://github.com/lich0821/WeChatFerry)

5. Gewechat -  Gewechat🤖，个人微信免费开源框架 [Devo919/Gewechat](https://github.com/Devo919/Gewechat)

6. agent-wechat - 独立 native daemon（HTTP `/v1` + SSE）[atorber/agent-wechat](https://github.com/atorber/agent-wechat)

### agent-wechat（`PuppetAgentWechat`）

对接已运行的 `wx serve`，不内嵌登录/扫码（账号需已在 daemon 侧登录）。

**已支持：** 文本收发（含群 @）、图片/文件/视频/语音收发、URL 卡片发送、消息撤回与媒体转发、联系人/群列表与刷新、建群/拉人/踢人/退群/改群名、联系人备注与头像、群公告读取/清空、群内昵称、好友搜索/申请/接受、会话已读/免打扰/置顶、断线重连（`POST /connect`）。

**暂不支持：** 扫码登录（需 daemon 侧已登录）、小程序/位置/名片发送、设置非空群公告、标签、修改自己昵称/签名。

令牌建议 scopes：`read` + `send` + `media`（群编辑与好友申请再加 `admin`）。

**如何拿到三个环境变量：**

```bash
# 1) URL：本机默认监听（改过 listen / 走反代则换成对应 origin，不要带 /v1）
export AGENT_WECHAT_URL=http://127.0.0.1:6174
wx status --json   # 确认 daemon 在跑；dataDir 也在这里

# 2) ACCOUNT：选 connection 为 online 的 id
wx accounts list --json
export AGENT_WECHAT_ACCOUNT=<account-id>

# 3) TOKEN：创建限定权限的令牌（创建时只打印一次）；或读 <dataDir>/api-token
wx tokens create puppet-bridge \
  --accounts "$AGENT_WECHAT_ACCOUNT" \
  --scopes read --scopes send --scopes media --json
export AGENT_WECHAT_TOKEN=<token 字段>
```

更完整的说明见文档：[对接 daemon · 如何获取这些值](https://atorber.github.io/puppet-bridge/zh-cn/agent-wechat/#如何获取这些值)。

```bash
# 终端 1：启动 daemon 并确保账号已登录
wx serve

# 终端 2：跑 Wechaty 示例（环境变量按上面设置好）
npm run start:ripe:agent-wechat:info
```

```typescript
import { WechatyBuilder } from 'wechaty'
import { PuppetAgentWechat } from 'wechaty-puppet-bridge'

const puppet = new PuppetAgentWechat({
  baseUrl: process.env.AGENT_WECHAT_URL || 'http://127.0.0.1:6174',
  token: process.env.AGENT_WECHAT_TOKEN!,
  account: process.env.AGENT_WECHAT_ACCOUNT!,
})
const bot = WechatyBuilder.build({ puppet })
bot.on('message', msg => {
  if (msg.text() === 'ding') void msg.say('dong')
})
await bot.start()
```

## 功能清单

puppet-bridge可以连接所有的通过ws、http、mqtt开放IM访问的聊天机器人。最新功能清单查看 [功能清单](https://www.yuque.com/atorber/chatflow/imovlh1l8ypxmd9n#eTg6)

## API接口

Puppet Bridge是对开源bot项目的API封装，并不会对原生的API进行修改，因此你依然可以使用底层bot的原生API进行开发 [原生API使用说明](https://www.yuque.com/atorber/chatflow/wo5wzr75qdzs1t7p)

## 更新日志

### v0.15.0

- 支持lich0821/WeChatFerry

[查看更多版本记录](https://www.yuque.com/atorber/chatflow/hyy64kf0a0iguy68)

## 推荐

1. [wechatferry/wechatferry](https://github.com/wechatferry/wechatferry)项目完整的实现了[lich0821/WeChatFerry](https://github.com/lich0821/WeChatFerry)，并且作者制作了一个非常精美丰富的使用文档[https://wcferry.netlify.app/](https://wcferry.netlify.app/)

```javascript
import { WechatferryPuppet } from '@wechatferry/puppet'
import { WechatyBuilder } from 'wechaty'

const puppet = new WechatferryPuppet()
const bot = WechatyBuilder.build({ puppet })

bot.on('message', (msg) => {
  msg.text() === 'ding' && msg.say('dong')
})
  .start()
```
