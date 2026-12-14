# AGENTS.md — cmoney

Project-specific guidelines and architecture reference for coding agents working in `cmoney`.

## Overview

`cmoney` is a self-hosted personal finance web application (initially focused on Banking, replacing Quicken Simplifi) hosted on a NAS in Docker and accessed primarily from an iPad over Tailscale/LAN.

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, Recharts, Lucide icons (`client/`)
- **Backend:** Hono + `@hono/node-server`, TypeScript, Zod (`server/`)
- **Database:** SQLite via `better-sqlite3` (`data/cmoney.db` locally, `/app/data/cmoney.db` in Docker)
- **Shared types/helpers:** `shared/`

## Directory Structure

```text
cmoney/
├── client/                  # Vite + React SPA/PWA
│   ├── index.html           # Apple web-app meta tags + manifest
│   ├── public/              # PWA manifest and app icon
│   └── src/
│       ├── components/      # Reusable UI components & slide-over drawers
│       ├── lib/             # API client, formatting, date helpers
│       └── pages/           # Overview, Transactions, Accounts, Categories, Rules, Import
├── server/
│   └── src/
│       ├── cli/             # CLI import utilities (import-simplifi.ts)
│       ├── db/              # SQLite connection, schema migrations, seed defaults
│       ├── importers/       # Extensible TransactionImporter registry & parsers
│       ├── routes/          # Hono API route modules
│       └── services/        # Rule engine, transfer matcher, import service
├── shared/                  # Shared DTO types and currency/date utilities
├── Dockerfile               # Single-container Node 22 production build
├── compose.yaml             # NAS Docker Compose example (Traefik/Tailscale labels)
└── data/                    # Gitignored SQLite storage (NEVER commit)
```

## Key Architectural Invariants

1. **Integer Cents Only:** All monetary amounts are stored and computed in integer cents (`amount_cents`, `opening_balance_cents`). Never use floating-point math for balances or totals. Negative = outflow/expense, positive = inflow/income.
2. **ISO Dates:** Store all transaction dates as `YYYY-MM-DD` strings (`date` column) for lexicographical sorting and clean SQLite range queries.
3. **Immutable Raw Payee:** Preserve `original_payee` on every imported transaction so rules can re-run deterministically even after a user renames `payee`.
4. **Idempotent Imports:** Every imported transaction gets a deterministic `dedup_hash` computed from `(account_name, date, amount_cents, original_payee, occurrence_index_for_same_key)` so overlapping CSV re-imports skip duplicates without dropping genuine same-day identical charges.
5. **Transfers & Exclusions:**
   - Simplifi exports sometimes put another account's name in the `Category` column for transfers. The Simplifi importer detects account-name categories, `Transfer`, and `Credit Card Payment`, marks `is_transfer = 1` and `is_excluded = 1`, and maps them to clean Transfer categories.
   - Spending and income summaries always filter `is_excluded = 0 AND is_transfer = 0` unless explicitly inspecting transfers/excluded items.
6. **Extensible Importers:** Add new institution importers by implementing `TransactionImporter` in `server/src/importers/` and registering it in `server/src/importers/registry.ts`. Keep parser logic pure and covered by Vitest unit tests.
7. **iPad-First UI:** Keep touch targets >= 44px on primary controls, avoid hover-only critical actions, use `tabular-nums` for all monetary values, and maintain responsive layout across iPad portrait/landscape and desktop.

## Common Commands

- Install runtime toolchain (Node 22 + pnpm 10): `mise install`
- Install dependencies: `pnpm install`
- Development (API + Vite): `pnpm dev`
- Type-check: `pnpm typecheck`
- Lint: `pnpm lint`
- Run tests: `pnpm test`
- Production build: `pnpm build`
- Start production server: `pnpm start`
- CLI Simplifi import: `pnpm import:simplifi "<path-to-csv>"`
- CLI Unified Transactions import (banking & brokerage): `pnpm import:tx "<file1.csv>" ["<file2.csv>" ...]`
- CLI Holdings checkpoint import: `pnpm import:holdings "<holdings1.csv>" ["<holdings2.csv>" ...]`

## Commit Convention

Follow [Conventional Commits v1.0.0](https://www.conventionalcommits.org/en/v1.0.0/) for all commit messages:

```text
<type>[optional scope]: <concise imperative description>
```

- **Types:** `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `build`, `ci`, `perf`, `style`
- **Common scopes:** `client`, `server`, `db`, `importers`, `rules`, `docker`
- Use `!` after the type/scope (or a `BREAKING CHANGE:` footer) for breaking changes.
- Examples:
  - `feat(importers): add Chase CSV transaction parser`
  - `fix(client): restore scroll position on browser back navigation`
  - `docs: document NAS Tailscale Traefik labels`

## Security & Data Hygiene

- **NEVER** commit `.db`, `.db-wal`, `.db-shm`, `.csv`, `.ofx`, `.qfx`, or `.env` files.
- **NEVER** include real personal transaction records, account numbers, or personal financial figures in source code, tests, docs, or commit messages. Use synthetic fixture data in tests.
- All SQL queries must use parameterized statements (`better-sqlite3` bindings). Never interpolate user input into SQL.
