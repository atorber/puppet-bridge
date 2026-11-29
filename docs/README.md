# puppet-bridge docs

Astro + Starlight site focused on **agent-wechat** and shared Puppet/Bridge concepts.

```bash
npm install
npm run dev      # http://localhost:4321/puppet-bridge/
npm run build
npm run preview
```

From the repository root:

```bash
npm --prefix docs install
npm run docs:dev
npm run docs:build
```

English pages live under `src/content/docs/`. Simplified Chinese pages are under `src/content/docs/zh-cn/`.

GitHub Actions:

- `.github/workflows/docs.yml` — build check on PRs / pushes that touch `docs/`
- `.github/workflows/deploy-docs.yml` — publish to GitHub Pages from `main`

Enable **Settings → Pages → Source: GitHub Actions** once, so the deploy workflow can publish to `https://atorber.github.io/puppet-bridge/`.
