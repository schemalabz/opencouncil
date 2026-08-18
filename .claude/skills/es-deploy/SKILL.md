---
name: es-deploy
description: Reconcile the production Elasticsearch infrastructure (ingest pipeline, index and alias, PGSync schema and daemon, PostgreSQL views) to the state committed in the repository. Run after merging any change under elasticsearch/, or any time to detect and repair drift.
disable-model-invocation: true
---

# es-deploy: reconcile production Elasticsearch to the repository

The repository is the desired state. The live systems — the cluster, the deployed schema, the production database views, the PGSync daemon — are the actual state. This skill observes both, plans the difference, and applies it in a fixed order. Because it reconciles rather than replays a changelog, it is also the repair tool: it converges from any starting state, including drift nobody remembers creating.

Every procedure it references lives in `elasticsearch/README.md`, sections "Versioned indices and the alias", "Deploying a Schema Change", and "Configure the Ingest Pipeline" — read those first. The deletion probe lives in the pgsync-test skill. This file adds only the orchestration: what to observe, how to decide, and in which order to act.

## Hard rules

1. **Interactive only.** Refuse to run without a terminal that can confirm. Never run this skill headless, from cron, or inside a workflow.
2. **Deploy only released state.** `elasticsearch/` must be identical between `$REMOTE/main` and `$REMOTE/production` (the release sits in the middle of the sequence — if they differ, the plan states which steps wait for the release). The local checkout matches that state, with no uncommitted changes under `elasticsearch/`, and CI (the schema-invariants test) is green on it.
3. **Print the target triple before any write**: `ELASTICSEARCH_URL`, the resolved real index name, and the `DATABASE_URL` host+database. Nothing ties the index to the database; a mismatch looks like an ordinary run and corrupts the production index.
4. **The canonical order is fixed.** Observation decides *which* steps apply; it never reorders them: lint → pipeline → views → schema+daemon → bootstrap → verify → swap → cleanup. The phases of this file are in that order — execute top to bottom, never ahead.
5. **Never round-trip `schema.json` through a JSON parser.** The file is hand-formatted; edit it with targeted text substitutions only. The versioned index name lives in the repository `schema.json` and a rebuild bumps it by commit — there is no out-of-band stamping.
6. **Start with an env inventory.** State which file provides what before using any of it: the opencouncil `.env` provides the cluster URL, the ES API key (verify its *shape*: combined base64 vs id+secret pair — both formats have existed), and read-only DB URLs; the tasks host `.env` provides the daemon's `PG_URL` and `SCHEMA_URL`. Locate variables by name, never by line number — the file gets reshuffled.

## Setup

Resolve the remote first. Every later ref in this file reads `$REMOTE`.

```bash
# Use 'upstream' if it exists, otherwise 'origin'. The name varies by contributor setup.
git remote | grep -q upstream && REMOTE=upstream || REMOTE=origin
echo "Using remote: $REMOTE ($(git remote get-url $REMOTE))"
git fetch $REMOTE main production
```

Prefer `$REMOTE/main` and `$REMOTE/production` over the local branch names. In a repo that works in worktrees, the local `main` and `production` are often stale.

## Phase 1 — Observe (read-only)

Collect the actual state. All credentials come from `.env` (cluster) and the tasks host (`ssh root@134.122.74.255`, container `opencouncil-tasks-pgsync-1`, `SCHEMA_URL` in `/root/opencouncil-tasks/.env`).

| What | Desired (repo) | Actual (live) |
|---|---|---|
| Alias → real index | logical name `subjects` | `GET /_alias/subjects`. If `subjects` is still a real index, the one-time alias transition (README) has not happened yet — every rebuild plan must include it |
| App key privileges | every app key (production, staging, preview) has `read` and `view_index_metadata` on `subjects` and `subjects-*` (README "The app's API key") | `GET /_security/api_key?active_only=true`, read each app key's `role_descriptors` — an empty `{}` inherits the owner's privileges. A key without `view_index_metadata` fails the mapping read with no error in search results, so a rebuild that changes the model must not proceed until every app key passes |
| Ingest pipeline | `elasticsearch/pipeline.json` | `GET /_ingest/pipeline/strip-refs`, compare normalized JSON |
| Mapping | the `mapping` block in `schema.json` | `GET /<real-index>/_mapping`: field set and declared types, ignore `_meta` |
| Deployed schema | `schema.json` at the released ref | `curl $SCHEMA_URL` (serves the **production branch**), diff against `git show $REMOTE/production:elasticsearch/schema.json` — and against `main` to see what a release would deploy |
| Views | `views.sql`, applied by the `essync_` Prisma migrations | compare the view list and the definitions in `pg_views` with `views.sql`; the `readonly` role can read `pg_views.definition`, though it cannot select from the views. A missing or stale view means the database is behind on migrations, or somebody changed a view by hand. The repair is a release, never a `psql` write |
| Daemon | running the image that `opencouncil-tasks/docker/pgsync/` builds, never `toluaina1/pgsync:latest` | `ssh … docker ps`, `docker inspect --format '{{.Config.Image}}'` and `pip show pgsync` in the container. The upstream image lacks the fix that makes every indexed column of a table notify (README "What syncs live", rule 4). The fix acts only through a bootstrap, which builds `_view`: `SELECT columns FROM _view WHERE table_name = 'CouncilMeeting'` must include `released` and `name`. The image comes from the tasks checkout on the host: `git -C /root/opencouncil-tasks describe --tags` and the `pgsync` service in its `docker-compose.yml`. Env is baked at container creation — use `--force-recreate` after any `.env` change |
| Crash check | the job `check-pgsync` in `/etc/cron.d/opencouncil-tasks`, next to `check-wal`. Each production deploy of opencouncil-tasks installs that file from its `ops/crontab` (its `docs/scheduled-jobs.md`) | `ssh … cat /etc/cron.d/opencouncil-tasks`. When the file does not exist, the host runs a release from before `ops/crontab`, and `ssh … crontab -l` has the two checks. Docker restarts a crashed daemon within seconds, so without this check a crash loop stays invisible |
| View ownership | every view owned by the migration user (`readandwrite`) | `SELECT viewname, viewowner FROM pg_views` — a view owned by anyone else blocks every migration that replaces or drops it |
| pgsync role membership | `pgsync` is a member of `readandwrite` | `SELECT pg_has_role('pgsync','readandwrite','member')` — bootstrap drops triggers, which requires table ownership |
| Default privileges | pgsync-created objects auto-grant the app | `SELECT * FROM pg_default_acl` — the rule that keeps `_view` readable across bootstraps (see README "Production roles") |
| PGSync redis | one `queue:<db>_<index>:*` set for the current index | inspect the keyspace (`redis-cli --scan`) before touching anything |
| Slots | one slot for the current index | `SELECT slot_name, active, wal_status FROM pg_replication_slots` on the production DB — flag slots for indices that no longer exist (they retain WAL forever) |
| Pending migrations | — | `git log $REMOTE/production..$REMOTE/main -- prisma/migrations/` plus a grep of those migrations for `DROP COLUMN`/`ALTER COLUMN` on tables the views read |

Print the full observation table before planning.

## Phase 2 — Plan

Derive the action set from the drift, then order it canonically:

- **No drift anywhere** → report "in sync", stop. This is a valid and common outcome.
- **The release is the middle of every schema-carrying sequence** (`SCHEMA_URL` serves the production branch): a pipeline change goes before it, the views ride it as `essync_` migrations, and daemon/bootstrap/swap follow it. The plan states the split explicitly.
- **Mapping drift** (any kind — new fields, changed types, embedding or analyzer changes, dynamic-mapping damage) → **rebuild**: new versioned index `subjects-YYYY-MM` per the README's "Versioned indices and the alias". There is no in-place mapping path: the mapping block only applies at index creation, and a rebuild is cheap enough that maintaining a second path is not worth its hazards.
- **Pipeline drift** → `PUT` from `pipeline.json` (idempotent).
- **Deployed-schema drift** (SCHEMA_URL serves something other than the repo's released schema.json) → the schema travels by release; plan a release and a daemon recreate, never an out-of-band edit.
- **Daemon image drift** → the image travels by the tasks repository. If the host's checkout still names another image, plan an opencouncil-tasks release (`/release` there, which deploys production) **before** the daemon step. That deploy rebuilds only the `app` service, so the running daemon keeps its old image until this skill recreates it.
- **No crash check on the host**, in neither place → the schedule travels by the tasks repository. Plan an opencouncil-tasks release. When that release is already deployed, look at the warnings of its deploy job and run `scripts/install-jobs.sh --check` in `/root/opencouncil-tasks`. Never add a check to root's crontab: the job then runs two times, and the next deploy installs no jobs. A crash check that is already installed alerts during a planned daemon stop: say so in the plan.
- **Daemon image drift, or a `_view` without the watched columns, and no rebuild planned** → plan the setup refresh in opencouncil-tasks `docs/pgsync-setup.md` ("The PGSync Image", step 4). A recreated daemon keeps the old `_view`, so the fix stays inactive until a bootstrap builds it again. A rebuild runs a bootstrap and needs no refresh.
- **A view change that changes the shape of a view the running schema references** → the release applies it, so plan the daemon stop before the release; the daemon comes back as part of the schema+daemon step.
- **A rebuild** additionally plans: bump the index name in `schema.json` by commit (+ release, since `SCHEMA_URL` serves production), delete the old index's `queue:*` redis keys by name (never `FLUSHALL` without inspecting the keyspace), bootstrap into the new index, verify it, alias swap, then drop the old slot and redis keys at the swap — the previous index itself stays for the validation window (Phase 7).
- **Views arrive with the release** (#638): the `essync_` migrations apply `views.sql` to every database at build time. This skill observes the views and reports drift. It never writes them.

Present the plan as a numbered list with the reason for each step.

## Phase 3 — Confirm

Show the plan and the target triple (rule 3). Proceed only on an explicit interactive yes. If any write targets an index other than the one the alias resolves to (rebuilds do), say so explicitly. State the **staleness window**: from the daemon stop until the alias swap, search serves the current index without updates — give the operator the expected span (bootstrap + verify + release) so they can time the run.

## Phase 4 — Execute

Run only the planned steps, always in this order:

1. **Lint** — re-assert the schema invariants (`npx jest src/lib/search/__tests__/schema-invariants.test.ts`). CI already guards this; the re-run is belt-and-braces for a stale checkout.
2. **Pipeline** — `PUT` from `pipeline.json` (README "Create or Update the Pipeline"), then verify with `_simulate`.
3. **Views** — confirm the release applied them: the `pg_views` definitions match `views.sql`, and `_prisma_migrations` holds the newest `essync_` migration. A mismatch stops the run — do not repair it with `psql`.
4. **Schema + daemon** — the schema reaches the daemon from the production branch (merge → release), then recreate the daemon (`docker compose up -d --build --force-recreate pgsync` — a plain restart keeps env baked at creation, and `--build` makes the image match the checkout). On a rebuild: delete the old redis keys first, run the documented `--bootstrap` command, and monitor progress by the target index's `_count`, not the log — the status line stays silent until the initial pull completes.
5. **`_view` check** — after any bootstrap, verify the app user appears in `SELECT relacl FROM pg_class WHERE relname='_view'`. The default-privileges rule makes this automatic; its absence means the rule was lost and app writes are failing right now. Also verify the watched columns (the Daemon row).
6. **Crash check** — when the plan has it, wait until the opencouncil-tasks release is deployed, then see a run of `check-pgsync` in `job-logs/jobs.log` within 10 minutes. The first run only records the state.

The alias swap is **not** part of this phase — it comes after Phase 5 verification and the release-liveness check below.

## Reading a restarted daemon

- After a restart the daemon resumes from its Redis checkpoint: on the pinned image an idle restart writes no documents. A daemon started without a checkpoint (new Redis, cleared keys) runs a **full catch-up pull** — up to the entire corpus at the daemon's chunk size — before it prints its first status line, and the log is silent for the whole pull.
- **Do not restart a silent daemon before checking whether it is working.** A restart discards the pull's progress and starts over. Distinguish working from wedged with evidence: `pg_stat_activity` shows its cursor (`FETCH FORWARD …`, `ClientRead` = server waiting on the client), and the container's sockets show the truth — `nsenter -t <container-pid> -n ss -tnp`: a draining `Send-Q` and climbing `bytes_sent` mean it is uploading to Elasticsearch; a frozen `Send-Q` across samples means it is wedged.
- A full re-sync can re-embed the corpus on the Elastic Inference Service, which bills per token (README "Measuring inference"). Read the tokens off the usage page rather than assuming a re-sync is free.

## Phase 5 — Verify

Run the README's "Verify" block in full: mapping-vs-repo diff, `terms` aggregation on every declared keyword field, semantic query sanity, a new field read from a document that predates the change, `_count` (not `_cat`). Then the **deletion probe** against production, exactly as the pgsync-test skill describes it — a throwaway row with a `test-` id, deleted within a minute, with the daemon counters read while it runs. If sizing questions come up, measure inference honestly (README "Measuring inference").

## Phase 6 — Alias swap

Only after Phase 5 passes **and the released app is live**. Being live is not implied by the migration having run — migrations execute at build *start*; verify the deployment itself:

```bash
doctl apps list                          # find the production app id
doctl apps list-deployments <app-id>     # the top row must be Phase ACTIVE, not DEPLOYING
```

An old app can carry queries the new index no longer supports, so the swap always waits for `ACTIVE`. Then the atomic `_aliases` call (README "Versioned indices and the alias"), and a live search through the production site as the final end-user check.

## Phase 7 — Cleanup and record

- Immediately after the swap: drop the previous index's replication slot and its Redis keys. The slot has no rollback value (rolling back is an alias swap; the previous index serves as-is) and an active cost — an unconsumed slot retains WAL at the database's full write rate.
- The previous index itself is the rollback lever and costs storage only: **never delete it in the same run as the swap.** It stays through a validation window; a later `/es-deploy` run's observation flags it and deletes it once the new index has held for that window. Keep at most one previous index.
- Re-check `pg_replication_slots` for orphans. The WAL monitor (`check-wal.sh`, 4-hourly job on the tasks host → `job-logs/jobs.log` and the PostHog service `opencouncil-jobs`, Discord alerts) discovers slots by iteration, so it follows index renames on its own — its log is also the retention record if a slot was ever left behind.
- Report the deploy: what drifted, what was applied, verification results, and anything left deliberately (an old index in its validation window). If the deploy was part of a release, this report belongs in the release thread.
