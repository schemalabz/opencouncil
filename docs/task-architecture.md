
# Task Workflow Architecture

This document outlines the architecture and workflow for handling asynchronous tasks in the OpenCouncil platform. It serves as a reference for understanding the system and as a guide for adding new tasks.

## Table of Contents

1. [High-Level Overview](#1-high-level-overview)
2. [Component Descriptions](#2-component-descriptions)
3. [Automated Task Initiation (Cron)](#3-automated-task-initiation-cron)
4. [The Lifecycle of a Task](#4-the-lifecycle-of-a-task)
5. [Task Handler Registry Pattern](#5-task-handler-registry-pattern)
6. [Task Reprocessing](#6-task-reprocessing)
7. [Error Handling](#7-error-handling)
8. [Adding a New Task](#8-adding-a-new-task)

## 1. High-Level Overview

The task workflow is designed to offload long-running processes, such as media transcription and AI-powered analysis, from the main Next.js application to a dedicated backend task server. This ensures that the main application remains responsive and that resource-intensive tasks are handled efficiently.

The architecture consists of three main components:

1.  **Next.js Application (opencouncil):** The user-facing web application that initiates tasks and receives status updates.
2.  **Backend Task Server ([opencouncil-tasks](https://github.com/schemalabz/opencouncil-tasks)):** A Node.js server responsible for executing the tasks.
3.  **PostgreSQL Database:** Stores task-related information, including status, request payloads, and results.

### Architecture Diagram

```mermaid
graph TD;
    subgraph "Next.js Application (opencouncil)";
        A["User Action"] --> B["startTask()"];
        B --> C["prisma.taskStatus.create(...)"];
        B --> D["fetch to<br/>Backend Task Server"];
        
        subgraph "Callback API Route";
            E["POST /api/cities/.../taskStatuses/{taskId}"];
        end

        F["handleUpdateRequest()"] --> G["handleTaskUpdate()"];
        G --> H["prisma.taskStatus.update(...)"];
        G --> I["handle&lt;TaskType&gt;Result()"];
    end

    subgraph "Backend Task Server (opencouncil-tasks)";
        J["Task Endpoint"];
        K["Custom Queue"];
        L["Task Worker"];
    end

    D --> J;
    J --> K;
    K --> L;

    L -- "Status Updates" --> M["fetch(callbackUrl)"];
    
    M --> E;
    E --> F;
    
    subgraph "Database (PostgreSQL)";
        N["TaskStatus Table"];
    end

    C --> N;
    H --> N;
```

## 2. Component Descriptions

### Next.js Application (opencouncil)

-   **Role:** Initiates tasks and handles updates.
-   **Key Files:**
    -   `src/lib/tasks/tasks.ts`: Contains the core logic for starting tasks (`startTask`), handling updates (`handleTaskUpdate`), and the task handler registry (`taskHandlers`).
    -   `src/lib/tasks/types.ts`: Centralized task configuration and type definitions with automatic derivation of pipeline tasks and stages.
    -   `src/app/api/cities/[cityId]/meetings/[meetingId]/taskStatuses/[taskStatusId]/route.ts`: The API endpoint that receives all callback requests from the task server. Uses the task handler registry for routing.
    -   `src/lib/apiTypes.ts`: Defines the TypeScript interfaces for task requests and results.
    -   Task-specific handlers (e.g., `src/lib/tasks/transcribe.ts`): Contain the logic for processing the results of a specific task type. All handlers follow a consistent signature supporting optional `force` flag.
    -   `src/components/meetings/admin/TaskStatus.tsx`: UI component for displaying and reprocessing tasks, with special handling for tasks that require data cleanup.

### Backend Task Server (opencouncil-tasks)

-   **Role:** Executes long-running tasks.
-   **Technology:** Node.js
-   **Queueing:** Uses a custom in-memory queue to manage tasks.
-   **Deployment:** Deployed as a droplet on DigitalOcean.

### PostgreSQL Database

-   **Role:** Persists task-related data.
-   **Key Table:** `TaskStatus`
    -   `id`: Unique identifier for the task.
    -   `type`: The type of the task (e.g., "transcribe", "summarize").
    -   `status`: The current status of the task ("pending", "processing", "succeeded", "failed", "cancelled").
    -   `requestBody`: The JSON payload sent to the task server.
    -   `responseBody`: The JSON result received from the task server. It holds only a task-server payload, or null.
    -   `failureReason`: The failure text of a failed task. It is set for every failure: the task server reports an error, the result handler throws (the stack of the error), or the task does not start (`Failed to start task: …`). A success callback sets it to null.
    -   `councilMeetingId`: Foreign key to the `CouncilMeeting` table.
    -   `version`: A version number for the task, allowing for reprocessing.
    -   ...and other relevant fields.

## 3. Automated Task Initiation (Cron)

Some tasks are initiated automatically on a schedule rather than by a user action. These use cron-triggered API routes that authenticate via a shared secret (`CRON_SECRET`).

### Diavgeia Decision Polling

The `pollDecisions` task can be triggered automatically to fetch decisions from [Diavgeia](https://diavgeia.gov.gr) (the Greek government transparency portal) for recent council meetings.

**Endpoint:** `GET /api/cron/poll-decisions`
**Authentication:** `Authorization: Bearer <CRON_SECRET>`

**What it does:**
1. Finds meetings from the last 90 days in supported cities that have `diavgeiaUid` configured. A poll is a paid task, so the cron does not poll a pending or demo city. An admin can still poll any meeting by hand. The filter is `decisionPollCandidateWhere` in `src/lib/db/decisionEligibility.ts`, which the polling stats also use.
2. Filters to meetings that still have a subject with no linked decision, or with a linked decision that has no reading (the PDF download or the reader failed, or a person reset the reading). An unread decision counts only for a body with a conventions record, because a poll reads nothing for the other bodies
3. Applies progressive backoff based on previous polling history (see below)
4. Dispatches `pollDecisions` tasks to the backend task server for up to 10 meetings per invocation
5. Looks for decisions only for the subjects that have none, and reads the linked decisions that have no usable reading

**Progressive backoff:**
Some subjects may never have decisions on Diavgeia, so the cron uses time-based backoff to avoid polling forever. It derives the first and last poll dates from existing `TaskStatus` records (type `pollDecisions`, status `succeeded`) for each meeting:

| Days since first poll | Minimum interval between polls |
|-----------------------|-------------------------------|
| 0–7 (week 1)         | None (every cron run)         |
| 7–14 (week 2)        | 2 days                        |
| 14–21 (week 3)       | 3 days                        |
| 21+ (week 4+)        | 7 days                        |
| 90+                   | Automatic polling stops        |

With the cron running 2x/day, this means ~14 polls in week 1, ~3-4 in week 2, ~2-3 in week 3, then ~1/week.

After automatic polling stops, users can still manually fetch decisions from the subject page. The backoff schedule is defined as `BACKOFF_SCHEDULE` at the top of `pollDecisions.ts` and is easy to adjust.

**Polling stats:**
To fine-tune the backoff schedule, use the stats endpoint:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" https://your-domain.com/api/cron/poll-decisions-stats
```

This returns per-decision data showing: when Diavgeia published it, when the cron found it, how many poll attempts it took, and the delay between the meeting date and publication. Use the summary stats (average/median discovery delay, publish delay) to decide if the schedule needs tuning.

**Setup:**
1. Set the `CRON_SECRET` environment variable (generate with `openssl rand -base64 32`)
2. Configure an external cron scheduler (e.g., Vercel Cron, GitHub Actions, or a simple crontab) to call the endpoint periodically:

```bash
# Poll every 12 hours (2x/day)
0 0,12 * * * curl -s -H "Authorization: Bearer $CRON_SECRET" https://your-domain.com/api/cron/poll-decisions
```

**Key files:**
- `src/app/api/cron/poll-decisions/route.ts` — Cron API route
- `src/app/api/cron/poll-decisions-stats/route.ts` — Polling effectiveness stats
- `src/lib/tasks/pollDecisions.ts` — `pollDecisionsForRecentMeetings()` (cron logic), `pollDecisionsForMeeting()` (core logic shared with admin UI and cron), `startDecisionPoll()` (the manual start of a poll for one meeting)
- `src/lib/tasks/pollingStats.ts` — `getPollingStats()` (stats)

**Manual polls and ΑΔΑ lookups:**
A person can start a poll of one meeting in two ways. Each way calls `startDecisionPoll()`, which refuses a second poll while one is pending or processing for the same meeting:
- The decisions page of the meeting, through the Server Action `requestPollDecisions` in `src/lib/actions/decisions.ts`. It checks the session.
- The MCP tool `start_task` with `type: "pollDecisions"`. As on the page, only a city admin or a superadmin can start it. `start_task` checks the scope of the task type in `TASK_CONFIG`, and a poll has the scope `city`.

The option `lookupAdas` takes up to 50 ΑΔΑ values. The poll fetches these decisions by ΑΔΑ, also when Diavgeia files them under a unit that the poll does not search. A poll takes no `force`.

For superadmins, the MCP tool `get_meeting_decisions` gives the result of a lookup in `adaLookups`. It also gives the subjects, the linked decisions, the candidates and the issues of the meeting. The MCP tools `link_decision` and `unlink_decision` then fix the links, with the checks of the decisions route in `src/lib/db/decisionLinks.ts`. `link_decision` takes no ΑΔΑ. It links a Diavgeia decision by its candidate (`candidateId`). For an ΑΔΑ that is not a candidate of the meeting, an assistant starts a poll with `lookupAdas` first. It then links the candidate that the poll finds. A link by `pdfUrl` is for a document from the site of the municipality. With the PDF that the subject holds, it corrects the number of that decision. The MCP tool `dismiss_candidate` uses the writes of the page in `src/lib/db/decisionCandidates.ts`. The MCP tool `get_decision_reading` gives the stored reading of one decision and the rows derived from it. `rederive_meeting` and `reset_decision_reading` do what «Επανυπολογισμός» and «Διαγραφή εξαγωγής» do on the page.

**Prerequisites per city:**
- City must be `supported` (`CUSTOMER_CITY_WHERE` in `src/lib/cityStatus.ts`)
- City must have `diavgeiaUid` set (configured in city settings)
- Optionally, administrative bodies can have `diavgeiaUnitIds` for more precise matching

### Livestream Auto-Transcription

The `poll-livestreams` cron closes the manual gap between a meeting being livestreamed
and its transcription: it finds the meeting's YouTube video and triggers `transcribe`
automatically.

**Endpoint:** `GET /api/cron/poll-livestreams` (`?dryRun=true` logs decisions without acting; `?dryRun=1` works too)
**Authentication:** `Authorization: Bearer <CRON_SECRET>`

**What it does (each run):**
1. Finds candidate meetings: a `processAgenda` task has `succeeded`, `dateTime` is within
   ±12h of now, `youtubeUrl` is still null, the city is supported (a transcribe is a paid
   task), the administrative body has a `youtubeChannelUrl`, and no `transcribe` task is
   already in flight.
2. Lists recent videos for each distinct channel from the channel's uploads playlist
   (`playlistItems.list` + `videos.list`) — reliable and immediate, unlike `search.list`,
   whose index lags for just-finished livestreams and intermittently 403s. Resolved channel
   id + listing are cached in Valkey, so meetings sharing a channel cost one lookup per run.
3. Asks Claude to match each meeting to a single video. The matcher **refuses to match a video
   that appears to cover more than one council meeting** (e.g. a combined Λογοδοσία + Τακτική
   Συνεδρίαση stream).
4. A council often streams two or three sittings of one evening in one video, and the title names
   only one of them. The titles do not say which case it is. So the run **never starts a sitting
   whose body has another sitting on the same day** in the city. The run counts every sitting that
   takes place and is recorded: also one that has no agenda yet, and one that already has a
   transcription.
5. On a confident single match (`confidence ≥ 0.8`) for a body with one sitting on that day: calls
   the internal transcribe path and posts a "Livestream auto-matched" Discord alert (in addition to
   the standard transcribe "started" alert).
6. On a confident match for a body with more sittings on that day, and on a multi-meeting
   detection: starts nothing, and posts a "needs manual handling" alert that names the sittings.
   The alert goes out **once per body and day**, deduplicated via a Valkey marker
   (`oc:livestream:multi-alert:{cityId}:{meetingId}`, with the id of the first sitting of the day).
   After the alert, the run does not ask the matcher again for the sittings of that day.

The check is in the cron only. An admin can start a transcription from any video.

**Requirements:**
- `YOUTUBE_API_KEY` (Google Cloud, "YouTube Data API v3"). When unset, the cron no-ops.
- `CACHE_URL` (Valkey). When unset, the cron still works but the multi-meeting alert may repeat.
- The city must be `supported` (`CUSTOMER_CITY_WHERE` in `src/lib/cityStatus.ts`).
- Each administrative body that should be polled must have `youtubeChannelUrl` set.

**Setup:** alongside the `poll-decisions` trigger, schedule:
```bash
# Every 10 minutes
*/10 * * * * curl -s -H "Authorization: Bearer $CRON_SECRET" https://your-domain.com/api/cron/poll-livestreams
```

**Key files:**
- `src/app/api/cron/poll-livestreams/route.ts` — cron API route
- `src/lib/tasks/pollLivestreams.ts` — `pollLivestreamsForRecentMeetings()` + `matchMeetingToVideo()`
- `src/lib/youtube.ts` — YouTube Data API client + channel-id resolution
- `src/lib/cache/valkey.ts` — shared Valkey client used for dedup + listing cache

### Document Sends

The `send-documents` cron emails the documents that a body's back office receives (#874). A city admin chooses the documents and the addresses for each administrative body, in the "Αποστολή Εγγράφων" section of the body form. The cron is the authority on the automatic sends. Three other places run the same rule to make a send immediate: the end of a `pollDecisions` callback, the end of a `summarize` callback, and the completion of the human review. They run it through `after()`, so nobody waits for the DOCX.

**Endpoint:** `GET /api/cron/send-documents`
**Authentication:** `Authorization: Bearer <CRON_SECRET>`

**What it does (each run):**
1. Releases the claims of dead senders: a `DocumentSend` row that is `pending` for more than 30 minutes becomes `failed` with the reason `stale`. A row in `sending` stays as it is, because its email may have gone out.
2. Reads the candidate meetings of each automatic document, 200 at a time, oldest first. A candidate took place and has a complete human review. It is a first part, and it is at most 120 days old. Its body has the document switched on. No send of the document is pending or sent, automatic or by hand.
3. Evaluates each candidate with `evaluateReadiness` (`src/lib/documents/readiness.ts`) and sends what is ready. The run sends at most 10 documents. It reads the next page until the batch is full, so meetings that wait never hide a newer meeting that is ready. The run skips a document after 3 failed automatic attempts (`MAX_AUTOMATIC_ATTEMPTS`). The decisions page of the meeting shows that send as failed. A superadmin sends it by hand after the fault is fixed. The sender reads the meeting again and evaluates the rule right before it claims the send, so the email, the record and the DOCX describe the same moment. A meeting waits while a decision poll writes its results, for at most 15 minutes (`CLAIM_REPLAY_AFTER_MS`). The poll links the decisions before it writes their excerpts, votes and attendance. A meeting also waits while a summarize runs after an earlier one, for at most 30 minutes since its last report. That summarize rewrites the subjects discussed outside the agenda. The hook of each task sends the minutes after its writes.
4. Posts a Discord alert for each send and each failure.

**The rule for the minutes:** the complete minutes go out when every eligible subject has its decision and we have read each of them. An unread decision holds the minutes, also past the threshold, because the gap is ours. The back office gets nothing and is not told why. The daily run sends one alert to the team (`sendMinutesHeldForReadingAlert`). The alert covers every such meeting, also one that the batch did not reach or that is older than the window of the sends. An unread decision of a body with no conventions record holds nothing, because no poll reads it. The provisional minutes go out after 5 calendar days (`MINUTES_THRESHOLD_DAYS`) if a subject still has no decision. Their email lists the subjects that have no decision. The days count in the city's timezone, from the midnight that starts the meeting's day. Thus a meeting on 1 Oct is due at 00:00 on 6 Oct, local time, and the daily run of 6 Oct sends it. Before that moment, the minutes wait. Every form of the minutes also waits for a summarize that succeeded, because the summarize adds the subjects discussed outside the agenda and the discussion of each subject. When the minutes are due and a subject still has no decision, they wait for one decision poll that starts after the latest summarize and ends. The summarize hook starts that poll, and the poll hook sends. This wait applies only to a meeting that the poll cron reaches (`isPolledOnItsOwn`, the twin of `decisionPollCandidateWhere`). A meeting that takes no decisions (a λογοδοσία) is complete once summarized. A meeting that takes decisions and has no agenda subject waits for its agenda. The decisions page says so. An agenda whose every item was withdrawn leaves nothing to decide, so its minutes are complete.

The transcript is not a cron document. The reviewer sends it at the review completion. The body setting only controls whether the checkbox shows. The switch-on date of a setting (`enabledAt`) applies only to the automatic sends. Thus switching the minutes on never emails the archive. A reviewer, or a superadmin by hand, can still send the document of an older meeting.

**A send happens once.** The sender inserts a `pending` row before it renders anything. It marks the row `sending` right before it hands the email to the provider, and `sent` or `failed` after. An email that the provider refuses makes the row `failed`. When the provider gives no clear answer, the row stays `sending`. A row that stays `sending` may have gone out. Nothing sends it again on its own, and the decisions page shows it as unconfirmed. Every claim of one meeting and document takes the same transaction lock. An automatic claim then sends nothing when a send of the document is pending or sent, automatic or by hand. A partial unique index also allows only one row per meeting and document that is not `failed` and not manual. A send by hand (trigger `manual`) may repeat, for example the complete minutes after a provisional send. The row records the subjects that a provisional email named (`DocumentSendMissingSubject`). For a send by hand, it also records who sent it (`createdById`). A send by hand closes the meeting for the automatic paths. After it, the cron, the hooks and the review completion send nothing of that document.

**Setup:** alongside the `poll-decisions` trigger, schedule:
```bash
# Once a day
0 6 * * * curl -s -H "Authorization: Bearer $CRON_SECRET" https://your-domain.com/api/cron/send-documents
```

**Key files:**
- `src/app/api/cron/send-documents/route.ts` — cron API route
- `src/lib/documents/automatic.ts` — `sendDueDocuments()` (cron logic), `sendReadyDocuments()` (the poll and summarize callbacks and the review completion)
- `src/lib/documents/readiness.ts` — the pure rule, one entry per document
- `src/lib/documents/registry.ts` — the renderer and the email of each document
- `src/lib/documents/send.ts` — the claim, the email and the record of one send
- `src/lib/db/documentSends.ts` — the `DocumentSendSetting` and `DocumentSend` queries

### Review Status

The `review-status` cron sends the team one Discord message with the status of the transcript reviews. [admin-alerts.md](./admin-alerts.md) shows the message. It starts no task and writes nothing. Each call sends one message.

**Endpoint:** `GET /api/cron/review-status`
**Authentication:** `Authorization: Bearer <CRON_SECRET>`

**Setup:** alongside the `poll-decisions` trigger, schedule:
```bash
# Once a day, at the start of the working day. The time is the time of the cron host.
30 8 * * * curl -sS -H "Authorization: Bearer $CRON_SECRET" https://your-domain.com/api/cron/review-status
```

**Key files:**
- `src/app/api/cron/review-status/route.ts` — cron API route
- `src/lib/reviews/dailyStatus.ts` — `sendDailyReviewStatus()`
- `src/lib/reviews/reviewStatus.ts` — `summarizeReviews()`, the pure summary

### Adding New Cron Tasks

To add a new cron-triggered task:
1. Create a new API route under `src/app/api/cron/<task-name>/route.ts`
2. Authenticate with `CRON_SECRET` (see the poll-decisions route for the pattern)
3. Call `startTask()` for each unit of work — the rest of the task lifecycle (execution, callbacks, result handling) follows the standard flow described below. A cron that needs no task server, such as `send-documents`, does its work in the app and records it in its own table, or records nothing, such as `review-status`.

## 4. The Lifecycle of a Task

1.  **Initiation:**
    -   A user action (or cron job) in the Next.js application triggers the `startTask` function.
    -   A new entry is created in the `TaskStatus` table with a status of `"pending"`.
    -   A `POST` request is sent to the backend task server's corresponding endpoint (e.g., `/transcribe`). The request body includes the task parameters and a `callbackUrl`.

2.  **Execution:**
    -   The backend task server receives the request and adds the task to its queue.
    -   A worker process picks up the task and begins execution.
    -   During execution, the worker can send status updates back to the `callbackUrl` with a status of `"processing"` and the current progress.

3.  **Completion:**
    -   Upon completion, the worker sends a final update to the `callbackUrl`:
        -   If successful, the status is `"success"`, and the `result` field contains the task's output.
        -   If an error occurred, the status is `"error"`, and the `error` field contains the error message.
        -   If a person cancelled the task on the task server, the status is `"cancelled"`.

4.  **Update Handling:**
    -   The Next.js application's callback endpoint receives the update.
    -   On success, `handleTaskUpdate` claims the callback first: it stores the result in `responseBody` and sets `stage` to `persisting results`. `responseBody` is null until this write, so a retried callback finds it set and does nothing. The status does not change yet. A running task with the stage `cancelling` is not claimed: see "Cancel and delete".
    -   The task-specific result handler (e.g., `handleTranscribeResult`) then writes the results.
    -   Only after the handler returns does the task become `succeeded`, and `stage` returns to the task server's last report. A reader of `succeeded` outside this app, such as the Notis event feed, therefore sees complete results. If the handler throws, the task becomes `failed`, keeps the payload, and keeps the stage `persisting results`, which says where it failed.
    -   A `processing` callback that arrives after the claim is ignored.
    -   A success callback without a result has nothing to write. The status flip is the whole claim for it.
    -   A late error callback does not fail a task whose result has arrived. An error callback for a task with the stage `cancelling` ends it as `cancelled`: see "Cancel and delete".
    -   On `"cancelled"`, the task becomes `cancelled`, and no Discord alert goes out. A result that has arrived wins, as with an error. A second `"cancelled"` callback does nothing. A person can start a new run. The livestream poll and the unattended pass do not start a cancelled transcription again. When the cancelled row is deleted, they can. The decision poll cron can start a cancelled poll again, with or without the row. `cronRestart` in `TASK_CONFIG` says so for each type, and the cancel and delete dialogs read it.

**Cancel and delete:**
-   A running task has no delete: the admin lists show a cancel in its place, and the reader types the task type to confirm. The delete would only remove the row: the task server would work on, its callback would find no task, and a second run could start next to it. `isTaskDeletable` in `src/lib/tasks/resultStage.ts` is the rule, for the admin lists and for the server.
-   `cancelTask` (`src/lib/tasks/cancelTask.ts`) asks the task server to stop the task (`POST /tasks/{id}/cancel`). It asks for the same right as the delete. The task stays `pending` with the stage `cancelling` until the `"cancelled"` callback arrives. The task server stops a task only between steps, so this can take minutes.
-   When the task ends before the cancel, the list tells the admin with a toast, because the card can leave the list together with the task.
-   The cancel wins from the moment when the app stores `cancelling`. A task can finish before the cancel takes effect on the task server. Its success callback, with or without a result, then ends the task as `cancelled`, as the `"cancelled"` callback does: the result is not stored, no handler, notification or Discord alert runs, and the callback answers 200. The terminal hook of the task type still runs, once. A result that arrived before the app stored `cancelling` is written in full, and the task becomes `succeeded`. The `where` clause of the claim decides, not the row that was read before it.
-   The cancel also wins over an error callback and over a failed start call that come after the app stored `cancelling`. The task ends as `cancelled`, the error text goes to the log and not to the row, no failure alert of the task goes out, and the terminal hook runs once. A failed start call still throws its error to the caller. Without a stored cancel, both end the task as `failed`, and a failed task still accepts a later success.
-   When the task server does not know the task (for example after a restart), no callback comes, and the app ends the task itself. A task younger than a minute is left alone, because the row exists before the task server knows it.
-   A cancelled task stays cancelled: a result that arrives later is not written, and a start call that fails later does not turn it into a failed task.
-   A success callback, with or without a result, for a task that was already cancelled answers 409. The task server then keeps the saved result, and a forced replay reports the refusal. This includes a repeat of the success callback that ended the task as cancelled. Every other callback that changes nothing answers 200.
-   The stage `cancelling` goes when the task ends, however it ends. Every write that ends a running task without a result carries `TASK_RUNNING_WHERE` (`src/lib/tasks/resultStage.ts`).

## 5. Task Handler Registry Pattern

To maintain clean, scalable code, the system uses a centralized task handler registry. This pattern is defined in `src/lib/tasks/registry.ts`:

```typescript
// Task handler registry - maps task types to their result handlers
export type TaskResultHandler = (taskId: string, result: any, options?: { force?: boolean }) => Promise<void>;

export const taskHandlers: Record<string, TaskResultHandler> = {
    transcribe: handleTranscribeResult,
    summarize: handleSummarizeResult,
    // ... other handlers
};
```

### Handler Signature

All task handlers follow a consistent signature:

```typescript
async function handleTaskResult(
    taskId: string, 
    result: TaskResult, 
    options?: { force?: boolean }
): Promise<void>
```

The optional `options` parameter allows handlers to accept flags like `force` for special processing modes (see Task Reprocessing section).

## 6. Task Reprocessing

A key feature of the task architecture is the ability to reprocess the results of a task without having to re-run the entire task on the backend server. This is made possible by storing the complete `responseBody` from the task server in the `TaskStatus` table.

When the result handler throws, the task becomes `failed`. `responseBody` keeps the payload and `failureReason` holds the error. After a fix to the handler, a reprocess of the task uses the stored payload.

The `failureReason` column starts with migration `20261006120000_task_status_failure_reason`. A failed row from before that migration has no `failureReason`, and its `responseBody` can hold failure text instead of a payload. A reprocess refuses such a row when the text is not JSON.

The `responseBody` of a `processAgenda` task is also an input to a later task. For a forced summarize, `getSummarizeRequestBody` reads the newest succeeded one by `createdAt` and sends its description of each agenda subject. A summarize that already succeeded runs again only with force. summarize overwrites `Subject.description`, so after the first summary this payload is the only copy of the agenda text. A change to how `TaskStatus` bodies are kept, masked or deleted must keep these payloads. A replay of an older `processAgenda` task writes its subjects again, but the newer task is still the one that summarize reads.

### Basic Reprocessing

The `processTaskResponse` function in `src/lib/tasks/tasks.ts` uses the task handler registry to reprocess stored results. It calls the handler of the task type with the stored `responseBody` directly. The rules:

-   `responseBody` must not be null. Otherwise `processTaskResponse` throws before the handler runs and writes nothing. A pending task without a payload can still receive its callback. A failed task without a payload has nothing to replay.
-   A pending task with a payload is a claim whose handler never finished, for example because the request was cut mid-write. The replay is how it finishes. The replay refuses such a task for 15 minutes after the claim (`CLAIM_REPLAY_AFTER_MS`), because the handler may still be running.
-   If the handler succeeds, the task becomes `succeeded` and `failureReason` becomes null. If the handler throws, the task becomes `failed`, `failureReason` gets the new error, and `processTaskResponse` rethrows the error.
-   A replay never changes a `succeeded` task. Both writes use `updateMany` with `status: { not: 'succeeded' }` in the `where` clause.

Two concurrent replays of the same task can both run the handler. This race is known and accepted.

### Force Mode for Data Cleanup

Some tasks, particularly `transcribe`, create data that cannot be simply updated in place. For these tasks, the `force` flag enables cleanup before reprocessing:

**Transcribe Task Cleanup:**
When reprocessing a transcribe task with `force: true`, the system:
1. Delete all `SpeakerTag` records used by the meeting's segments, which cascades to delete `SpeakerSegment` and then `Utterance` records.
2. Recreates everything from the stored response

This prevents duplicate data and ensures a clean slate.

**Other Tasks (Summarize, etc.):**
Most other tasks use `upsert` operations, so they can safely reprocess without the `force` flag. They simply update existing records or create new ones as needed.

### UI Integration

The `TaskStatus` component (`src/components/meetings/admin/TaskStatus.tsx`) provides a user-friendly interface for reprocessing:

**All tasks show a dialog with:**
- Clear explanation that reprocessing uses saved database results (doesn't re-run the task on the server)
- Loading states with spinners during reprocessing
- Success/error feedback messages

**Task-specific behavior:**
- **For transcribe tasks:** Shows a single "Delete & Reprocess" button — existing transcript data is always deleted first, since transcribe creates data that cannot be updated in place

- **For other tasks:** Shows single "Reprocess from Database" button
  - Uses upsert operations to safely update existing data
  - No risk of duplicates

This approach provides clear feedback, prevents user confusion, and handles both idempotent and non-idempotent tasks appropriately.

## 7. Error Handling

-   If the initial `fetch` call from the Next.js app to the task server fails, the task status is immediately set to `"failed"`.
-   If the task fails on the backend server, it reports the `"error"` status back to the Next.js app.
-   There is no automatic retry mechanism. Failed tasks can be reprocessed using the TaskStatus UI component.
-   Result processing errors are caught and logged, with the task status updated to `"failed"` and Discord alerts sent to admins.

## 8. Adding a New Task

Thanks to the task handler registry pattern, adding a new task type is straightforward. Follow these steps:

### 1. Add to Task Configuration
In `src/lib/tasks/types.ts`, add your new task to the `TASK_CONFIG` object:

```typescript
export const TASK_CONFIG = {
    // ... existing tasks
    myNewTask: {
        scope: 'meeting', // who may run, read and delete it
        cronRestart: 'never', // whether a cron can start it again after a person cancels it (CronRestartMode)
        requiredForPipeline: false, // or true if it's part of the main pipeline
    },
} as const;
```

The system will automatically derive the task type and include it in the appropriate categories. A task can take the place of a required step. It then names that step in `standsInFor`, as `fixFromMinutes` does for `humanReview`. `getMeetingTaskStatus` reads the step as done when the task succeeded.

### 2. Define Types
In `src/lib/apiTypes.ts`, create interfaces for the task's request and result:

```typescript
export interface MyNewTaskRequest extends TaskRequest {
    // ... task-specific parameters
    myParam: string;
}

export interface MyNewTaskResult {
    // ... task-specific result data
    outputData: string;
}
```

### 3. Create a Result Handler
Create a new file in `src/lib/tasks/` (e.g., `myNewTask.ts`) with a handler function:

```typescript
import { MyNewTaskResult } from '@/lib/apiTypes';
import prisma from '@/lib/db/prisma';

export const handleMyNewTaskResult = async (
    taskId: string, 
    result: MyNewTaskResult,
    options?: { force?: boolean }
) => {
    const task = await prisma.taskStatus.findUnique({ 
        where: { id: taskId } 
    });

    if (!task) {
        throw new Error('Task not found');
    }

    // If your task creates data that might need cleanup on reprocess:
    if (options?.force) {
        // Clean up existing data
        await prisma.myEntity.deleteMany({
            where: { meetingId: task.councilMeetingId }
        });
    }

    // Process the result and update the database
    // Use upsert operations when possible for idempotency
    await prisma.myEntity.upsert({
        where: { /* unique identifier */ },
        update: { /* fields to update */ },
        create: { /* fields to create */ }
    });
};
```

### 4. Register the Handler
In `src/lib/tasks/registry.ts`, add your handler to the registry:

```typescript
import { handleMyNewTaskResult } from './myNewTask';

export const taskHandlers: Record<string, TaskResultHandler> = {
    // ... existing handlers
    myNewTask: handleMyNewTaskResult,
};
```

That's it! The registry pattern automatically handles routing for:
- The API callback endpoint (`route.ts`)
- Task reprocessing (`processTaskResponse`)
- Type safety and consistency

### 5. Implement the Backend Task
On the `opencouncil-tasks` server:
- Create a new endpoint (e.g., `/my-new-task`)
- Accept the `MyNewTaskRequest` payload
- Send status updates to the `callbackUrl`

### 6. Update the Frontend
Create UI elements that call `startTask` with your new task type:

```typescript
import { startTask } from '@/lib/tasks/tasks';

const requestBody: MyNewTaskRequest = {
    myParam: 'value',
    // callbackUrl is added automatically
};

await startTask('myNewTask', requestBody, councilMeetingId, cityId);
```

### Key Principles for New Tasks

1. **Idempotency:** Use `upsert` operations when possible so tasks can be safely reprocessed
2. **Force Mode:** If your task creates data that can't be upserted, implement cleanup logic when `options?.force` is true
3. **Error Handling:** Let errors bubble up; the system handles logging and status updates
4. **Transactions:** Use Prisma transactions for operations that create multiple related records
5. **Consistent Signature:** Always follow the `TaskResultHandler` signature for compatibility with the registry


## Media discovery and callback metadata

Administrators can call the optional `inspect_media` MCP tool before a meeting exists.
The server-only client calls `POST /inspectMedia` with the existing task API bearer key.
It uses a 150-second HTTP timeout.
Inspection creates no `TaskStatus` row and sends no callback.
`start_task` continues to submit directly without inspection.

A successful lookup returns `supported: true` and `source` metadata.
An unsuccessful lookup returns `supported: false`, `reason`, `retryable`, `message` and an optional `hint`.
Transport errors and HTTP errors remain errors, not unsupported verdicts.
Use the reason and hint to select another URL.
`retryable` permits a later bounded submission if the condition clears; it does not describe worker retry policy.
Do not retry endlessly.
Upload metadata does not establish the meeting date.

Transcribe callbacks can include `mediaFailure` for source resolution or download failures.
The error text stays in `failureReason`; URLs in transcribe errors retain only their provider origin.
A successful transcribe result can include `source`.
A success payload keeps its sanitized `source` in the existing `responseBody` field.
A source failure stores a small versioned envelope in that field instead.
Its discriminator is `$opencouncilTaskResponse: "media-source-failure-v1"`.
It is not a result: the replay API and the replay button reject it.
An atomic success claim can replace a failed source envelope, including after a concurrent error callback.
Accepted success payloads remain protected from duplicate, late error and progress callbacks.
No schema change, migration, request-body mutation or backfill is required.

Administrator task summaries expose `mediaFailure` only for failed transcribes.
Legacy failures omit it. Source stays available from inspection and in saved successful results, not status polls.
The summary validates stored JSON and strips unknown fields.
Source URLs omit credentials, fragments and known signature or authentication parameters.
Public video identifiers remain available.
Transcribe failure messages and hints retain error words but reduce URLs to provider origins.
Inspection and callback persistence use the same sanitization, including replay payloads.
Seed exports remove source metadata, request video URLs and failure text.
They delete source-failure envelope rows rather than leaving a misleading replay payload.
Status queries use Prisma to read canonical failure envelopes for at most five newest failed transcribes.
Success bodies and failed-import transcript payloads are excluded; no raw JSON projection or transcript parsing is needed for polling.
Public task GET responses expose progress fields only.
Existing meeting, realm and administrator access checks still apply.

Deploy the task server with `/inspectMedia` before using the new inspection tool.
The callback fields are optional, so older tasks continue to work.

Response-body consumers remain task-specific: agenda readers read processAgenda results;
ADA lookups, polling statistics and decision batching read pollDecisions results.
Pipeline exclusion already ignores failed rows, so a failure envelope cannot block a new task.
Transcript supersession excludes source-failure envelopes explicitly.
The generic replay API rejects envelopes and legacy non-JSON prose. Admin replay controls reject canonical failure envelopes without parsing the transcript.
Seed measurement queries only count body sizes or JSON validity.
