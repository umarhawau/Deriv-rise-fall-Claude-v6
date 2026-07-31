---
name: Rise Fall import
description: Key facts about the PulseEdge Rise Fall Next.js app imported from GitHub into this workspace.
---

## DB connection
The `@workspace/db` package reads `NEON_DATABASE_URL` first, then falls back to `DATABASE_URL`. The Drizzle config and migrate-neon script follow the same pattern. `DATABASE_URL` is a Replit-managed key and cannot be set manually — always use `NEON_DATABASE_URL` for the Neon connection.

**Why:** Replit blocks setting `DATABASE_URL` manually (runtime-managed). Using `NEON_DATABASE_URL` as the primary key sidesteps this.

## Admin auth — two-layer pattern
Every admin-facing API route independently calls `const session = await auth(); if (!session?.isAdmin) return 401`. This is IN ADDITION to `middleware.ts` which protects `/admin/:path*` at the edge.

**Why:** Middleware only matches path patterns — a direct `fetch('/api/settings')` bypasses it entirely. The server-side check is the real enforcement layer.

## Schema migration
Run `pnpm --filter @workspace/scripts run migrate-neon` to bootstrap/update the Neon DB schema. It's idempotent (`CREATE TABLE IF NOT EXISTS`). The `pg` package must be in scripts' dependencies for this to work.

## SmartCharts assets
`@deriv-com/smartcharts-champion` requires a postinstall step (`scripts/copy-smartcharts-assets.js`) that copies dist assets into `public/`. This runs automatically on `pnpm install` and `pnpm build`. If charts look broken, re-run `pnpm --filter @workspace/rise-fall run copy-smartcharts-assets`.

## Auth.js config quirk
`trustHost: true` is required in `auth.ts` because Replit runs behind a reverse proxy. Without it, CSRF token validation fails on login.

## lib/settings package
`@workspace/settings` is a shared library (in `lib/settings/`) that exports `processSettingsBody`, `RANGE_CONSTRAINTS`, and `SETTINGS_DEFAULTS`. It's a composite lib referenced in root `tsconfig.json`. Required by the API settings route.
