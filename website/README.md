# Website and docs

The marketing site (`/`) and documentation (`/docs/`) for Vastitecture, built with
[Astro](https://astro.build) and [Starlight](https://starlight.astro.build) into plain static files and
served by [Cloudflare Workers static assets](https://developers.cloudflare.com/workers/static-assets/).

This folder is its own pnpm project, separate from the app's workspace and lockfile.

```bash
cd website
pnpm install
pnpm dev        # http://localhost:4321
pnpm build      # writes dist/
pnpm preview    # serves dist/ through wrangler, as Cloudflare will
```

## Where the content lives

| Page | Source |
| --- | --- |
| Landing page | `src/pages/index.astro`, styles in `src/styles/landing.css` |
| Introduction, Install, Quick start, Guides | `src/content/docs/docs/` |
| AI agents, spec format, ORBIT, CLI, plugins, changelog, contributing | Copied from `docs/`, `skills/` and the root by `scripts/sync-docs.mjs` on every build. Edit the originals; the copies are gitignored. |

Sidebar order is in `astro.config.mjs`.

## Deploying

`.github/workflows/website.yml` builds on every pull request that touches the site or the docs, and
deploys from `main`. It needs two repository secrets (Settings → Secrets and variables → Actions):

| Secret | Where to get it |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Cloudflare dashboard → My Profile → API Tokens → Create Token → the **Edit Cloudflare Workers** template |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare dashboard → Workers & Pages → the Account ID on the right |

Optionally set the repository **variable** `SITE_URL` (for example
`https://vastitecture-site.<your-subdomain>.workers.dev` or your own domain) for canonical links and
the sitemap. Without the secrets the workflow still builds and warns instead of deploying.

The Worker is named `vastitecture-site` (`wrangler.jsonc`). To use your own domain, add it under the
Worker's **Settings → Domains & Routes** in the Cloudflare dashboard.

## Other hosts

`dist/` is a plain static site, so it also works on Cloudflare Pages, Netlify, Vercel or GitHub Pages:
build command `cd website && pnpm install && pnpm build`, output folder `website/dist`.
