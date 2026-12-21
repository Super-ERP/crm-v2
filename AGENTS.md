<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `apps/web/node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## Structured address locations

For every new or modified Country, State/Province or City/Town input, use `LocationField`/`LocationFields` from `apps/web/components/location-fields.tsx`. Country and State/Province use the shared PostgreSQL GeoNames catalogue, A–Z ordering and server validation via `validateLocationAddress`; City/Town accepts custom text (up to 120 characters), with no catalogue requirement. Preserve unchanged legacy Country/State values. Street and Postcode remain text. See `docs/operations/2026-11-17-location-catalogue.md` for source maintenance and legacy rules.

## Workspace layout & code boundaries

- **Monorepo packages**:
  - `apps/web` — Next.js 16 CRM web app, Drizzle PostgreSQL schema & migrations (`db/migrations/`), API `/api/v1/*`, and migrator (`scripts/build-migrator.mjs`).
  - `deploy/client` — Signed production Compose bundle (`compose.yaml`, `Caddyfile`, `deploy.sh`).
- **`apps/web` layer rules**:
  - `app/(app)/<feature>/` — App Router pages, client components, and thin `"use server"` actions; cross-module server actions live in `app/(app)/_shared/`.
  - `server/services/` — Server-only DB workflows and business rules (`import "server-only"` on every DB module).
  - `lib/` — Pure domain rules/validation, table/permission policies, auth/context helpers (`server-only` when touching DB), and entity readers (`lib/api-readers/`).
  - `hooks/` — Client React hooks (`use-*`). Keep reusable UI primitives in `components/`.
- **Terminology**: Use `CONTEXT.md` for canonical sales concepts (`Account owner`, `Opportunity` vs `Funnel`, `Quotation`).

## Verification commands

- Fast unit check: `pnpm run test:unit` (~25s parallel).
- Pre-push monorepo check: `pnpm run check` (all `typecheck`, strict `lint --max-warnings=0`, `web` unit suite, workflow tests).
- Local DB CI parity: `pnpm run check:db` (auto-creates and drops a disposable PostgreSQL DB on `TEST_DATABASE_ADMIN_URL` or local `127.0.0.1:5492`/`5432`, runs `db:migrate` + full `test:db` with `REQUIRE_DEPLOYMENT_CONTROL_DB_TESTS=1`).
- Full pre-push CI parity: `pnpm run check:ci` (runs `check` + `check:db`; use whenever changes touch `db/`, `server/`, `lib/`, or `*-db.test.ts`).
- Full PostgreSQL DB suite: `pnpm run test:db` (`TEST_DATABASE_ADMIN_URL` / `TEST_DATABASE_URL` against a clean `db:migrate` database; run `pnpm run test:all` for every package + DB + workflow suite).
