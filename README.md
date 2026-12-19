# cmoney

Self-hosted personal finance web application designed for NAS deployment and iPad-first daily use.

Built with **React 19**, **TypeScript**, **Vite**, **Tailwind CSS**, **Hono**, and **SQLite** (`better-sqlite3`).

## Features (v1 — Banking)

- **Overview Dashboard**: Monthly cash flow (income vs. expenses), savings rate, spending breakdown by top-level category with drill-down, unreviewed queue counter, and account summaries.
- **Transactions Register**: Searchable, filterable ledger with inline review toggles, bulk actions (review, categorize, tag, exclude, delete), slide-over detail editor, manual entry, and one-click rule creation from any transaction.
- **Accounts & Transfer Matching**: Account cards grouped by type (Checking, Savings, Credit Card, Investment, Cash, Loan), current-balance calibration (auto-computes opening balance offset), and automatic cross-account transfer pairing.
- **Hierarchical Categories & Custom Tags**: Parent/child category tree (compatible with `Parent:Child` imports from Quicken Simplifi), category kinds (`expense`, `income`, `transfer`, `uncategorized`), and color-coded tags.
- **Auto-Categorization Rules**: Priority-ordered matching rules on payee, original payee, account, or notes (`contains`, `starts_with`, `exact`, `regex`) with amount bounds, dry-run preview, and batch application to existing transactions.
- **Extensible CSV Importer**: Starts with a Quicken Simplifi CSV importer (both web UI upload with preview/dedup and CLI script) built behind a clean `TransactionImporter` interface for adding institution-specific CSV/OFX/QFX adapters later.
- **Investments & Equity Compensation**: Snapshot-based portfolio tracking with auto-detecting CSV importers for Charles Schwab Positions, U.S. Bancorp Advisors Holdings, Fidelity 401(k) / Portfolio Positions (multi-account), and Stock Plan ESPP & RSU reports (file upload or direct paste). Includes consolidated cross-account position rollups, asset allocation donut, account breakdowns, ESPP/RSU lot & grant tables, and portfolio value history.

## Quick Start (Development)

### Prerequisites

- [mise](https://mise.jdx.dev/) (manages Node.js 22 and pnpm 10 via `mise.toml`)

```bash
mise install
```

### Install & Run

```bash
pnpm install
pnpm dev
```

- Web UI (Vite): `http://localhost:5173`
- API server (Hono): `http://localhost:3001`
- SQLite database: `./data/cmoney.db` (configurable via `DATABASE_PATH`)

### Import a Quicken Simplifi CSV via CLI

```bash
pnpm import:simplifi "C:\path\to\Simplifi - Transactions.csv"
```

You can also upload CSV files directly in the web UI under **Import**. Re-importing overlapping CSVs safely skips duplicate rows via deterministic deduplication hashes.

## Production / NAS Deployment (Docker)

`cmoney` ships with a multi-stage `Dockerfile` and an example `compose.yaml` tailored for Docker + Traefik (e.g., private Tailscale HTTPS on your NAS):

```bash
docker build -t cmoney:latest .
docker compose up -d
```

Mount a persistent host directory to `/app/data` so your SQLite database survives container updates:

- `DATABASE_PATH=/app/data/cmoney.db`
- `PORT=3000`
- `HOSTNAME=0.0.0.0`
- `GEMINI_API_KEY` (optional — enables server-side **Auto-Categorize with Gemini** on the Transactions page)
- `GEMINI_MODEL` (optional — defaults to `gemini-3.8-flash`)

## Scripts

| Command | Description |
| :--- | :--- |
| `pnpm dev` | Run Hono API (`node --watch --import tsx`) and Vite dev server concurrently |
| `pnpm build` | Type-check and build both client bundle and server JS into `dist/` |
| `pnpm start` | Run the production server serving both `/api/*` and `dist/client` |
| `pnpm typecheck` | Type-check client, shared, and server TypeScript configs |
| `pnpm lint` | Run ESLint across the repository |
| `pnpm test` | Run Vitest unit and importer tests |
| `pnpm import:simplifi <file>` | Import a Quicken Simplifi CSV directly into SQLite |
| `pnpm import:tx <files...>` | Import banking or brokerage activity CSVs (auto-detects Simplifi, Chase, U.S. Bank, Schwab, US Bank Advisors, Fidelity 401k, E*TRADE) |
| `pnpm import:holdings <files...>` | Import brokerage holdings CSV checkpoints (Schwab, US Bank Advisors, Fidelity, Stock Plan) |

## Commit Style

This repository follows [Conventional Commits v1.0.0](https://www.conventionalcommits.org/en/v1.0.0/) (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`, etc.).

## Security & Privacy

- `data/`, `*.db*`, `*.csv`, `*.ofx`, and `*.qfx` are gitignored. Never commit personal financial exports or database files.
- v1 assumes private access over Tailscale or a trusted LAN (no built-in auth layer yet). Do not expose directly to the public internet without adding authentication or an authenticating reverse proxy.

## License

This project is licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0-only)** — see [LICENSE](LICENSE) for details.
