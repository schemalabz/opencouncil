# Discord Admin Alerts Setup

OpenCouncil sends admin alerts to Discord. Each alert has a category, and each category has its own channel.

## Categories

The category says what the reader must do. It does not say which part of the system sends the alert.

| Category | Channel | An alert belongs here when |
|---|---|---|
| `infra` | `infra-alerts` | The system is broken or close to a limit. A developer looks at it. |
| `todo` | `todo-alerts` | One item waits for a person: there is something to do or to look at now. |
| `tasks` | `tasks-alerts` | A routine step of a meeting ran. Nobody has to act. |
| `growth` | `growth-alerts` | A person joined, asked for a city, or left. |
| `operations` | The channel of the operations team | It gives the status of the team's work. The team reads it at the start of the day. People talk in this channel, so send few messages to it. |

**The rule of `todo`.** Every message in `todo-alerts` asks a person to act. Before you give an alert this category, name the action. If there is no action, use a different category. If only some results need an action, choose the category from the result: a failed task is `todo`, and a completed task is `tasks`, unless the meeting then waits for a person and no queue shows it. One message that asks for nothing teaches the team to ignore the channel. The channel does not show when an item is done, so check the item itself before you act.

### Every alert

| Alert | Category | The action, for `todo` |
|---|---|---|
| Request error, search failure, hits that the database does not have | `infra` | |
| Google Places outage | `infra` | |
| Subject image failure | `infra` | |
| Voiceprint deletion failure | `infra` | |
| Failure of the daily report of the held minutes ("Error - Held minutes") | `infra` | |
| Phone verification: SMS failure, unusual code request | `infra` | |
| Rate limits: cap reached, half of a budget used, limiter degraded | `infra` | |
| "Fetch decision" for a subject that can start no poll | `infra` | |
| Server stalled (`STALL_WATCHDOG=1`, sent by `stall-watchdog-worker.cjs`) | `infra` | |
| Notis alarms (webhook, compaction, janitor, poller, queue) | `infra` | |
| PGSync and database WAL (task server scripts) | `infra` | |
| Scheduled job of the task server host starts to fail, or works again | `infra` | |
| LLM quality checks (PostHog destination of the task server) | `infra` | |
| Task failed | `todo` | The system can try again by itself first, so look at the meeting before you act. Then start the task again or correct its input |
| Calendar sync failed (`calendarSync`, which is not a task) | `todo` | Read the error. Then create, correct or delete the event by hand |
| `fixTranscript` completed for a youth council meeting without the municipality's minutes: no review queue shows it | `todo` | Start the summary |
| Transcription, pasted agenda or release that did not run by itself | `todo` | Do the step from the admin page |
| Livestream transcription keeps failing: the automatic attempts are used up | `todo` | Fix the cause. Then start the transcription again from the admin page |
| Livestream matcher keeps failing | `todo` | Set the video of the meeting from the admin page if the cause is not fixed in time |
| Livestream needs manual handling: one video for more than one meeting, or more than one meeting on the day | `todo` | Wait for the last stream to end, and cut a shared video. Then start each transcription from the admin page |
| Agenda needs a look | `todo` | Decide each point that the message lists under "To decide" |
| Notifications not created | `todo` | Create them from the admin page |
| Notifications created, pending approval | `todo` | Approve them |
| Notifications sent, with a failed send | `todo` | Release them again, or check the address |
| Document send failed | `todo` | The system can try again by itself first, so look at the meeting before you act. Check first if the email went out, and repeat the send only when it did not |
| Document sent with subjects that have no decision | `todo` | Look for the missing decisions |
| Minutes held for our reading | `todo` | Poll the meeting again |
| `pollDecisions` batch with a failed dispatch or poll, a document without a subject, a conflict, or a linked decision that was not read | `todo` | Open the decisions page of the meeting. For a conflict, open `/admin/decisions`. After a failed dispatch or poll, open the admin page of the meeting. The message comes again with each poll while an item is open. A claim that you reject can come back when the document is linked to a different subject |
| Notis support request: opened, updated, withdrawn | `todo` | Answer the reader. A withdrawal closes the earlier message |
| Meeting added | `tasks` | |
| Task started, every other task completed | `tasks` | |
| Livestream matched | `tasks` | |
| Human review completed | `tasks` | |
| Document sent, complete | `tasks` | |
| Notifications created and sent at once; notifications sent with no failure | `tasks` | |
| Every other `pollDecisions` batch message, also with subjects that have no decision yet | `tasks` | |
| Notification signup | `growth` | |
| Petition | `growth` | |
| User onboarded | `growth` | |
| Person claimed | `growth` | |
| Account deleted (an account that held roles) | `growth` | |
| Daily status of the reviews | `operations` | |

A subject with no decision is not an action: most of them wait for the municipality to publish.

### Add or move an alert

- **A new alert** calls `sendAdminAlert`, `sendErrorAdminAlert` or `reportFailure` with a `category`, a `kind` and a `subject`. Without them, it does not compile. [The log of alerts](#the-log-of-alerts) says how to choose the last two. A new function in `src/lib/discord.ts` also needs its line in `src/lib/__tests__/alertCategories.test.ts`. Add the alert to the table above.
- **To move an alert**, change its `category`, its line in the test and its row above.
- **A new Notis alarm** calls `alert()` (`services/notis/src/lib/alert.ts`) with a category as the first argument. Without one, it does not compile. Five files name their sender once, with one category for all the alarms that use it: `queue.ts`, `poller.ts`, `compaction.ts`, `janitor.ts` and `bird/handlers.ts`. A new alarm there gets that category, so read the rule of `todo` before you use the sender of the file. A new file with a default sender also needs its case in `services/notis/src/lib/__tests__/alert-categories.test.ts`.
- **To move one Notis alarm of such a file**, call `sendAlert` directly at that alarm: `sendAlert("todo", scope, message, emoji)`. Use the scope and the emoji of the sender of the file. Leave that sender as it is, or all its alarms move. Keep the name `sendAlert`, because the lint rule for personal data checks it. Then add a row to the table above. A test that passes a fake `alert` does not see this alarm. A function of `queue.ts` that takes `alert` as a parameter also runs for the poller and the Bird webhook: a direct call there gives every caller the same scope and emoji.
- **A new category** is one line in `ALERT_WEBHOOKS` (`src/lib/discord-core.ts`) and two lines in `src/env.mjs`: one in the schema (`server`) and one in `runtimeEnv`. The variable is `DISCORD_WEBHOOK_URL_` and the name of the category in capitals. The tests read the list, so the category itself needs no edit of a test. Then create the webhook and set the variable. Until the variable is set, the alerts go to `DISCORD_WEBHOOK_URL`.
- **A new category in Notis** is one line in `ALERT_WEBHOOKS` (`services/notis/src/lib/alert.ts`) and two lines in `services/notis/src/env.mjs`: one in the schema (`server`) and one in `runtimeEnv`. Add the variable to the test mock of the variables (`services/notis/tests/mocks/env.ts`). Add its row to the settings page (`services/notis/src/app/admin/(panel)/settings/page.tsx`). Until the variable is set, the alerts go to `NOTIS_ALERT_WEBHOOK_URL`.

*Note: Reviewer names/emails are included in review completion alerts for accountability.*

## The log of alerts

Each alert of the app and of Notis writes one line to the server log, also when Discord does not accept it. A repeat that a window holds back is not an alert, so it writes no such line. The line is in PostHog Logs for 90 days:

```
[alert] category=todo kind=task-failed subject=rhodes/dec28_2026/transcribe result=sent
[alert] category=tasks kind=task-started subject=skiathos/may12_2026/summarize result=refused status=429
```

| Result | Meaning |
|---|---|
| `sent` | Discord accepted the alert |
| `refused status=<HTTP status>` | Discord answered with an error, for example 429 when a channel gets too many messages. The alert is lost |
| `failed error=<name>` | No answer: a timeout (`TimeoutError`) or no connection (`ECONNREFUSED`). After a timeout, the alert can still be in the channel |
| `no-webhook` | No webhook is set for the category, and no shared one |

**The kind** says what happened. The list is `AlertKind` in `src/lib/discord-core.ts`. An alert of Notis has the kind `notis-` and its scope, for example `notis-queue`, and no subject.

**The subject** says what it happened to:
- It is an id: a meeting, a city, a route pattern, a rate limit. It is never a name, an email address, a phone number, or text that a visitor typed. These stay out of the logs, also when the alert itself shows them.
- It names what has the problem, not where the app noticed it. A bucket that is down has no subject (`-`), although one image showed the failure.
- It tells two problems of one kind apart. A failed task therefore names the meeting and the task type.
- An alert about many meetings lists the meetings that need a person, or all of them when none does, with a comma between them.

The log does not hold the alerts that do not go through the app or Notis: those of the task server scripts and of PostHog. The stall watchdog writes the result of its alert in its own report (`[stall] … alert: status 204 …`).

Three queries for the SQL editor of PostHog. Each one has a `LIMIT`, because PostHog cuts a result without one at 100 rows. The first query lists the alerts that did not arrive:

```sql
SELECT timestamp, service_name, body
FROM logs
WHERE timestamp > now() - INTERVAL 7 DAY
  AND body LIKE '[alert]%' AND body NOT LIKE '% result=sent'
ORDER BY timestamp DESC
LIMIT 500
```

The number of alerts of each kind in each week:

```sql
SELECT toStartOfWeek(timestamp, 1) AS week, extract(body, ' kind=(\\S+)') AS kind,
  count() AS alerts, countIf(body NOT LIKE '% result=sent') AS lost
FROM logs
WHERE timestamp > now() - INTERVAL 30 DAY AND body LIKE '[alert]%'
GROUP BY week, kind
ORDER BY week DESC, alerts DESC
LIMIT 500
```

The problems that come back: the same kind and subject more than one time. The query reads `todo` and `infra` only, because the alerts of `tasks`, `growth` and `operations` repeat with no problem. A list of meetings counts for each meeting:

```sql
SELECT extract(body, ' kind=(\\S+)') AS kind, arrayJoin(splitByChar(',', extract(body, ' subject=(\\S+)'))) AS subject,
  count() AS alerts, min(timestamp) AS first_alert, max(timestamp) AS last_alert
FROM logs
WHERE timestamp > now() - INTERVAL 7 DAY AND body LIKE '[alert]%'
  AND extract(body, ' category=(\\S+)') IN ('todo', 'infra')
GROUP BY kind, subject
HAVING alerts > 1
ORDER BY alerts DESC
LIMIT 500
```

A repeat is the same problem again only when the subject names one item, such as a meeting. For `request-error`, `search-failed` and the alarms of Notis it can be two problems.

## Quick Setup

### 1. Create Discord Webhooks

Do this for each channel:

1. Open your Discord server → Right-click channel → **Edit Channel**
2. Go to **Integrations** → **Webhooks** → **New Webhook**
3. Name it (e.g., "OpenCouncil Admin Alerts")
4. **Copy Webhook URL**

The URL looks like: `https://discord.com/api/webhooks/123.../AbCd...`

### 2. Add to Environment Variables

One webhook is enough. Every category without a webhook of its own uses it:

```bash
DISCORD_WEBHOOK_URL="https://discord.com/api/webhooks/YOUR_WEBHOOK_ID/YOUR_WEBHOOK_TOKEN"
```

Staging and previews set only this one, so all their alerts stay in `dev-opencouncil-alerts`. Production sets one for each category:

| Where | Variable | Channel |
|---|---|---|
| App | `DISCORD_WEBHOOK_URL_INFRA` | `infra-alerts` |
| App | `DISCORD_WEBHOOK_URL_TODO` | `todo-alerts` |
| App | `DISCORD_WEBHOOK_URL_TASKS` | `tasks-alerts` |
| App | `DISCORD_WEBHOOK_URL_GROWTH` | `growth-alerts` |
| App | `DISCORD_WEBHOOK_URL_OPERATIONS` | The channel of the operations team |
| App | `DISCORD_WEBHOOK_URL` (a category with no webhook) | `infra-alerts` |
| Notis | `NOTIS_ALERT_WEBHOOK_URL` | `infra-alerts` |
| Notis | `NOTIS_ALERT_WEBHOOK_URL_TODO` | `todo-alerts` |
| Task server scripts | `ALERT_WEBHOOK_URL` | `infra-alerts` |
| Task server, `eval sync` | `DISCORD_ALERT_WEBHOOK` | `infra-alerts` |

After a change of `DISCORD_ALERT_WEBHOOK`, run `eval sync --apply` in `opencouncil-tasks`: PostHog holds a copy of the URL.

⚠️ **Keep this URL secret!** Anyone with it can send messages to your channel.

### 3. Test It

Create a meeting or start a task - you should see admin alerts in Discord

## Admin Alert Examples

All admin alerts include timestamps, color coding (green/red/blue), and clickable links.

**New Meeting:**
```
🆕 athens: jan15_2025
Scheduled for Monday, January 15, 2025, 14:30
Municipality: Athens | Meeting: City Council - January 2025
Date: January 15, 2025 | [View Meeting](https://...)
```

**Task Updates:**
```
▶️|✅|❌ transcribe - athens
Processing|Completed|Failed: jan15_2025
Task Type: transcribe | Municipality: Athens
Meeting: City Council - January 2025
[Open Admin Panel](https://...)
```

**Human Review Completed:**

*Single reviewer:*
```
✅ Human Review Completed - athens
jan15_2025
Municipality: Athens | Meeting: City Council - January 2025
👤 Primary Reviewer: John Doe (127 / 1230 utterances edited)
⏱️ Review Time (Primary): 2h 15m
🎬 Sessions: 3 (10m + 1h2m + 43m)
⚡ Efficiency: 1:0.6 | 📊 Meeting Duration: 3h 30m
[Open Meeting](https://...) | [View All Reviews](https://...)
```

*Multiple reviewers:*
```
✅ Human Review Completed - athens
jan15_2025
Municipality: Athens | Meeting: City Council - January 2025
👤 Primary Reviewer: John Doe (127 / 1230 utterances edited)
👥 Additional Reviewers: Jane Smith (15 edits), Bob Johnson (8 edits)
⏱️ Review Time (Primary): 2h 15m
⏱️ Total Time (All): 2h 45m
🎬 Sessions: 4 (10m + 1h2m + ↳25m + ↳8m)
⚡ Efficiency: 1:0.8 | 📊 Meeting Duration: 3h 30m
[Open Meeting](https://...) | [View All Reviews](https://...)
```

*If reviewer provides manual time estimate:*
```
⏱️ Review Time (Primary): 2h 15m (Reviewer estimate: 3h)
```

**Notes:**
- The primary reviewer is determined by who made the most edits, regardless of who clicked "Mark as Complete"
- Session durations show the breakdown of active review time across all reviewers in chronological order
- Secondary reviewer sessions are marked with ↳ symbol
- Efficiency is calculated using total time from all reviewers
- "Total Time (All)" field only appears when there are multiple reviewers

**Daily status of the reviews (from the `review-status` cron):**
```
📋 Reviews: 14h 20m left in 9 transcripts
1 past the deadline · 2 due today

Maria: 6h 10m · 4 transcripts
Nikos: 5h · 3 transcripts
Unassigned: 3h 10m · 2 transcripts

Yesterday: 6h new, 4h 30m completed
Open the reviews
```

- The status uses the data of `/admin/reviews`: every realm, and the meetings of the last 30 days. The page has the transcripts.
- The time left is the recording time after the last utterance that a person edited. A transcript with no edit counts in full. An edit near the end counts the part before it as reviewed. "Replace all" can make such an edit.
- A person is the assigned reviewer. If nobody is assigned, it is the person with the most edits. "Unassigned" means that nobody is assigned and nobody started.
- "Yesterday" counts the full recordings, by the calendar day in Athens. "Completed" means that the review was marked as complete on that day.
- The message goes out also when nothing waits. A day with no message means that the cron did not run, that the run failed, or that Discord did not get the message. The cron log and the app log show which one.

**pollDecisions Alerts:**

Unlike other task types, `pollDecisions` uses `discordAlertMode: 'none'` — generic per-task started/completed/failed alerts are suppressed entirely. Instead, two batch-level alerts replace them:

*Batch Started (cron dispatch only):*
```
▶️ pollDecisions cron: 5 tasks dispatched
Batch dispatched successfully
Dispatched: 5 | Skipped (backoff): 2
Meetings:
  `athens/jan15_2025`
  `thessaloniki/feb10_2025`
  ...
```

*Batch Completed (when all sibling tasks finish):*
```
📋 pollDecisions: 3 decision(s) found
5 task(s) completed
Succeeded: 5 | Failed: 0 | Decisions Found: 3
Details:
  `athens/jan15_2025` — 2 match(es)
  `thessaloniki/feb10_2025` — 1 match(es), 1 reassignment(s)
Admin Panel: athens/jan15_2025 | thessaloniki/feb10_2025
```

Color coding: red (a poll failed), orange (a document without a subject, a conflict, or a linked decision that was not read), green (everything else). An orange or red message goes to `todo`, and a green message goes to `tasks`.

A conflict is a claim that the poll recorded for a person to decide. The poll drops a claim on a document that a person dismissed, or on a document that states a different session. The message does not count a dropped claim. The server log names it.

«Linked, not read» counts the linked decisions of the polled meetings that have no reading after the poll. The PDF download or the reader failed. The cron polls these meetings again. Bodies with no conventions record do not count.

**Minutes held for our reading (daily, from the `send-documents` cron):**

Minutes past their threshold wait while a linked decision is not read. The municipality is not told. The run sends one alert for all such meetings, each day until they are read:
```
⏳ Minutes held: 2 meeting(s) wait for us to read a decision
Meetings:
  athens/jan15_2025 — 1 not read
  chania/jan16_2025 — 3 not read
```

No-op runs (no new decisions):
```
📋 pollDecisions batch completed (no new decisions)
5 task(s) completed
Succeeded: 5 | Failed: 0 | Decisions Found: 0
```

**Notes:**
- Cron batches produce **2 messages** instead of up to 20 (1 started + 1 completed).
- Manual triggers from the admin panel get a completion summary when the task finishes (batch of 1). No separate started alert.
- Sibling tasks are grouped by a ±2 minute window (`BATCH_WINDOW_MS`). The cron interval must be >4 minutes to avoid batch overlap.

**"Fetch decision" for a subject that can start no poll:**

The button of a subject page asks for one poll (`requestPollDecisionForSubject`). A request that can start no poll gets a refusal, and the team gets one alert an hour for each reason and deployment. A local development run (`NODE_ENV=development`) sends none, as for a thrown Server Action.
```
🚨 Error - Decision poll of a subject
The meeting did not take place (postponed or cancelled), so it has no decisions to poll. A request of the "fetch decision" button named a subject that can start no poll, and got a refusal. Further requests for this reason are not reported for an hour.
reason: did-not-take-place | subjectId: <id>
```
- `did-not-take-place` is expected: the page offers the button for a meeting that did not take place.
- `no-subject` (an id that names no subject) comes from a program, not from the page. The alert does not repeat that id.
- `not-eligible`, `takes-no-decisions` and `no-diavgeia-uid` mean that the page offered a button that can start nothing: the page and the poll disagree.

**User Onboarded:**
```
✨ User Onboarded
Municipality: Athens | Source: Notification Preferences | Google Account: Linked
(PII not transmitted)
```

**Notifications Created:**
```
📬 Notifications Created - athens
25 beforeMeeting notifications created for jan15_2025
Municipality: Athens | Type: Before Meeting
Meeting: City Council - January 2025
Users Notified: 25 | Total Subjects: 47
Status: ⏸️ Pending Approval (or ✅ Sent Immediately)
[View Meeting](https://...) | [Manage Notifications](https://...)
```

**Notifications Sent:**
```
📤 Notifications Sent
Delivery batch completed for 25 notifications
📧 Emails Sent: 25 | 💬 Messages Sent: 18 | ❌ Failed: 0
[View All Notifications](https://...)
```

**processAgenda Alerts:**

`processAgenda` uses `discordAlertMode: 'handlerReportsSuccess'`. The generic started and failed alerts stay. The result handler sends the completed alert, in the same format as every task alert, after it writes the meeting record. So the alert names the meeting by its new title, and it adds what the agenda held:

```
✅ processAgenda - vrilissia
Completed: oct8_2026
Task Type: processAgenda | Municipality: Vrilissia
Meeting: 29η Έκτακτη
From the invitation:
  Kind: ordinary
  Urgent: yes (filled)
  Number: 29 (filled)
  Format: byCirculation (filled) «θα πραγματοποιηθεί δια περιφοράς»
Subjects: 1
Task ID: `cmh…` | [Open Admin Panel](https://...)
```

`(filled)` marks a value that processAgenda wrote into the meeting record. The lines show what the invitation states. A value without the mark was not written by this run, and it can differ from the record: the `⚠️ The agenda needs a look` alert then reports the difference. A city outside Greece has no meeting record, so its alert has no `From the invitation` field.

When the agenda has something that a person must decide, a second alert follows, `⚠️ The agenda needs a look`. A problem is an invitation that differs from a value the record holds, an agenda that holds more than one meeting, or a record that the rules refuse to write. Nothing was overwritten.

**Rate limit alerts:**

The shared rate limiter (`src/lib/rate-limit/limiter.ts`) caps the paid work that a request without a session can start: emails, model calls, Google lookups, task-server jobs. `docs/guides/public-work-limits.md` lists every cap. The magic-link sign-in has a cap per address and a cap per client. The contact form has a cap per client, a cap per address and a cap on the whole form. When a cap refuses a request, one alert names the surface and the cap. The same cap is not reported again for an hour. The alert carries no address and no client, only the cap:

```
🚦 Rate limit reached: magic-link
The "address" cap of magic-link refused a request: more than 5 in an hour.
Further refusals on this cap are not reported for an hour.
Surface: magic-link | Cap: address: 5 in an hour
```

A shared budget (`claimSharedBudget`) also sends one alert in each window when its count passes half of its number. For a daily budget that is at most one alert a day. For the two hourly budgets it is at most one an hour. The alert carries no address and no client. A cap per client or per address does not send it:

```
🚦 Half of a budget used: contact-form
The "all" cap of contact-form has counted more than 30 of 60 in an hour. When the count goes past 60, the cap refuses every request until the window ends, and the refusal alert comes. Not reported again in this window.
Surface: contact-form | Cap: all: 60 in an hour
```

The limiter counts in Valkey. When `CACHE_URL` is set and Valkey does not answer, the request goes through uncounted. The limiter then sends one alert, and not another for ten minutes:

```
🚦 Rate limiting degraded
Valkey did not count a request on magic-link. Requests go through uncounted until it answers.
Not reported again for ten minutes.
Surface: magic-link
```

The SMS code for phone verification has its own exact window in the database and its own alerts (`src/lib/phone-verification/abuseAlerts.ts`). It does not use this limiter.

**Request error alerts:**

An error that a page, a route handler or a Server Action throws sends an alert (`src/lib/requestErrorAlert.ts`). Each place in the code that throws sends one alert in ten minutes. A repeat goes to the log only, also when it comes from a different page address or a different reader. So an alert names one example: search the log for `[onRequestError]` to see how many there were, and where.

Each route type also has a ceiling of 10 such alerts in ten minutes. Past it, `🚦 Rate limit reached: request-error-alerts` comes, once an hour. It means that the log has errors that no alert names. The edge runtime has neither limit.

**Failed search alerts:**

One alert in ten minutes for the search and one for the related subjects (`failSearch` in `src/lib/search/core.ts`). It shows the query of the first failure only. The log line `Session Failed` of every failure has the id of the subject, or the `searchId` of a typed search. The `searchId` is the id of the `SearchQuery` row of that search.

## Troubleshooting

**Admin alerts not appearing?**
1. Verify webhook URL in `.env` file
2. Check webhook exists in Discord (Channel Settings > Integrations > Webhooks)
3. Find the `[alert]` line of the alert in the application log: [its result](#the-log-of-alerts) says what happened
4. Test manually: `curl -X POST "YOUR_WEBHOOK_URL" -H "Content-Type: application/json" -d '{"content": "Admin Alert Test"}'`

**Rate limits:** 30 requests/minute per webhook, so each category has its own limit. Discord refuses an alert past the limit with the status 429, and the app does not send it again. The log shows each refused alert.

## Security Notes

- ❌ Never commit webhook URL to version control
- ✅ Use a private Discord channel
- ✅ Rotate webhook periodically

## Customization

To disable: Remove `DISCORD_WEBHOOK_URL` and every `DISCORD_WEBHOOK_URL_*` from `.env`

To customize: Edit `/src/lib/discord.ts` - all admin alert functions are non-blocking.
