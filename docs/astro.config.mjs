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
      description: 'Use Wechaty with an agent-wechat daemon over HTTP and SSE.',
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
          label: 'agent-wechat',
          translations: { 'zh-CN': 'agent-wechat' },
          items: [
            {
              label: 'Connect the daemon',
              translations: { 'zh-CN': '对接 daemon' },
              slug: 'agent-wechat',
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
            {
              label: 'Log',
              translations: { 'zh-CN': '更新记录' },
              slug: 'reference/log',
            },
          ],
        },
      ],
    }),
  ],
})
