---
name: release
description: Merge source branch (default main) to production, create a CalVer release, and generate release content (GitHub release notes, Discord announcement)
disable-model-invocation: true
argument-hint: "[dry-run] [from:<branch>] | <ref>..<ref>"
---

# Release

Merge a source branch into production, tag a CalVer release, and generate release content for multiple channels.

## Arguments

- `$ARGUMENTS` — optional, space-separated tokens:
  - `dry-run` — generate content without merging, tagging, or publishing
  - `from:<branch>` — override the source branch (default: `main`). Examples: `from:staging`, `from:develop`
  - `<ref>..<ref>` — generate content for an arbitrary git range. Implies dry-run — no merge, tag, or publish. Examples:
    - `abc123..def456` — between two commits
    - `2026.4.1..2026.4.2` — between two tags
    - `2026.4.2..HEAD` — from a tag to current HEAD
  - *(empty)* — full release: main → production merge, tag, GitHub release, content generation

Tokens can appear in any order. `from:<branch>` is ignored when an explicit `<ref>..<ref>` range is given.

## Setup

Runs first in every mode, including dry-run — everything downstream reads `$REMOTE`, and a stale remote-tracking ref would quietly release the wrong commits.

```bash
# Use 'upstream' if it exists, otherwise 'origin' — varies by contributor setup
git remote | grep -q upstream && REMOTE=upstream || REMOTE=origin

# Every gh call needs the repo named explicitly: a contributor has both a fork
# (origin) and the upstream, and gh refuses to guess between them
REPO=$(gh repo view "$(git remote get-url $REMOTE)" --json nameWithOwner -q .nameWithOwner)
echo "Using remote: $REMOTE  ($REPO)"

git fetch $REMOTE --tags
```

Use `$REMOTE` and `$REPO` throughout instead of hardcoding a remote or a repository name, and prefer `$REMOTE/<branch>` over local branch names: in a repo that does its work in worktrees, local `main` and `production` are routinely stale.

## Argument Parsing

Parse `$ARGUMENTS` to determine the mode:

1. Extract `from:<branch>` if present → set `SOURCE_BRANCH` to `<branch>`, otherwise default to `main`.

2. If `$ARGUMENTS` contains `..`, treat it as an **explicit range**. Validate both refs exist:
   ```bash
   git rev-parse --verify <left-ref>
   git rev-parse --verify <right-ref>
   ```
   Set `RANGE="<left-ref>..<right-ref>"`, `EXPLICIT_RANGE=true` and `DRY_RUN=true`.

3. If `$ARGUMENTS` contains `dry-run`, leave `RANGE` unset — Step 2 derives it — and set `DRY_RUN=true`.

4. If `$ARGUMENTS` is empty (or only `from:<branch>`), leave `RANGE` unset — Step 2 derives it — and set `DRY_RUN=false`.

### Two ranges, and why they differ

- **`$RANGE` — what to write about.** Everything never announced: `$LAST_TAG..$REMOTE/$SOURCE_BRANCH`. Derived in Step 2 unless set explicitly here. Use it for every log/diff/content command.
- **`$MERGE_RANGE` — what to deploy.** `$REMOTE/production..$REMOTE/$SOURCE_BRANCH`. Used only by Step 1's "is there anything to deploy?" check; Step 6 pushes a refspec rather than reusing it.

They coincide only when the last tag sits exactly on production's tip. They diverge the moment someone pushes to production without tagging — a real and recurring case. Deriving release notes from `$MERGE_RANGE` would then silently omit every already-deployed-but-never-tagged commit from the release that finally tags them. Step 2 detects this and says so.

Skip Steps 1 and 6 entirely when `DRY_RUN=true`. Setup above always runs.

## Step 1: Pre-flight Checks

Verify the repo is in a clean state and the branches exist:

```bash
# Ensure working tree is clean
git status --porcelain

# Verify both branches exist
git rev-parse --verify $REMOTE/$SOURCE_BRANCH
git rev-parse --verify $REMOTE/production
```

Check there are actually changes to deploy:

```bash
MERGE_RANGE="$REMOTE/production..$REMOTE/$SOURCE_BRANCH"

# Show what source branch has that production doesn't
git log --oneline $MERGE_RANGE
```

If this is empty, production is already at the source branch's tip. That is **not** automatically "nothing to release" — production may hold untagged commits that still need a release. Check before stopping:

```bash
LAST_TAG=$(git tag --list '20[0-9][0-9].[0-9]*' --sort=-version:refname | head -1)
git log --oneline ${LAST_TAG:+$LAST_TAG..}$REMOTE/$SOURCE_BRANCH
```

The `${LAST_TAG:+…}` guard matters: with no tags yet, a bare `..$REMOTE/$SOURCE_BRANCH` means `HEAD..$REMOTE/$SOURCE_BRANCH`, which answers a different question and would be wrong silently.

If that is also empty, stop and tell the user — there's genuinely nothing to release. If it has commits, continue: this is a tag-only release (Step 6's fast-forward becomes a no-op, but the tag and GitHub release are still needed).

### Elasticsearch infrastructure check

The app deploys itself, and Prisma migrations run at build time. The PGSync views ride those migrations, so this release applies `views.sql` to every database on its own (#638). The rest of the Elasticsearch infrastructure (`elasticsearch/schema.json`, `pipeline.json`) deploys through a separate, manual channel. Check whether this release carries any of it:

```bash
git diff --stat $MERGE_RANGE -- elasticsearch/
```

If this is non-empty, tell the user this release carries Elasticsearch infrastructure, and coordinate with `/es-deploy` — that skill diffs the live infrastructure against the repository and states what belongs on each side of the release:

- **Before this release completes**: the ingest pipeline `PUT` when `pipeline.json` changed. When the release carries an `essync_` migration, also the drift check (the `pg_views` definitions of production match the views that the migration replaces, read with `readonly`), because a failed view migration blocks every later release; and a daemon stop when a view changes its columns.
- **After this release**: everything else — the PGSync daemon fetches `schema.json` from the **production branch**, so a schema change reaches it only through this release, followed by a daemon recreate, and on a rebuild the bootstrap → verify → alias swap. The swap always waits for the released app to be live.

So the release is the middle of the sequence, not before or after it. Run `/es-deploy` first to get the split for this specific change; resume the release once its before-steps (if any) are done; hand back to `/es-deploy` after the deployment is ACTIVE.

### Seed classification check

The seed pipeline ships content tables to developers and previews, and never ships private tables. `packages/seed-pipeline/config/tables.json` holds that classification. Its test proves only that every model has a class. It cannot tell whether the class is right, and it does not look at new columns. The release therefore classifies every schema addition again, independently of the author.

1. Get the schema additions that this release deploys:

   ```bash
   git diff $MERGE_RANGE -- prisma/schema.prisma services/notis/prisma/schema.prisma
   ```

   If the diff is empty, skip to step 5.

2. List every added model, and every column added to an existing model. Skip relation fields that add no column, such as `attendanceEvents AttendanceEvent[]`.

3. Classify each item yourself. Do this before you read `tables.json` or anything else under `packages/seed-pipeline/config/`, so that the author's classification does not steer your judgement. You may read the schema and the code that writes each item.
   - **A model** is `private` when a row describes or comes from a private person: an account, a contact detail, a preference, a search, a message, free text that a reader wrote, a consent record, a voice or other biometric data, or a token or secret. A model is `content` when it is public record: municipal bodies, meetings, transcripts, decisions, and council members and officials in their public role.
   - **A column on a content model** needs a masking rule when it holds personal data, for example an email address, a phone number, or a token inside a JSON body. This covers the columns of a new content model too: check each of them. A column with a foreign key to a private table, such as `createdById` to `User`, needs no rule: the pipeline nulls it. The pipeline finds such a column through its foreign key only. A column that stores the id of a private row without a `@relation`, as a plain string or inside JSON (for example `confirmedBy` in `decisionConventions`), needs a rule.
   - **A `Json` or free-text column** does not show its contents in the schema. Find the code that writes it (`grep -rn '<column>' src/`) and read what it stores. If you cannot tell, mark the item as a disagreement, so that the user decides.
   - Write one sentence of reason for each item.

4. Compare with the classification on the tip that this release deploys:

   ```bash
   git show $REMOTE/$SOURCE_BRANCH:packages/seed-pipeline/config/tables.json
   ```

   Show the user a table with these columns: item, your class, your reason, the class in `tables.json` (and the masking rule, for a field), and agree or disagree.

5. Run the test on that tip. CI runs only on pull requests, so a commit pushed straight to the source branch skips it:

   ```bash
   CHECK_DIR=$(mktemp -d)
   git worktree add --detach "$CHECK_DIR" $REMOTE/$SOURCE_BRANCH
   ln -s "$PWD/node_modules" "$CHECK_DIR/node_modules"
   (cd "$CHECK_DIR" && npx jest packages/seed-pipeline/src/tables.test.ts)
   git worktree remove --force "$CHECK_DIR"
   ```

Stop the release when the test fails or when any row of the table disagrees. The user decides each disagreement. The fix lands through a pull request before the release continues. Do not change `tables.json` inside the release.

### Privacy check

The privacy policy (`src/app/[locale]/(other)/privacy/page.tsx`) must cover new processing of personal data before that processing reaches production. An author declares new processing in a `## Privacy` section of the pull request description. The comment at the top of the policy file defines new processing and what a declaration names; use it for every judgement below. An author can forget, and a commit can reach the source branch without a pull request. The release therefore looks for new processing in the code first, and reads the declarations after that, so that they do not steer your judgement. The policy covers every service in this repository, `services/notis` included.

1. Look for new processing in the code. Read these parts of the diff:

   ```bash
   # Keys of new external services
   git diff $MERGE_RANGE -- '*.env.example'
   # New dependencies, for example the SDK of a service or a log, trace or analytics exporter
   git diff $MERGE_RANGE -- '*package.json'
   # New external hosts in the code. Expect placeholders in UI code among the hits
   git diff $MERGE_RANGE -- . ':!package-lock.json' ':!*.md' ':!**/*.test.*' | grep -E '^\+.*https?://' | grep -v '^+++'
   # New prompt content for a language model
   git diff --stat $MERGE_RANGE -- '**/prompt*' '**/*prompt*' 'services/notis/src/agent/'
   ```

   Also use the schema additions from the "Seed classification check": a new private model or column is new personal data. Check whether any code sends it out of the app.

   These signals miss two cases. Check both:
   - **New data to a known service.** A new field in a payload, for example in a prompt to a language model. Read the code that builds each payload.
   - **A new sink.** A log, trace, or analytics forwarder sends data that code outside the diff produces. Audit every source that feeds the sink, across the codebase, not only in the diff. For console output, the lint rule `consolePersonalDataSelectors` (`eslint.config.mjs`) and `tests/integration/log-personal-data.test.ts` already check the known fields; read the console calls that they cannot see, for example a value under another name.

   For each item, write down which service receives which data, with the file and line.

2. Read the declarations. Get the pull requests that this release deploys from GitHub, per commit, as "Collect contributors" does: a rebase merge writes no `#N` into the subject. Print the `## Privacy` section of each, and list the commits that belong to no pull request: nobody declared anything for them.

   ```bash
   for sha in $(git log --format=%H $MERGE_RANGE); do
     n=$(gh api "repos/$REPO/commits/$sha/pulls" -q '.[0].number' 2>/dev/null)
     if [ -n "$n" ]; then echo "$n"; else echo "no pull request: $(git log -1 --format='%h %s' "$sha")" >&2; fi
   done | sort -un | while read -r n; do
     body=$(gh pr view "$n" --repo "$REPO" --json body -q .body)
     section=$(printf '%s\n' "$body" | awk 'tolower($0) ~ /^#+ +privacy/{p=1; next} /^#+ /{p=0} p')
     echo "#$n: ${section:-(no Privacy section)}"
   done
   ```

   A pull request without the section is not an error by itself. Compare the declarations with your findings from step 1. A finding that no declaration names needs the most care.

3. Read the policy on the tip that this release deploys, and its changes in this release. The sections are long one-line strings, so print them one at a time:

   ```bash
   POLICY="src/app/[locale]/(other)/privacy/page.tsx"
   git diff $MERGE_RANGE -- "$POLICY"
   git show "$REMOTE/$SOURCE_BRANCH:$POLICY" | grep -E '"(title|content)"' | sed 's/\\n/\n/g'
   ```

   For each item, check the policy against the comment at the top of the policy file: it lists what the policy must name and the sections that a change touches. A retention that a service sets in its own settings is not in the repository. Ask the user for that value.

4. Show the user a table with these columns: item, where you found it (code, declaration, or both), service, data, and coverage. Coverage is "covered" with the section, "partly covered" with what is missing (for example, the data is named but the receiver is not), or "not covered".

When an item is partly covered or not covered, stop the release and show the table to the user. The user is the DPO and decides each item. A policy change lands through a pull request before the release continues. Do not edit the policy inside the release.

This check cannot see processing that is configured outside the repository, for example a log destination in the DigitalOcean app spec, or a host that comes from an environment variable. The DPO's own periodic check covers that.

### Create backup branches

Back up only what a release can actually lose, and clear the previous release's backups first — nothing in this workflow ever reads a backup older than one cycle.

```bash
# Detect hotfixes now: it decides whether production needs a backup, and it must be
# evaluated BEFORE the rebase below, which folds these commits into the source branch
HOTFIXES=$(git log --oneline $REMOTE/$SOURCE_BRANCH..$REMOTE/production)

# Previous releases' backups are dead weight once this release starts
git branch --list 'backup/*-pre-release-*' | tr -d ' ' | xargs -r git branch -D

TIMESTAMP=$(date +%Y%m%d-%H%M%S)

# Source branch: the hotfix rebase below rewrites these commits to new SHAs
git branch backup/$SOURCE_BRANCH-pre-release-$TIMESTAMP $REMOTE/$SOURCE_BRANCH

# Production: only when it carries commits that may exist nowhere else
if [ -n "$HOTFIXES" ]; then
  git branch backup/production-pre-release-$TIMESTAMP $REMOTE/production
fi
```

**Why production is usually skipped:** the release only ever fast-forwards production, so its pre-release tip stays reachable as an ancestor of the new tip — a backup pointer adds nothing. The exception is a hotfix applied directly to production: every other commit in a release arrived via a PR and so has a second home on a PR branch, but a direct hotfix may exist on no other ref anywhere.

Tell the user which backup branches were created. Note that a deleted branch's commits stay recoverable by SHA from the reflog, which git enables by default in any non-bare repo (`core.logAllRefUpdates`); once unreachable they survive `gc.reflogExpireUnreachable`, 30 days by default. These branches exist for discoverability — finding a commit by name instead of digging through `git reflog` — not as the only safety net.

### Check for production-only commits (hotfixes)

Production may have commits that source branch doesn't (e.g., hotfixes applied directly to production) — captured as `$HOTFIXES` above:

```bash
echo "${HOTFIXES:-none}"
```

If this returns any commits, **source branch must be rebased on top of production before proceeding**. Tell the user:
- Show them the production-only commits
- Explain that source branch needs to be rebased onto production to maintain linear history
- **Do not proceed with the release until this is resolved**

The rebase should happen on the source branch before the release continues. Do it in a worktree, not by switching the branch of the main checkout:
```bash
git rebase --rebase-merges $REMOTE/production
git push $REMOTE <rebased-tip>:refs/heads/$SOURCE_BRANCH --force-with-lease=$SOURCE_BRANCH:<old-tip>
```
**Always confirm with the user before force-pushing.** After the rebase, re-run the pre-flight checks. No build has checked the rebased tip, so Step 6 waits for staging before production gets it.

## Step 2: Gather Context

Determine the last release tag. It defines `$RANGE` — **unless** Argument Parsing already set one from an explicit `<ref>..<ref>`, which must win:

```bash
# Get the latest CalVer tag
LAST_TAG=$(git tag --list '20[0-9][0-9].[0-9]*' --sort=-version:refname | head -1)
echo "Last release: ${LAST_TAG:-none}"

# Content range: everything never announced. The ${LAST_TAG:+…} guard falls
# back to the full history on a repo with no tags yet; a bare '..ref' would
# silently mean 'HEAD..ref'.
if [ -z "$EXPLICIT_RANGE" ]; then
  RANGE="${LAST_TAG:+$LAST_TAG..}$REMOTE/$SOURCE_BRANCH"
fi
echo "Content range: $RANGE"
```

### Check for untagged production commits

Skip this when `$EXPLICIT_RANGE` is set — the user named the span deliberately.

```bash
# Commits already on production that no tag covers
git log --oneline ${LAST_TAG:+$LAST_TAG..}$REMOTE/production
```

If this is non-empty, someone pushed to production outside this workflow and never tagged it. **Tell the user explicitly** — which commits, and that the release notes therefore cover more than the pending merge does. This is expected to happen from time to time; it is not an error and does not block the release. `$RANGE` already accounts for it, so no adjustment is needed — but the user should know the notes are announcing work that has been live for a while, since that can affect how the Discord message is worded.

Collect the commit log for the range:

```bash
git log --format="%H %s" $RANGE
```

Collect the raw material:

```bash
# Diff stat for scope overview
git diff --stat $RANGE

# Changed files
git diff --name-only $RANGE
```

Read the full diff for understanding the substance of changes:

```bash
git diff $RANGE
```

**Important**: Commit messages are a signal, not the source of truth. Always cross-reference messages against the actual diff to understand what really changed. Commits may understate, overstate, or mislabel changes.

### Collect contributors

GitHub builds the release page's "Contributors" list from the users @-mentioned in the body — not from the commits. Credit everyone who authored code in the range.

**Never read contributors from PR numbers in commit subjects.** Only a squash merge writes `(#N)` into the subject. A rebase merge writes nothing, so a rebase-merged PR's author reads like a direct push and disappears. That is how the 2026.9.2 notes named one contributor of two. Ask GitHub instead, which resolves a login per commit whatever the merge method was:

```bash
HEAD_SHA=$(git rev-parse "${RANGE##*..}^{commit}")            # peel: compare 404s on a tag object
case "$RANGE" in
  *..*) BASE=$(git rev-parse "${RANGE%%..*}^{commit}") ;;
  *)    BASE=$(git rev-list --max-parents=0 "$HEAD_SHA" | tail -1) ;;   # bare ref: no tag yet
esac

gh api "repos/$REPO/compare/$BASE...$HEAD_SHA" --paginate \
  -q '.commits[] | "\(.author.login // .commit.author.email)/\(.author.type // "-")  <- \(.committer.login // .commit.committer.email)/\(.committer.type // "-")"' \
  | sort | uniq -c | sort -rn
```

**Assert the count first:** the first column must sum to `git rev-list --count $RANGE` — one less on a bare ref, where the compare excludes the root commit. Without `--paginate` the API returns 250 commits of any longer range, and any `gh` failure pipes through as a clean empty list — both look like a valid answer.

Then take each row in this order — the never-mention check comes first, because a bot can sit in either slot:

1. **Never @mention a bot:** `/Bot` in the type field, plus `claude` and `web-flow` (a merge made in the web UI), which both report `/User`.
2. **Bot author, human committer → credit the committer.** An agent-written commit that a person pushed carries `claude` as the author.
3. **A never-mention identity on both sides credits nobody** — rule 1 decides that, so `claude <- claude` counts even though both report `/User`. Normal for an agent's direct push and for a Dependabot merge; do not ask the user about it. Confirm the work is not invisible instead — rule 5's command does not select these rows, they have a login. Run `gh api "repos/$REPO/commits/<sha>/pulls"` on the group's commits, which names the pull request author, who belongs in the list when no other row already credits them.
4. **Otherwise credit the author**, a bot in the committer slot included. A differing committer usually only rebased or merged.
5. **A bare email is unresolved** — that commit email is on no account. Ask the pull request it came from, once per distinct email:

   ```bash
   gh api "repos/$REPO/compare/$BASE...$HEAD_SHA" --paginate \
     -q '.commits[] | select(.author.login == null) | "\(.commit.author.email)\t\(.sha)"' \
     | sort -u -k1,1 | while IFS=$'\t' read -r email sha; do
         printf '%s -> ' "$email"; gh api "repos/$REPO/commits/$sha/pulls" -q '.[0].user.login // "no PR"'
       done
   ```

Ask the user only when a person is still unresolved after all five. Never guess a username from a display name.

## Step 3: Determine Version

CalVer format: `YYYY.MM.N` where N is a sequential counter starting at 1, resetting each month.

```bash
YEAR=$(date +%Y)
MONTH=$(date +%-m)
PREFIX="${YEAR}.${MONTH}"

# Find the highest N for this month
LAST_N=$(git tag --list "${PREFIX}.*" --sort=-version:refname | head -1 | awk -F. '{print $3}')

if [ -z "$LAST_N" ]; then
  NEXT_VERSION="${PREFIX}.1"
else
  NEXT_VERSION="${PREFIX}.$((LAST_N + 1))"
fi

echo "Next version: $NEXT_VERSION"
```

## Step 4: Analyze Changes

Before generating any output, analyze the changes and categorize them:

1. **User-facing features** — new functionality visible to end users
2. **Bug fixes** — things that were broken and are now fixed
3. **Improvements** — enhancements to existing features (UI polish, performance, UX)
4. **Infrastructure/internal** — refactors, dependency updates, CI changes, developer tooling

Prioritize by impact to users. Minor internal refactors may not deserve mention in the Discord announcement but belong in the GitHub release notes.

## Step 5: Generate Outputs

Generate two markdown outputs, each following its template. Read each template before generating:

1. **GitHub Release notes** — see [templates/github-release.md](templates/github-release.md)
2. **Discord announcement** — see [templates/discord.md](templates/discord.md)

Present both outputs to the user for review before proceeding.

## Step 6: Merge and Release

**Skip this step if `$ARGUMENTS` contains `dry-run`.**

After the user approves the outputs, set `RELEASE_SHA=$(git rev-parse $REMOTE/$SOURCE_BRANCH)`. Every step below uses this commit, because the source branch can move while a step waits.

1. **Wait for staging.** Staging deploys `main`. Continue when `https://staging.opencouncil.gr/api/health` and `https://notis.staging.opencouncil.gr/api/health` both report `$RELEASE_SHA` in `commit`. A commit that is already live there passes at once. If staging does not reach it, stop and find out why: production gets only a commit that built on staging.

2. **Fast-forward production**, without switching branches:
   ```bash
   git push $REMOTE $RELEASE_SHA:refs/heads/production
   ```
   This makes the remote's `production` point at the commit that staging runs. The server rejects any non-fast-forward push, so this cannot create a merge commit or clobber production — a divergence aborts it, exactly as `--ff-only` would.

   If it is rejected as non-fast-forward, **stop**. Production has diverged from the source branch — the hotfix rebase in Step 1 was not completed. Do not add `--force`.

   The refspec push's only cost is that the local `production` branch stays where it was. Nothing in this workflow reads it, and one line resyncs it:
   ```bash
   git fetch $REMOTE && git branch -f production $REMOTE/production
   ```

3. **Wait for production.** Continue when `https://opencouncil.gr/api/health` and `https://notis.opencouncil.gr/api/health` both report `$RELEASE_SHA`. If they do not, stop: no tag and no release. Migrations run during the build, so a build that failed has already changed the production database.

4. **Tag the release** at that commit and push the tag:
   ```bash
   git tag -a $NEXT_VERSION $RELEASE_SHA -m "Release $NEXT_VERSION"
   git push $REMOTE $NEXT_VERSION
   ```

5. **Create the GitHub release** using the approved release notes:
   ```bash
   gh release create $NEXT_VERSION --repo $REPO --target production \
     --title "$NEXT_VERSION" --notes-file <release-notes-file>
   ```
   `$REPO` comes from Setup. Pass `--repo` explicitly: without it `gh` fails with `No default remote repository has been set`.

6. Print the Discord announcement markdown for the user to copy.

**Always confirm with the user before pushing and creating the GitHub release.** These are public-facing, non-reversible actions.

**If a push or release command is blocked by the permission layer**, do not look for a way around it. Report exactly what is done so far and hand the user the remaining commands to run themselves, then verify the outcome:
```bash
git fetch $REMOTE --tags && git log --oneline -1 $REMOTE/production
gh release view $NEXT_VERSION --repo $REPO --json tagName,isDraft,url
```

## Notes

- Stop only when the source branch has nothing past the **last tag** — that, not "nothing past production", is what makes a release empty.
- If the commit history is messy (many fixups, WIP commits), focus on the diff rather than the messages to understand what actually changed.
- **Linear history is enforced**: source branch and production must always share a linear history. Step 6's refspec push guarantees it server-side (git rejects non-fast-forwards by default), as would `--ff-only` locally. If it is rejected, something is wrong — investigate rather than forcing.
