import { defineConfig } from 'astro/config'
import starlight from '@astrojs/starlight'

import { locales } from './locales.mjs'

const base = '/puppet-bridge'
const site = 'https://atorber.github.io'

export default defineConfig({
  site,
  base,
  integrations: [
    starlight({
      title: 'puppet-bridge',
      description: 'Bridge open-source WeChat bots into Wechaty as puppets.',
      defaultLocale: 'root',
      locales,
      customCss: [ './src/styles/custom.css' ],
      social: {
        github: 'https://github.com/atorber/puppet-bridge',
      },
      sidebar: [
        {
          label: 'Start',
          translations: { 'zh-CN': '开始' },
          items: [
            {
              label: 'Getting started',
              translations: { 'zh-CN': '快速开始' },
              slug: 'getting-started',
            },
            {
              label: 'Architecture',
              translations: { 'zh-CN': '架构' },
              slug: 'architecture',
            },
          ],
        },
        {
          label: 'Backends',
          translations: { 'zh-CN': '后端对接' },
          items: [
            {
              label: 'Overview',
              translations: { 'zh-CN': '后端一览' },
              slug: 'backends/overview',
            },
            {
              label: 'agent-wechat',
              translations: { 'zh-CN': 'agent-wechat' },
              slug: 'backends/agent-wechat',
            },
            {
              label: 'Gewechat',
              translations: { 'zh-CN': 'Gewechat' },
              slug: 'backends/gewechat',
            },
            {
              label: 'WeChatFerry',
              translations: { 'zh-CN': 'WeChatFerry' },
              slug: 'backends/wechatferry',
            },
          ],
        },
        {
          label: 'Reference',
          translations: { 'zh-CN': '参考' },
          items: [
            {
              label: 'Options',
              translations: { 'zh-CN': '配置项' },
              slug: 'reference/options',
            },
            {
              label: 'Capabilities',
              translations: { 'zh-CN': '能力对照' },
              slug: 'reference/capabilities',
            },
          ],
        },
      ],
    }),
  ],
})
