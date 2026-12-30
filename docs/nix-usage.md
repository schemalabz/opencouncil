# Nix Usage Guide

This guide explains how to use the flake-based Nix setup to run OpenCouncil with either a remote database or a local database (via Nix or Docker), plus how to navigate the `process-compose` TUI.

## Install Nix

If you don’t already have Nix installed, you can install it with a single command:

```bash
curl --proto '=https' --tlsv1.2 -sSf -L https://install.determinate.systems/nix | sh -s -- install
```

## Enter the dev environment

From the repo root:

```bash
nix develop
```

The seed pipeline needs the flake's PostGIS 3.3.5 Postgres (`.#postgres-compat`), the version that the migrations pin. `cache.nixos.org` does not carry that build, so Nix compiles it from source the first time that something needs it. `nix develop` does not build it. `npm run seed-pipeline produce` and `npm run seed-pipeline verify` build it on first use. `npm run seed-pipeline restore` does not, because it needs only `pg_restore`, `psql`, and `prisma` (client tools, not a server). `nix run .#seed-pipeline` needs the build for every command, because the packaged app carries it. The tests that start a cluster need `SEED_PG_BIN`, and skip without it. The dev shell unsets `SEED_PG_BIN`, also for `nix develop --command`, so set it inside the command:

```bash
nix develop --command bash -c 'export SEED_PG_BIN="$(nix build .#postgres-compat --no-link --print-out-paths)/bin"; npx jest packages/seed-pipeline/src/transient-postgres.test.ts'
```

## Run the stack (Process Compose TUI)

The recommended entrypoint is the flake app `dev`, which launches a `process-compose` TUI and manages logs.

### Local DB via Nix (default)

Starts a local Postgres + PostGIS as regular processes (no Docker) and then starts the Next.js dev server:

```bash
nix run .#dev
```

### Remote DB

Uses `DATABASE_URL` / `DIRECT_URL` from your `.env`:

```bash
nix run .#dev -- --db=remote
```

### Local DB via Docker (escape hatch)

Starts the dockerized PostGIS DB and then starts the Next.js dev server:

```bash
nix run .#dev -- --db=docker
```

### External DB (explicit URLs)

```bash
nix run .#dev -- --db=external --db-url "postgresql://..." --direct-url "postgresql://..."
```

### File uploads

With a local database (`--db=nix` and `--db=docker`), the runner also starts a local storage server (SeaweedFS). An upload works without any key: the file lands in `.data/storage` and opens at `http://localhost:<port>/opencouncil-dev/...`. The runner prints the address at the start.

- The runner sets the `DO_SPACES_*` variables itself. They replace the values of your `.env`.
- The database keeps the address of a file, and the port is a part of it. So each checkout has a fixed port (19000 to 19999), made from its path, and two worktrees can run together. When the port is in use, the runner stops with a message. `OC_STORAGE_PORT` selects another port; files from before keep the old one in their address. A page with an image from before still opens, but the image does not show while its storage is off.
- The server listens on `localhost` only. A phone on the same network, or a remote task server, cannot open the files. A task server on the same computer can.
- `--storage=env` turns it off and uses the storage of your `.env`. This is the default for a remote database, and for `--preview-db`. `--storage=local` turns the local storage on for these.
- `OC_DEV_STORAGE=local` or `OC_DEV_STORAGE=env` does the same as the flag. The flag wins over the variable. The runner stops when the variable has another value. Set the variable in the shell: the runner does not read it from `.env`.
- `nix run .#cleanup` deletes the files. See [Reset Local Database](#reset-local-database).

The Docker setup (`./run.sh`) has no local storage. Uploads need storage keys there.

### Prisma Studio

By default, the dev runner starts **Prisma Studio** for local DB modes (`--db=nix` and `--db=docker`).

- Disable it: `nix run .#dev -- --no-studio`
- Pin the port: `OC_PRISMA_STUDIO_PORT=5555 nix run .#dev`

### Task Server (E2E Testing)

For end-to-end testing with the [opencouncil-tasks](https://github.com/schemalabz/opencouncil-tasks) backend, run both services in separate terminals:

**Terminal 1: OpenCouncil**
```bash
cd ~/projects/opencouncil
nix run .#dev
```

**Terminal 2: opencouncil-tasks**
```bash
cd ~/projects/opencouncil-tasks
nix develop
npm run dev
```

**Configuration:**

In your OpenCouncil `.env`, set:
```bash
TASK_API_URL=http://localhost:3005
```

The callback URL is automatically constructed from `NEXTAUTH_URL` (typically `http://localhost:3000`) and sent with each task request.

**Health check:**

When `TASK_API_URL` is configured in `.env`, the dev runner will check if the task server is reachable on startup and show a warning if not:
```
🔗 Task API configured: http://localhost:3005
   ⚠ Task server not reachable (start it separately for E2E testing)
```

### Preview Database (--preview-db=N)

When testing against a preview deployment's database locally (e.g., running cron jobs or admin tools against a PR's data), use `--preview-db=N` where N is the **opencouncil** PR number:

```bash
nix run .#dev -- --preview-db=193
```

Can be combined with `--preview-tasks=M` to also connect to a tasks preview (where M is the **opencouncil-tasks** PR number):

```bash
nix run .#dev -- --preview-db=193 --preview-tasks=26
```

**Prerequisites:**
- `OC_PREVIEW_SSH` must be set to the SSH target for the preview server:
  ```bash
  # In .env or exported
  OC_PREVIEW_SSH=root@159.89.98.26
  ```
- Your SSH key must be in the server's `authorized_keys`

**How it works:**

The flag detects whether the PR has an isolated database (migration PRs with `.has-local-db` marker) or uses the shared staging database:

- **Isolated DB**: Opens an SSH tunnel to the per-PR PostgreSQL instance on the server
- **Shared staging DB**: Reads `DATABASE_URL` from the server's `.env` and uses it directly

In both cases, the local postgres is skipped (`--db=external` mode is forced).

**Startup output:**
```
🗄️  Connecting to preview database for PR #193...
   ✓ SSH connection OK
   ✓ Isolated database detected (port 5625)
   ✓ SSH tunnel active: localhost:5625 → 127.0.0.1:5625
   Database: postgresql://opencouncil@localhost:5625/opencouncil
```

The SSH tunnel is automatically cleaned up when the dev server exits.

### Mobile Preview (QR code for phone testing)

The dev server binds to `0.0.0.0` by default, making it accessible from other devices on the same Wi-Fi. Click the **QR button** next to the DEV panel (bottom-right) to see a QR code encoding the LAN URL for the current page.

Scan the QR code with your phone and the page loads. Connected devices appear in real time (device name, browser, viewport size, current path).

The dev server reads the machine's LAN addresses once at startup and adds them to `allowedDevOrigins` in `next.config.mjs`. Next 16 rejects HMR and dev-overlay requests from an address that is not in that list. The page on the phone then reloads itself about once a minute. Restart the dev server after the machine's LAN address changes.

To disable LAN binding: `nix run .#dev -- --no-lan`

**NixOS firewall:** The dev runner automatically opens the app port via `iptables` (prompts for sudo once) and closes it on exit.

## Process Compose basics

When you run `nix run .#dev`, you enter a `process-compose` terminal UI:

- **What's running**:
  - `--db=nix` and `--db=docker`: `db`, `app`, `studio` and `storage`
  - `--db=remote` and `--db=external`: `app` only
  - `--preview-db`: `app` and `studio`
  - `--storage=local` and `--cache` each add their process. `--storage=env` and `--no-studio` each remove one.
- **Exit**: quitting the TUI stops the processes started by it.
- **Logs**: the runner also writes copy/paste-friendly logs to files (see below).

If you’re unfamiliar with the TUI controls, run:

```bash
nix develop --command process-compose --help
```

## Headless mode (agents, CI, scripts)

When stdout is not a terminal, the runner automatically disables the TUI and streams plain interleaved logs instead — so backgrounding `nix run .#dev` from an AI agent, CI job, or script just works. To force headless mode in a terminal, set `PC_DISABLE_TUI=1`.

Headless behavior:

- The startup output announces the app/Studio ports, log paths, and the process-compose API port — parse ports from there rather than assuming 3000.
- Readiness: wait for `Ready in` to appear in `.data/process-compose/app.log`.
- The automatic firewall opening for LAN/mobile preview is skipped (it needs an interactive `sudo`); pass `--no-lan` to silence the note, or open the port manually if you need phone access.
- With `--no-lan`, the app listens on `localhost` only, which can be IPv6 (`[::1]`) only. Call it at `http://localhost:<port>`, not `http://127.0.0.1:<port>`. Do not start `next dev -H 127.0.0.1` yourself: on that bind, every unprefixed Greek URL (`/`, `/chania`) returns a 307 to itself.
- To bring up the familiar TUI for a headless instance, use the announced API port: `process-compose attach --port <port>`.
- **Stop with `process-compose down --port <port>`** (the announced API port). Killing the backgrounded runner process orphans its children (postgres keeps port 5432, the app keeps its port) — `down` shuts everything down gracefully, including the runner itself.

## Logs (copy/paste friendly)

The runner writes logs under:

- `.data/process-compose/db.log`
- `.data/process-compose/app.log`
- `.data/process-compose/studio.log` (if Studio is enabled)
- `.data/process-compose/storage.log` (if the local storage is on)
- `.data/process-compose/cache.log` (with `--cache`)

Example:

```bash
tail -200 .data/process-compose/db.log
tail -200 .data/process-compose/app.log
```

## Ports and configuration knobs

You can influence local DB defaults via environment variables:

- `OC_DB_PORT`: port for the local DB (if unset, the runner picks a free port starting from 5432)
- `OC_DB_DATA_DIR`: local DB data directory (default: `./.data/postgres`)
- `OC_DB_USER`, `OC_DB_PASSWORD`, `OC_DB_NAME`: credentials for local DB modes (defaults: `opencouncil` / `opencouncil` / `opencouncil`)
- `OC_APP_PORT`: app port (if unset, the runner picks a free port starting at 3000)
- `OC_PRISMA_STUDIO_PORT`: Prisma Studio port (if unset, the runner picks a free port starting at 5555)

For the flake dev runner (`nix run .#dev`), local DB modes (`--db=nix`, `--db=docker`) use the `OC_DB_*` defaults above so your `.env` can stay remote-oriented without breaking local bootstraps.

## Notes on `.env`

OpenCouncil validates environment variables at startup via `src/env.mjs`. Even with a local DB, you still need the non-DB secrets in `.env` today.

## `flake.lock` and version pinning

This repo uses Nix flakes. The **single source of truth** for Nix dependency versions is `flake.lock`:

- `flake.nix` declares inputs (e.g. which nixpkgs channel to use).
- `flake.lock` pins inputs to an exact revision + hash.

This means everyone who runs `nix develop` / `nix run` gets the same versions of Node, Postgres, Prisma engines, etc.

### Updating the lock file

Only update `flake.lock` intentionally, since it upgrades toolchain versions.

```bash
nix flake lock --update-input nixpkgs
```

## Prisma schema engine

The Prisma client has no native engine. It runs a WebAssembly query compiler and connects through `@prisma/adapter-pg` (see `packages/db`). Only the CLI commands that change or inspect a database (`migrate`, `db push`, `db pull`, `studio`) run a native binary, the schema engine. The binary that Prisma downloads does not run on NixOS, so the dev shell exports `PRISMA_SCHEMA_ENGINE_BINARY` from `pkgs.prisma-engines`.

nixpkgs can trail npm by a patch release. The schema engine protocol does not change inside a minor release, so a patch difference is safe. Keep the minor versions the same: when you move `prisma` to a new minor release, move the `nixpkgs` input to a revision that has the same minor release of `prisma-engines`.

The CLI reads the database URL from `prisma.config.ts`: `DIRECT_URL`, then `DATABASE_URL`. That file loads `.env` only when neither variable is set. The dev shell exports `DATABASE_URL` and `DIRECT_URL` from `.env`, so a CLI command in the dev shell uses the `.env` database.

## Prisma CLI (inside the dev shell)

The dev shell includes the Prisma CLI:

```bash
nix develop --command prisma -v
```

You can also run Prisma Studio directly (outside the TUI):

```bash
nix develop --command prisma studio --port 5555
```

## PostgreSQL CLI (psql)

The dev shell includes `psql` for direct database access. The shell automatically loads your `.env` and exports `PSQL_URL` (the `DATABASE_URL` with query parameters stripped, since psql doesn't need them):

```bash
nix develop

# Connect to your database
psql "$PSQL_URL"

# Run a SQL file
psql "$PSQL_URL" < some-script.sql

# Quick query
psql "$PSQL_URL" -c "SELECT COUNT(*) FROM \"Subject\";"
```

## Reset Local Database

If you need to reset your local database and start fresh, use the cleanup command:

```bash
nix run .#cleanup
```

This will:
- Remove `.data/postgres` (local database files)
- Remove `.data/storage` (uploaded files, see [File uploads](#file-uploads))
- Remove `.next` (Next.js build cache)

It deletes the uploaded files for every database mode, but only the database in `.data/postgres`. A Docker database (`--db=docker`), or one in another `OC_DB_DATA_DIR`, keeps its rows. Those rows then name uploaded files that are gone.

You'll be prompted for confirmation before deletion. After cleanup, simply run `nix run .#dev` again to create a fresh database with seeded data.

## Troubleshooting

- **DB port already in use**: the runner auto-selects a free port if `OC_DB_PORT` is not set. If you pin `OC_DB_PORT`, make sure it’s free.
- **Copy logs**: prefer `.data/process-compose/*.log` over the TUI when sharing errors.


