# Environment Variables

This document provides a comprehensive overview of all environment variables used in the OpenCouncil project. For a quick start, copy `.env.example` to `.env` and adjust the values as needed.

## Quick Start

1. Copy the example environment file:
   ```bash
   cp .env.example .env
   ```

2. Update the values in `.env` according to your setup.

## Environment Variable Validation

To ensure the application is always running with a valid configuration, this project uses the [`@t3-oss/env-nextjs`](https://env.t3.gg) library. The entire configuration lives in the `src/env.mjs` file.

This setup provides several key benefits:

1.  **Build-Time Validation**: By importing `src/env.mjs` into `next.config.mjs`, the application validates all environment variables at build time. If any required variable is missing, the build will fail with a clear error message, preventing broken deployments.
2.  **Full Type-Safety**: It exports a fully typed `env` object. This eliminates an entire class of runtime bugs by guaranteeing that variables are of the correct type (e.g., `string`, `url`) and preventing you from accessing a variable that might be `undefined`.

### How to Use

For all new code, instead of accessing environment variables via `process.env`, you **must** import the validated and typed `env` object from `src/env.mjs`:

```javascript
import { env } from '@/env.mjs';

const dbUrl = env.DATABASE_URL; // This is guaranteed to be a string.
```

## Variable Categories

### Database Initialization (for local Docker setup)
| Variable | Description | Required | Default |
|----------|-------------|----------|---------|
| `DATABASE_USER` | Username for the local PostgreSQL container. | No | - |
| `DATABASE_PASSWORD` | Password for the local PostgreSQL container. | No | - |
| `DATABASE_NAME` | Database name for the local PostgreSQL container. | No | - |

### Local DB configuration (for flake dev runner)
These variables are used by the flake runner (`nix run .#dev`) to configure **local DB modes** (`--db=nix`, `--db=docker`).

| Variable | Description | Required | Default |
|----------|-------------|----------|---------|
| `OC_DB_USER` | Username for local DB modes. | No | `opencouncil` |
| `OC_DB_PASSWORD` | Password for local DB modes. | No | `opencouncil` |
| `OC_DB_NAME` | Database name for local DB modes. | No | `opencouncil` |
| `OC_DB_PORT` | Port for local DB modes (if unset, the runner auto-selects a free port starting at 5432). | No | auto |
| `OC_DB_DATA_DIR` | Data directory for the Nix-managed Postgres cluster. | No | `./.data/postgres` |
| `OC_APP_PORT` | App port (if unset, the runner auto-selects a free port starting at 3000). | No | auto |
| `OC_PRISMA_STUDIO_PORT` | Prisma Studio port (if unset, the runner auto-selects a free port starting at 5555). | No | auto |
| `OC_DEV_DB_MODE` | Default DB mode for `nix run .#dev` (`nix`, `docker`, `remote`, `external`). | No | `nix` |
| `OC_DEV_MIGRATE` | If `1`, run `npm run db:deploy` before starting the app in remote/external modes. | No | `0` |
| `OC_DEV_STORAGE` | Default storage for the uploads in `nix run .#dev` (`local`, `env`). See [File uploads](./nix-usage.md#file-uploads). | No | `local` for a local database, `env` for any other |
| `OC_STORAGE_PORT` | Port of the local storage. See [File uploads](./nix-usage.md#file-uploads). | No | 19000 to 19999, fixed for each checkout |
| `OC_DEV_STUDIO` | If `0`, disable Prisma Studio in the runner. | No | auto (enabled for local DB modes) |

### Database Connection
| Variable | Description | Required | Default |
|----------|-------------|----------|---------|
| `DATABASE_URL` | PostgreSQL connection string for Prisma. | Yes | - |
| `DIRECT_URL` | Direct PostgreSQL connection string. Often the same as `DATABASE_URL`. | Yes | - |

### Application Configuration
| Variable | Description | Required | Default |
|----------|-------------|----------|---------|
| `NODE_ENV` | Environment (development/production/test). | No | `development` |
| `NEXTAUTH_URL` | Base URL of the application (used for callbacks, emails, etc.). | Yes | - |

### Authentication
| Variable | Description | Required | Default |
|----------|-------------|----------|---------|
| `RESEND_API_KEY` | API key for Resend email service. | Yes | - |
| `EMAIL_FROM_OVERRIDE` | Sender ("from") address for every email. When it is not set, each email uses its own `opencouncil.gr` mailbox, as `src/lib/email/senders.ts` defines. For local development, use a Resend test sender (see below). | No | - |
| `BASIC_AUTH_USERNAME` | Username for basic auth protection. | No | - |
| `BASIC_AUTH_PASSWORD` | Password for basic auth protection. | No | - |
| `NEXTAUTH_SECRET` | Secret used by NextAuth.js to hash tokens, sign/encrypt cookies, and generate cryptographic keys. | Yes | - |
| `AUTH_GOOGLE_ID` | OAuth client id for "Sign in with Google". Unset hides the Google button. The magic link keeps working. | No | - |
| `AUTH_GOOGLE_SECRET` | OAuth client secret for "Sign in with Google". Set it together with `AUTH_GOOGLE_ID`. | No | - |
| `SESSION_COOKIE_DOMAIN` | Domain for the session-mirror cookie that authenticates the Notis admin. Derived from `DEPLOYMENT_ENV` + `NEXTAUTH_URL` (`.opencouncil.gr` on production, `.staging.opencouncil.gr` on staging; none in development or previews). Set only to override. | No | derived |
| `SESSION_COOKIE_SUFFIX` | Per-environment suffix for the mirror cookie name, so the production mirror never authenticates a staging service. Derived from `DEPLOYMENT_ENV` (`-staging` on staging, empty on production). Set only to override — and if you do, set Notis's `MAIN_SESSION_COOKIE_NAME` to match. | No | derived |

### Notifications
| Variable | Description | Required | Default |
|----------|-------------|----------|---------|
| `NOTIS_API_URL` | Base URL of the Notis service (`https://notis.opencouncil.gr`; staging `https://notis.staging.opencouncil.gr`; `http://localhost:3001` in development). The profile's Νότης switch reads and flips the reader's subscription through it, server-side. Without it the switch shows as unavailable. | No | - |
| `NOTIS_SERVICE_TOKEN` | Bearer token presented on `NOTIS_API_URL/api/subscriptions/*`. The same value as the Notis component's `NOTIS_SERVICE_TOKEN`, at least 32 characters (`openssl rand -hex 32`), different per environment. | No | - |
| `BIRD_API_KEY`, `BIRD_WORKSPACE_ID`, `BIRD_SMS_CHANNEL_ID` | Bird access for the SMS that carries a phone verification code. The same values as the Notis component's. The main app uses Bird for nothing else. Without them, development and previews print the code to the server log, and production cannot send codes. | No | - |

Every WhatsApp and SMS message to a reader belongs to the Notis service, which holds the Bird credentials and its own webhook subscription. Its variables are in [services/notis/README.md](../services/notis/README.md), and the Bird workspace setup in [bird-setup.md](./bird-setup.md).

#### Resend setup for local development

Every email goes through [Resend](https://resend.com). The default senders use the `opencouncil.gr` domain, and Resend sends only from a domain that you verified on your own account. On a fork, every send therefore fails with **HTTP 403** until you follow these steps.

To run a fork with your own Resend account and no verified domain:

1. Create a Resend account and an API key. Set `RESEND_API_KEY`.
2. Set `EMAIL_FROM_OVERRIDE="OpenCouncil <onboarding@resend.dev>"`. Every email then uses the Resend test sender.
3. Set `DEV_EMAIL_OVERRIDE` to the email that owns your Resend account. In test mode, Resend delivers only to that email. The override sends the sign-in emails of the [test users](#test-users) there. Every other email stays in [the mailbox](#the-mailbox-emails-outside-production).
4. Sign in with that same email. Resend refuses a sign-in email to any other address.

With a domain that you verified on Resend, set `EMAIL_FROM_OVERRIDE` to an address on that domain instead. Resend then delivers to any recipient.

In development, the QuickLogin tool signs you in as a seeded [test user](#test-users) without an email.

When a send fails, the dev server console shows `[auth][error] Error: Resend error (<status>): <Resend's response>`. Resend's message names the cause.

#### Sign in with Google
Create an OAuth 2.0 client of type "Web application" in the Google Cloud Console.
Use the canonical domains defined in [`REALMS`](../src/lib/realm.ts) as the source of truth. For each domain, add an authorized redirect URI: `https://<realm domain>/api/auth/callback/google`.
Add each top private domain to the OAuth consent screen's authorized domains once (country subdomains of `opencouncil.eu` share that authorized domain).
Route each domain to this deployment and configure its redirect URI before enabling Google sign-in there.
For development, add `http://localhost:3000/api/auth/callback/google`.

The button appears on the host that `NEXTAUTH_URL` names and on every realm apex. One deployment serves every realm, and next-auth rewrites each request to the origin of `NEXTAUTH_URL`. The auth route therefore sends the Google sign-in and its callback on another realm apex through Auth.js core with the request's own host (`realmOAuthUrl`), so the sign-in finishes on the domain it started on. A preview names its own host in `NEXTAUTH_URL`, so it works once `https://pr-<N>.opencouncil.dev/api/auth/callback/google` is in the client's redirect URIs.

#### NEXTAUTH_SECRET
You can quickly create a good value on the command line via this openssl command:
```bash
openssl rand -base64 32
```
Copy the output and set it as your `NEXTAUTH_SECRET` in your `.env` file.

### AI and LLM Features
| Variable | Description | Required | Default |
|----------|-------------|----------|---------|
| `ANTHROPIC_API_KEY` | API key for Claude. | Yes | - |
| `GEMINI_API_KEY` | Gemini key for the subject illustrations. Generation also needs `SUBJECT_IMAGES_FALLBACK_PREFIX` to be unset, which is true in production only. When no image is generated, subjects show the topic-coloured placeholder. | No | - |
| `SUBJECT_IMAGES_PREFIX` | Folder inside `DO_SPACES_BUCKET` that holds the subject illustrations. The folder names the style. | No | `subject-images/8bit` |
| `SUBJECT_IMAGES_FALLBACK_PREFIX` | Production's folder of subject illustrations, read through `CDN_URL` without a key when this deployment has no image for a subject or cannot read its own folder. Where it is set, no image is generated. Derived from `DEPLOYMENT_ENV`, so no deployment sets it: unset in production, production's folder everywhere else. A value set in production is refused at start-up. | No | `subject-images/prod/8bit` outside production |

### Search Configuration
| Variable | Description | Required | Default |
|----------|-------------|----------|---------|
| `ELASTICSEARCH_URL` | Elasticsearch server URL. | Yes | - |
| `ELASTICSEARCH_API_KEY` | Elasticsearch API key. | Yes | - |
| `ELASTICSEARCH_INDEX` | Search index name. Override for the local E2E harness (`subjects_test`). | No | `subjects` |

### Deployment
| Variable | Description | Required | Default |
|----------|-------------|----------|---------|
| `DEPLOYMENT_ENV` | Deployment target: `development`, `preview`, `staging`, or `production`. Set by the preview service (`preview`) and the staging app (`staging`); everywhere else it defaults from `NODE_ENV`. Gates dev tooling, orphaned-search-hit alerting, the deletion of voiceprint clips (`src/lib/db/voiceprintsDelete.ts`), and [the sending of emails](#the-mailbox-emails-outside-production). The MCP server of a deployment that is not production names the deployment in its server name and in the first sentence of its instructions (`src/lib/mcp/instructions.ts`). The server logs carry it as `deployment.environment.name`. Production leaves it unset, so a production build without it counts as production. For example, `npm run start` on a laptop with the production storage keys deletes voiceprint clips in the production bucket. | No | from `NODE_ENV` |

### Storage (e.g., Digital Ocean Spaces)
| Variable | Description | Required | Default |
|----------|-------------|----------|---------|
| `DO_SPACES_ENDPOINT` | Storage endpoint. | Yes | - |
| `DO_SPACES_KEY` | Storage access key. Set it together with `DO_SPACES_SECRET`. Both may be empty outside production: the app then writes nothing to the bucket and uploads fail. `nix run .#dev` sets both for its [local storage](./nix-usage.md#file-uploads), and each PR preview gets its own pair, so uploads work there. Contributors get no key for Spaces. | In production | - |
| `DO_SPACES_SECRET` | Storage secret key. See `DO_SPACES_KEY`. | In production | - |
| `DO_SPACES_BUCKET` | Storage bucket name. | Yes | - |
| `DO_SPACES_PATH_STYLE` | `true` when a file address has the bucket in the path (`{endpoint}/{bucket}/{key}`). `nix run .#dev` and the PR previews set it for their own storage. Leave it unset for Spaces. | No | `false` |
| `CDN_URL` | CDN URL for serving static assets from storage. | Yes | - |

### Maps and Location
| Variable | Description | Required | Default |
|----------|-------------|----------|---------|
| `GOOGLE_API_KEY` | Google Maps API key. | Yes | - |
| `NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN` | Mapbox access token. | Yes | pre-filled dev token |

`.env.example` ships with a public, localhost-restricted, rate-capped dev token, so the map works after `cp .env.example .env` with no extra setup. It's not valid outside `localhost` — get your own token at [mapbox.com](https://www.mapbox.com) for deployments.

### Task Processing
| Variable | Description | Required | Default |
|----------|-------------|----------|---------|
| `TASK_API_URL` | URL for the background task processing API. | Yes | - |
| `TASK_API_KEY` | API key for task processing API. | Yes | - |
| `CRON_SECRET` | Bearer token for authenticating cron job endpoints (e.g., `/api/cron/poll-decisions`). Generate with `openssl rand -base64 32`. | No | - |

### Google Calendar Integration
| Variable | Description | Required | Default |
|----------|-------------|----------|---------|
| `GOOGLE_CALENDAR_CLIENT_ID` | OAuth 2.0 client ID from Google Cloud Console. | No | - |
| `GOOGLE_CALENDAR_CLIENT_SECRET` | OAuth 2.0 client secret from Google Cloud Console. | No | - |
| `GOOGLE_CALENDAR_REFRESH_TOKEN` | OAuth 2.0 refresh token for accessing the calendar. | No | - |
| `GOOGLE_CALENDAR_ID` | Calendar ID where events will be created (typically your email address or a unique calendar ID). | No | - |
| `GOOGLE_CALENDAR_ENABLED` | Enable or disable calendar integration. Set to `true` to enable. | No | - |

The Google Calendar integration uses OAuth 2.0 authentication with a Google account to create calendar events when meetings are added. For detailed setup instructions, see [Google Calendar Setup Guide](./google-calendar-setup.md).

### Contact Information
| Variable | Description | Required | Default |
|----------|-------------|----------|---------|
| `NEXT_PUBLIC_CONTACT_EMAIL` | Public contact email. | No | - |
| `NEXT_PUBLIC_CONTACT_ADDRESS` | Public contact address. | No | - |
| `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN` | The PostHog project token, public by design. The browser's analytics, the MCP analytics and the server logs (`telemetry.cjs`) use it. The Notis logs use it too, so the variable must reach the `notis` component as well. `telemetry.cjs` runs outside the Next bundle and reads it at run time, so an App Platform app needs a scope that includes run time. Empty disables all three. See `docs/infrastructure.md`, "Logs". | No | - |
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | Sends the server logs to another OTLP/HTTP endpoint instead of PostHog, for example a local receiver in a test. | No | PostHog EU |
| `OTEL_SERVICE_NAME` | The `service.name` of the log records. The Notis `start` script sets `notis`. Do not set it at app level: the app and Notis would then send records with the same name. | No | `opencouncil` |
| `STALL_WATCHDOG` | `1` starts the stall watchdog in `telemetry.cjs`. With `DISCORD_WEBHOOK_URL_INFRA` or `DISCORD_WEBHOOK_URL`, each report also sends one alert of at most 600 characters to the channel of the `infra` alerts. See `docs/infrastructure.md`, "Logs". | No | off |
| `STALL_WATCHDOG_THRESHOLD_MS` | How long the main thread must be blocked before the watchdog writes a report. A value below `1000` gives `1000`. | No | `10000` |
| `STALL_WATCHDOG_KILL_AFTER_MS` | When set, the watchdog kills the process with `SIGKILL` this long after it detected a stall that did not end, or when its report is complete, if that is later. `0` never kills. | No | `0` |
| `NEXT_PUBLIC_BUILD_COMMIT_SHA` | The commit the build carries. The `/api/health` route of the app and the one of Notis publish it, and a Discord alert names it. Previews set it from the head commit of the pull request. An App Platform app sets it in its spec from `${opencouncil.COMMIT_HASH}`, with a scope that includes build time, so that the value matches the code that was built. A deployment that does not set it reports a null commit. | No | - |

### Development Configuration
| Variable | Description | Required | Default |
|----------|-------------|----------|---------|
| `DEV_EMAIL_OVERRIDE` | Email address that receives the sign-in emails of the seeded [test users](#test-users), in every environment where it is set. It does not change any other email: see [The mailbox](#the-mailbox-emails-outside-production). | No | - |
| `SEED_ARTIFACT_URL` | Base URL of the published seed artifact, or a local artifact directory, for `npm run seed`. | No | `https://github.com/schemalabz/opencouncil-seed-data/releases/latest/download` |
| `SEED_PG_BIN` | Directory of the PostgreSQL tools that the seed commands use. `npm run seed` takes the 16 client tools (`pg_restore`, `psql`) from it. `npm run seed-pipeline` takes a server with PostGIS from it for `produce` and `verify`. When it is not set, `npm run seed` uses `PATH`. | No | |
| `SEED_DATA_URL` | Legacy JSON seeder only: URL to fetch `prisma/seed.ts` data from if the local file doesn't exist. | No | [link](https://raw.githubusercontent.com/schemalabz/opencouncil-seed-data/refs/heads/main/seed_data.json) |
| `SEED_DATA_PATH` | Legacy JSON seeder only: path to the local data file of `prisma/seed.ts`. | No | `./prisma/seed_data.json` |

### Docker Port Configuration
| Variable | Description | Required | Default |
|----------|-------------|----------|---------|
| `APP_PORT` | Host port for the Next.js application. | No | `3000` (auto-detected) |
| `PRISMA_STUDIO_PORT` | Host port for Prisma Studio (dev mode only). | No | `5555` (auto-detected) |
| `DB_PORT` | Host port for the local PostgreSQL database. | No | `5432` (auto-detected) |

**Note**: By default, the run script automatically detects if these ports are in use and finds the next available port. This makes it easy to run multiple instances simultaneously (e.g., with git worktrees) without manual configuration. You can override this by explicitly setting these variables or using command-line flags. See [Running Multiple Instances](./docker-usage.md#running-multiple-instances) for detailed usage examples.

### Notes: Docker vs Nix local DB credentials
- The `DATABASE_USER` / `DATABASE_PASSWORD` / `DATABASE_NAME` variables are primarily for the **Docker `run.sh`** flow.
- The flake runner (`nix run .#dev`) uses **`OC_DB_*`** for local DB modes so your `.env` can remain remote-oriented without breaking local DB bootstraps.

## Development Features

### Mock Data
The project includes a comprehensive mock data system that is automatically enabled when `NODE_ENV=development`. This is particularly useful for:
- Testing the chat interface without API costs
- Development without a full database setup
- CI/CD pipeline testing

The mock data system provides:
- Simulated AI responses
- Mock speaker segments
- Test subject references
- Realistic streaming behavior

### Test Users
When `NODE_ENV=development`, the application includes a QuickLogin development tool that allows switching between different user accounts for testing authorization scenarios. The seeding process creates the test users, and `npm run seed -- fixtures` creates them on a restored database. The city admin administers every supported city.

### Development Mode
When `NODE_ENV=development`:
- Mock data is automatically enabled
- Additional development features are enabled
- Debug information is shown in the UI
- Mock data can be toggled in the chat interface
- QuickLogin tool is available for testing different user permission levels
- Mobile Preview QR code available next to the DEV panel for phone testing (see [Nix Usage Guide](nix-usage.md#mobile-preview-qr-code-for-phone-testing))
- The app holds its emails in [the mailbox](#the-mailbox-emails-outside-production) and does not send them

### The mailbox: emails outside production

Only production sends emails to their recipients. Staging, the PR previews and local development hold every email except the sign-in emails. `DEPLOYMENT_ENV` decides, through `holdsEmails()` in `src/lib/deployment.ts`. An unknown value holds the emails. When `DEPLOYMENT_ENV` is not set, only `NODE_ENV=development` holds them: a production build sends real emails, for example `npm run start` on a laptop.

- **Read the emails**: a superadmin opens `/admin/mailbox`. It shows each email as its recipient would get it, with its To and CC addresses, its links and its attachments. Production has no such page.
- **Read them as an agent**: the MCP server has `list_held_emails` and `get_held_email`, for a superadmin. Production does not offer them.
- **See an email in a real email program**: "Send a test" on the page of an email sends a copy to the address that you type, and to nobody else. Its subject starts with `[TEST]`. An agent cannot send a test.
- **Storage**: the emails are private files under `held-emails/<host>/` in `DO_SPACES_BUCKET`. The server deletes them after 7 days.
- **Without storage keys**, the app cannot hold an email. It does not send it either, and the flow reports that the email failed. `nix run .#dev` starts a local storage, so it needs no keys.

Sign-in emails go out in every environment, to the address of the person. Only the sign-in email of a seeded [test user](#test-users) goes to `DEV_EMAIL_OVERRIDE`, when the variable is set.

## Production Setup

For production deployment:
1. Set `NODE_ENV=production`
2. Configure all required API keys
3. Set up proper storage configuration
4. Configure contact information

## Security Notes

- Never commit `.env` files to version control
- Keep API keys secure and rotate them regularly
- Use environment-specific values for development and production
- Consider using a secrets management service in production
