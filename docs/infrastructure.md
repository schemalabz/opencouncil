# Infrastructure & Deployment

How OpenCouncil's environments, databases, and services are connected.

## Deployment Topology

```mermaid
graph TB
    subgraph branches ["Git Branches"]
        B_prod["<b>production</b>"]
        B_main["<b>main</b>"]
        B_pr["PR branches"]
    end

    subgraph do_app_platform ["DigitalOcean App Platform"]
        subgraph prod ["Production — opencouncil.gr"]
            app_prod["🌐 Next.js App"]
            notis_prod["💬 Notis<br/><i>notis.opencouncil.gr</i>"]
        end
        subgraph staging ["Staging — staging.opencouncil.gr"]
            app_staging["🌐 Next.js App"]
            notis_staging["💬 Notis<br/><i>notis.staging.opencouncil.gr</i>"]
        end
    end

    subgraph do_droplet ["DigitalOcean Droplet"]
        tasks_prod["⚙️ Tasks Server<br/><i>:3005 (production)</i>"]
        pgsync["🔁 PGSync"]
        jobs["⏰ Scheduled jobs<br/><i>production only</i>"]
        tasks_staging["⚙️ Tasks Server<br/><i>:3006 (staging)</i>"]
    end

    subgraph do_managed_db ["DigitalOcean Managed Databases"]
        db_prod[("🗄️ Production DB")]
        db_notis_prod[("🗄️ Notis DB<br/><i>production</i>")]
        cache[("⚡ Valkey cache")]
        db_staging[("🗄️ Staging DB")]
        db_notis_staging[("🗄️ Notis DB<br/><i>staging</i>")]
    end

    subgraph preview_droplet ["Preview Droplet (NixOS)"]
        app_preview["🌐 PR Previews<br/><i>pr-N.opencouncil.dev</i>"]
        db_preview[("🗄️ Isolated DB<br/><i>every app PR</i>")]
        storage_preview["☁️ Preview storage<br/><i>storage.opencouncil.dev</i>"]
    end

    subgraph local ["Local Development"]
        app_local["🌐 Next.js Dev Server"]
        db_local[("🗄️ Local DB<br/>Nix / Docker")]
        db_dev[("🗄️ Remote Dev DB")]
    end

    es["🔍 Elasticsearch"]
    spaces["☁️ DO Spaces + CDN<br/><i>data.opencouncil.gr</i>"]
    external["🔌 External APIs<br/><i>ElevenLabs · Pyannote · Claude · Mux</i>"]

    B_prod -->|"DO App Platform<br/>(auto-deploy)"| prod
    B_main -->|"DO App Platform<br/>(auto-deploy)"| staging
    B_pr -->|"GitHub Actions<br/>(Nix build + SSH)"| app_preview

    app_prod --- db_prod
    app_prod --- cache
    app_prod --- es
    app_prod --- spaces
    app_prod <-->|"API + callbacks"| tasks_prod
    tasks_prod --- spaces
    tasks_prod --- external
    app_prod <-->|"API + MCP"| notis_prod
    notis_prod --- db_notis_prod
    db_prod -->|"replication"| pgsync
    pgsync -->|"index"| es
    jobs -->|"/api/cron/*"| app_prod

    app_staging --- db_staging
    app_staging <-->|"API + callbacks"| tasks_staging
    tasks_staging --- spaces
    tasks_staging --- external
    app_staging <-->|"API + MCP"| notis_staging
    notis_staging --- db_notis_staging
    app_staging -.-|"read-only"| es
    app_preview --- db_preview
    app_preview --- storage_preview

    app_local --- db_local
    app_local -.- db_dev

    db_prod -. "copy_db.sh<br/>(readonly role)" .-> db_staging
    db_prod -. "copy_db.sh<br/>(readonly role)" .-> db_dev

    style do_app_platform fill:#f5f5f5,stroke:#999,color:#333
    style prod fill:#fee,stroke:#c62828,color:#333
    style staging fill:#fff3e0,stroke:#ef6c00,color:#333
    style do_droplet fill:#f5f5f5,stroke:#999,color:#333
    style do_managed_db fill:#f5f5f5,stroke:#999,color:#333
    style preview_droplet fill:#e3f2fd,stroke:#1565c0,color:#333
    style local fill:#e8f5e9,stroke:#2e7d32,color:#333
```

> **Diagram legend:** Solid lines (──) are runtime connections. Dashed arrows (╌╌>) are manual or scripted data flows. A dashed line with no arrow is an optional or a read-only connection. An arrow from a branch shows how it deploys. The diagram leaves out the services that the app and Notis call directly: Resend, Bird, Mapbox, Google and PostHog.

## Environments

| Environment | URL | Branch | Database | Tasks Server |
|-------------|-----|--------|----------|-------------|
| **Production** | opencouncil.gr, and the domain of each other realm (`src/lib/realm.ts`) | `production` | Production DB (DO Managed PostgreSQL) | tasks.opencouncil.gr (`:3005`) |
| **Staging** | staging.opencouncil.gr | `main` | Staging DB (DO Managed PostgreSQL) | tasks.staging.opencouncil.gr (`:3006`) |
| **PR Previews** | pr-N.opencouncil.dev | PR branch | Its own DB on the preview droplet, from the seed data | The staging one, or [a linked tasks preview](#preview-task-linking) |
| **Local** | localhost:3000 | any | Local (Nix/Docker) or Remote Dev DB | `TASK_API_URL` of the `.env` |

Notis ([`services/notis`](../services/notis/README.md)) is the WhatsApp agent for readers. It is a second service of the production and the staging app, with its own address and its own database. It reads the database of the app through read-only views.

## How Deployments Work

**Production & Staging** are deployed via [DigitalOcean App Platform](https://www.digitalocean.com/products/app-platform). Both environments are configured to auto-deploy when their respective branches are pushed — `production` for opencouncil.gr, `main` for staging.opencouncil.gr. App Platform builds and deploys the app and Notis together; no workflow of this repo does. `.github/workflows/ci.yml` only checks pull requests. The app specs live in the DigitalOcean dashboard, not in the repo.

**PR Previews** are deployed to a NixOS droplet managed by [nix-openclaw](https://github.com/schemalabz/nix-openclaw), with the [pr-previews](https://github.com/schemalabz/pr-previews) module, via GitHub Actions workflows in this repo (`.github/workflows/preview-deploy.yml` and `preview-cleanup.yml`). The workflow builds the app with Nix, pushes to Cachix, then SSHs into the droplet to create the preview. Every app preview gets a PostgreSQL cluster on the droplet. The packaged seed command loads the verified subset from [opencouncil-seed-data](https://github.com/schemalabz/opencouncil-seed-data/releases). Preview startup always uses its generated local database URL. See [guides/preview-deployments.md](./guides/preview-deployments.md) for the full setup.

**Tasks Server** (opencouncil-tasks) runs on a DigitalOcean droplet — both the production (`:3005`) and staging (`:3006`) instances run on the same machine. A push to `main` of the opencouncil-tasks repo deploys staging, and a push to `production` deploys production. Its `ops/crontab` is the schedule of the production host: the calls to `/api/cron/*`, the checks of PGSync and the database WAL, and the Docker cleanup. Staging has no scheduled jobs. See [`docs/deployment.md`](https://github.com/schemalabz/opencouncil-tasks/blob/main/docs/deployment.md) and [`docs/scheduled-jobs.md`](https://github.com/schemalabz/opencouncil-tasks/blob/main/docs/scheduled-jobs.md) there.

**PGSync** runs next to the production tasks server and copies the production database to Elasticsearch. A deploy of the tasks server does not touch it: [`/es-deploy`](../.claude/skills/es-deploy/SKILL.md) does.

### Preview Task Linking

PR previews can be linked to an opencouncil-tasks preview for end-to-end testing. Add this HTML comment to your PR body:

```
<!-- preview-link: tasks=<TASKS_PR_NUMBER> -->
```

When the preview is created, the `opencouncil-preview-create` script detects this and configures the preview's `TASK_API_URL` to point to the linked tasks preview instead of the shared staging tasks server. This allows testing changes across both repos in isolation.

## Logs

- **PostHog Logs** (production and staging): `npm run production:start` starts Next with `node --require ./telemetry.cjs`. It sends two kinds of record to the project that `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN` names, the same project as the browser's events. The variable must be set at run time, not only at build time:
  - one record for each console call, with its level;
  - one record for each request, except a successful `/api/health` check: the method, the path, the route (`http.route`, for example `/[locale]/[cityId]/[meetingId]`), the status, the duration, the user agent, and the client address;
  - one `[runtime]` record every 5 minutes for each instance, with the event name `process.runtime.sample` (the `event_name` column in PostHog). App Platform reports only the memory of the whole container. This record separates the V8 heap from the memory outside it, and shows the cost of garbage collection. Its attributes are numbers: the resident memory (`memory.rss_mb`, `memory.rss_percent` of `memory.total_mb`), the heap (`memory.heap_used_mb`, `memory.heap_total_mb`, `memory.heap_limit_mb`, the old space and the large object space), the memory outside the heap (`memory.external_mb`, `memory.array_buffers_mb`, `memory.malloced_mb`), the garbage collection of the 5 minutes (`gc.count`, `gc.major_count`, `gc.ms`, `gc.max_pause_ms`), the event loop delay (`event_loop.delay_p50_ms`, `_p99_ms`, `_max_ms`), the CPU time (`cpu.percent` of one core), the requests (`requests.count`, `requests.in_flight`), `process.active_resources` and `process.uptime_s`. The record is a `warn` from 85% of the instance memory up.

  The route comes from Next's built-in OpenTelemetry tracing. Next turns it on because `telemetry.cjs` registers a tracer globally. Its own spans, about 20 per request, are not exported; `telemetry.cjs` reads only the route that Next writes onto the request span.

  Every record also carries the container (`service.instance.id`) and the build's commit (`service.version`, from `NEXT_PUBLIC_BUILD_COMMIT_SHA`).

  Notis loads the same preload: its `start` script (`npm start -w notis`) sets `OTEL_SERVICE_NAME=notis`. Notis gets the token from the same app-level variable, so the variable must reach the `notis` component at run time too.

  **One project, many services.** Every service sends its logs to the same PostHog project for its environment: production to OpenCouncil, staging to Staging OpenCouncil. Two OpenTelemetry resource attributes tell the records apart. PostHog's Logs page filters on both.

  | `service.name` | Service | Set by |
  |---|---|---|
  | `opencouncil` | The app | the default of `telemetry.cjs` |
  | `notis` | Notis (`services/notis`) | `OTEL_SERVICE_NAME` in its `start` script |
| `opencouncil-tasks`, `pgsync`, `redis` | The task server and the two services next to it | the log collector of opencouncil-tasks |
| `opencouncil-jobs` | The scheduled jobs of the task server host | the same collector |

  `deployment.environment.name` is `production` or `staging` (`DEPLOYMENT_ENV`, else `NODE_ENV`). Set `DEPLOYMENT_ENV` on the `notis` component of each App Platform app. Without it, the value comes from `NODE_ENV`, which is `production` on staging too.

  A new service gets its own row before it sends logs. Its name is the name of its App Platform component or its repository, in lower case. It sets `service.name` and `deployment.environment.name` itself. It also follows the rules of "Personal data" below before it starts to send logs.

  The client address comes from App Platform's `do-connecting-ip` header. A request without it, which did not pass the App Platform edge, gets the address of the socket's peer, never the first `X-Forwarded-For` entry. A request that the client aborts, or that fails before it has a status, is a `warn` record with `aborted: true` and no status. The console lines of a request share its trace id and its span id.

  `telemetry.cjs` keeps each request to PostHog under its 2 MB limit: a batch has at most `MAX_BATCH_RECORDS` records, a record body is cut to `MAX_BODY_BYTES` once JSON-escaped, and an attribute value to `MAX_ATTRIBUTE_CHARS` characters. Both PostHog projects keep logs for 90 days, which is the retention that the privacy policy states for server logs. This is a custom retention in the Logs settings of each project. The default is 14 days.
- **stdout**: the same console lines, the `[runtime]` lines, and two short `[request]` lines for each request, without the client address. The first line comes when the request starts, the second when it ends. Both carry the request's span id, for example `[request] cf4f9f1b32e0faad start GET /el`. A request that stalls the server has only the first line. App Platform keeps the last output of a crashed instance (`doctl apps logs <app> opencouncil --type run_restarted`). To find the request in PostHog, filter `span_id` on the full id; PostHog does not match a part of it.
- **Better Stack**: production stdout, through the App Platform log destination of the `opencouncil` service.
- **Paths**: request records and lines take the path from the request line, remove the query string, and redact credentials in the path (`/mcp/mcp_…`, `/api/join/…`). `src/lib/utils/logSafePath.cjs` holds the one list for `telemetry.cjs` and for the app.
- **Personal data**: nothing masks log output. The code keeps personal data out of log lines where they start:
  - Every Prisma client rewrites its errors without the arguments of the call: the app's (`createPrismaClient`) and the two Notis clients (`notisDb()`, `mainDb()`). They use `withErrorsWithoutArguments` from `@opencouncil/ui/lib/prisma-errors`. Prisma emits an error event for a query that fails in the engine, so an error that the code expects and handles, such as a unique constraint race, also writes a `prisma:error` line at error level. A validation error that the client raises before the query writes no `prisma:error` line. The Notis clients, as the app's client, also write Prisma's warnings to stdout as `prisma:warn` lines.
  - A Bird error keeps Bird's code and message, and the field names in its `details` without their values, with any phone number hidden (`birdErrorReason` in `@opencouncil/ui/lib/bird-sms`). Bird can repeat the request in the body, with the number, the reader's name and the text. The reason goes to the console, the alerts and the stored failure reason. A failure reason from a delivery webhook hides numbers too.
  - The Anthropic clients of the app (`src/lib/ai.ts`) and of Notis write only the SDK's log messages, never the request or the response that come with them, at every `ANTHROPIC_LOG` level. They use `messageOnlyLogger` from `@opencouncil/ui/lib/anthropic-logger`; a new client must take it too. The app's error for an answer that is not valid JSON does not quote the answer. Notis removes the model's tool input from the SDK's error for a tool input that is not valid JSON.
  - `executeElasticsearchWithRetry` removes the query from Elasticsearch errors.
  - A lint rule (`personalDataInLogSelectors` in `eslint.shared.mjs`) checks console calls, in `.cjs` files too. The app, the shared packages (`packages/*/src`) and Notis share it. It refuses a name of a contact field or a password, such as `email`, `phone` or `password`, in the arguments of the call. In Notis it also checks `alert()`, which writes to the console and to Discord, and `notify()`, which posts to Discord and logs only the result. It checks them under the names that a file imports them as (`sendAlert`, `sendNotify`), as a method (`deps.alert?.()`), and as the alert that `webhookAlert()` returns. In the app it checks the `subject` of an alert, which goes to [the log of alerts](./admin-alerts.md#the-log-of-alerts). In Notis it also refuses the fields of a reader: `userName`, `profileText`, `memory`, `e164` and `readerWords`.
  - `tests/integration/log-personal-data.test.ts` runs the app's paths with canary values.

  Two PostHog settings find a line that still leaks:
  - Project settings → Logs → **Scrub PII in Logs at ingestion** is on. PostHog replaces email addresses, bearer tokens, and the values of attributes such as `email` or `token` with `{{REDACTED}}`. It does not find phone numbers, names or addresses.
  - A log alert, **Personal data in logs**, fires on one matching record in 60 minutes. Its filter is Message matches regex `\{\{REDACTED\}\}|\+[1-9][0-9]{9,14}|(^|[^0-9])69[0-9]{8}([^0-9]|$)`, which is the scrubbing marker, an international phone number, or a Greek mobile number. PostHog cannot send it to Discord, so `/dpo-check` reads its history each month.

  When the alert fires, fix the log line in the code. The same line is also in Better Stack, which does not scrub.
- **Stall watchdog** (off by default): a stalled instance writes no more log lines. With `STALL_WATCHDOG=1`, `telemetry.cjs` starts a worker thread (`stall-watchdog.cjs`, `stall-watchdog-worker.cjs`) that watches a heartbeat of the main thread. When the heartbeat stops for `STALL_WATCHDOG_THRESHOLD_MS` (default 10,000 ms, minimum 1,000 ms), the worker writes a report. In 6 days of production `[runtime]` samples, the longest event loop delay was 3.5 s. A process writes at most 3 reports.

  The report is a set of lines that start with `[stall]`, in this order:
  - `detected`: the report id, how long the main thread is blocked, the uptime;
  - one `request` line for each request in flight, oldest first, then the summary line `requests in flight: …`. The requests come from the hooks of `telemetry.cjs`, so they need `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN`. Without it, the line is `requests: not recorded (telemetry is off)`;
  - `process`: `VmRSS`, `VmSize`, the number of threads and of memory mappings, from `/proc`;
  - the CPU time of each thread in a window of about 2 s, in clock ticks at 100 Hz (the header gives the ticks of one core), busiest first. A thread that started in the window shows `new`;
  - the JavaScript stack of the main thread, top 25 frames, or `main thread did not pause`. The stack step is skipped above 85% memory (`no stack: memory at …`), because `Debugger.enable` can cost about 140 MB;
  - `recovered after N ms`, or `killing the process` with `STALL_WATCHDOG_KILL_AFTER_MS`. The kill comes when the report is complete: at the configured time, or up to 17 s after the detection when the deliveries and the pause wait for their timeouts, and then up to 6 s for the delivery of the kill line. The kill is a `SIGKILL`: it drops the requests in flight on the instance, so a request that can block the main thread for that long can then restart the instance.

  The worker writes each line to stdout. With `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN`, it also sends the lines as log records to the endpoint of `telemetry.cjs`, with the attribute `stall.report_id`. It sends them in three parts, in the order of the risk of each step: first `detected` and the requests, which need only shared memory; then `process` and the threads, which read `/proc`; then the stack, because the stack step can crash a broken process. The last line that arrived tells how far the worker came. With `DISCORD_WEBHOOK_URL_INFRA` or `DISCORD_WEBHOOK_URL`, it posts one alert of at most 600 characters, without request paths, to the channel of the `infra` alerts, with the first part.

  How to read a report:
  - A stack: the main thread runs JavaScript. The top frames name the function.
  - No stack, and a thread with CPU time: the time is in native code. The thread name tells where: `MainThread` (a synchronous native call, the garbage collector), `libuv-worker` (the thread pool), `libvips worker` (images). Prisma 7 has no thread of its own: its query compiler is WebAssembly and runs in `MainThread`. A report from a release with Prisma 5 can also show `tokio-runtime-w`, which is the native query engine of Prisma 5.
  - No report, while App Platform shows 100% CPU: the worker did not run, or its output did not leave the instance.

  In PostHog: `SELECT timestamp, body FROM logs WHERE body LIKE '[stall]%' ORDER BY timestamp`.
- **What the logs miss**:
  - PR previews (`node server.js`) and Docker (`npx next start`) do not load `telemetry.cjs`.
  - A request that Node itself refuses, for example a request line with raw non-ASCII characters, gets a 400 before any code runs. It leaves no record and no line.
  - A SIGTERM before Next has registered its own handler stops the process without a flush. Every later exit waits up to 2 s for the last records.
  - An uncaught exception ends the process without `process.exit`, so its last records do not reach PostHog. Its stack is in stdout. `telemetry.cjs` adds no handler of its own, so that it does not change how Next handles the exception.
  - When PostHog is slow, the exporter keeps at most 2,048 records in memory and drops the rest without a message. stdout still has them.

## Application Architecture

Two repositories:

| Repository | Role | Stack |
|------------|------|-------|
| **opencouncil** (this repo) | Web app, API, database schema, and Notis in `services/notis` | Next.js, Prisma, PostgreSQL + PostGIS |
| **opencouncil-tasks** | Heavy processing (transcription, AI, media), PGSync, the scheduled jobs of production | Express, Node.js |

The app queues a task in the database and sends a request to the tasks server. The tasks server does the work (calling external APIs) and POSTs results back to the app via a callback URL. See [task-architecture.md](./task-architecture.md) for details. For the full meeting processing pipeline, see [guides/meeting-lifecycle.md](./guides/meeting-lifecycle.md).

## File Storage

The app stores the files that people upload in the `townhalls-gr` Spaces bucket: agendas, recordings, decisions that are not on Diavgeia, logos and images.

Two environments have their own storage, and hold no key for Spaces:
- **Local development.** With a local database, `nix run .#dev` starts a storage server (SeaweedFS). See [nix-usage.md](./nix-usage.md#file-uploads).
- **PR previews.** They share one storage server on the preview host. See [guides/preview-deployments.md](./guides/preview-deployments.md#file-storage).

Both servers use path-style addresses: `{endpoint}/{bucket}/{key}`, where Spaces has `https://{bucket}.{endpoint host}/{key}`. `DO_SPACES_PATH_STYLE=true` selects this form. Public media of production stay readable there, because a file address in the seeded data names the production bucket.

A meeting file (an agenda, a recording or a decision) goes from the client straight to the bucket, with URLs that the app signs:
- `UPLOAD_KINDS` in `src/types/upload.ts` lists the kinds, the formats that the task server reads for each, and their size limits. An agenda is a PDF or a .docx of at most 20 MiB. A decision is a PDF of at most 20 MiB. A recording is a video (.mp4, .mov or .mkv) or an audio file (.mp3, .wav, .m4a or .aac) of at most 40 GiB.
- `startUpload()` in `src/lib/uploads.ts` names the file `uploads/{cityId}_{body}_{meeting}_{kind}_{random}.{ext}` and signs the upload. A file of at most 1 GiB goes up in one PUT. The PUT sends `x-amz-acl: public-read`, which makes the file public. The header is a part of the signature, so the bucket refuses a PUT without it (403). The minutes of a meeting (kind `municipalMinutes`) are the exception: they stay private, because a municipality can give us minutes that it does not publish. The fixFromMinutes request carries a signed URL for them, which expires after 24 hours. The app signs only a file that an upload for the same meeting made (`isMeetingUpload()`), because the editors of a meeting can read the request of its task. The key of the minutes carries a digest of the exact city id, meeting id and kind before the random part, and `isMeetingUpload()` compares that digest. The readable name does not identify the meeting, because the ids `m.a` and `m-a` give the same name. For this reason, `startUpload()` refuses minutes with no meeting id, and the meeting form and `create_upload_url` upload minutes only for a meeting that exists. A bigger file goes up in parts of 1 GiB, and `completeUpload()` joins them after the client sends every part. Each signed URL binds the size of its file or part, so the bucket refuses a PUT of another size (403).
- The browser calls `POST /api/upload/start` and `POST /api/upload/complete` from the link-or-file field. An MCP client calls `create_upload_url` and `complete_upload`.

The browser sends its PUTs to the bucket from the page's origin, so the bucket's CORS rules must allow that origin. On 2026-10-29 the rules of `townhalls-gr` allowed `https://opencouncil.gr`, `https://staging.opencouncil.gr`, `https://opencouncil.rs`, `https://opencouncil.fr` and `http://localhost:3000`. A browser upload from the domain of another realm fails until its origin is added.

A multipart upload that a client starts and never completes keeps its parts in the bucket, and they are billed. A lifecycle rule with `AbortIncompleteMultipartUpload` on the bucket removes them.

Outside production, the bucket also holds the emails that the app does not send, under `held-emails/<host>/`. The files are private, and the server deletes them after 7 days. See [The mailbox](./environment-variables.md#the-mailbox-emails-outside-production).

`uploadFile()` in `src/lib/s3.ts` stores logos and images that the server receives in a form. It names each file with a random UUID.

## Backups

DigitalOcean backs up the whole database cluster, with point-in-time recovery. SnapShooter also dumps the `production` and `notis-production` databases to the `opencouncil-db-backups` Spaces bucket. To restore those dumps locally and check that they work, use the [`test-backup`](../.claude/skills/test-backup/SKILL.md) skill.

The Notis job connects as the read-only role `notis_backup`. DigitalOcean does not store its password, so a password reset in the DigitalOcean panel stops the job until SnapShooter has the new password.

## Known Limitations

**Search runs against a single production Elasticsearch index.** Staging points at that same index read-only; since the staging database is hydrated from production, the index approximately matches it, and search drops hits that don't resolve against the database — so data edited on staging does not appear in staging search results. Previews and local development have no search. Setup, drift semantics, and what staging does not cover: [elasticsearch/README.md](../elasticsearch/README.md#staging).
