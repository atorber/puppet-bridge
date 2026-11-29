/**
 * Docs languages. `root` is English at the site root; each other key is a
 * translation whose pages live in `src/content/docs/<key>/`.
 */
export const locales = {
  root: { label: 'English', lang: 'en' },
  'zh-cn': { label: '简体中文', lang: 'zh-CN' },
}

export const translatedLocales = Object.keys(locales).filter(key => key !== 'root')
