# Discord Admin Alerts Setup

OpenCouncil sends real-time admin alerts to Discord for key events:

- 🆕 **New meeting added** - With link to view meeting
- ▶️ **Task started/completed/failed** - With links to admin panel
- 📋 **pollDecisions batch** - Batch started + aggregated completion summary (replaces per-task alerts)
- ✅ **Human review completed** - With review statistics (edits, time, efficiency)
- ✨ **User onboarded** - Via notification preferences, petition, the profile form, or admin invite. When the user has signed in, the alert says whether a Google account is linked.
- 📝 **New petition** - When submitted for a municipality
- 🔔 **Citizen notification signup** - When users sign up for citizen notifications
- 🗑️ **Account deleted** - An account that held roles deleted itself, or a superadmin deleted it. The alert lists each role and its scope. It names no person.
- 📬 **Notifications created** - Summary when notifications are created for a meeting
- 📤 **Notifications sent** - Summary of delivery results (emails, messages, failures)
- **Server stalled** - When `STALL_WATCHDOG=1` and the main thread of an instance stops (see `docs/infrastructure.md`, "Logs"). The stalled instance itself sends this alert, from `stall-watchdog-worker.cjs`.

*Note: Reviewer names/emails are included in review completion alerts for accountability.*

## Quick Setup

### 1. Create Discord Webhook

1. Open your Discord server → Right-click channel → **Edit Channel**
2. Go to **Integrations** → **Webhooks** → **New Webhook**
3. Name it (e.g., "OpenCouncil Admin Alerts")
4. **Copy Webhook URL**

The URL looks like: `https://discord.com/api/webhooks/123.../AbCd...`

### 2. Add to Environment Variables

Add to your `.env` file:

```bash
DISCORD_WEBHOOK_URL="https://discord.com/api/webhooks/YOUR_WEBHOOK_ID/YOUR_WEBHOOK_TOKEN"
```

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

Color coding: green (all succeeded), orange (conflicts found, or linked decisions that were not read), red (failures).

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

## Troubleshooting

**Admin alerts not appearing?**
1. Verify webhook URL in `.env` file
2. Check webhook exists in Discord (Channel Settings > Integrations > Webhooks)
3. Check application logs for errors
4. Test manually: `curl -X POST "YOUR_WEBHOOK_URL" -H "Content-Type: application/json" -d '{"content": "Admin Alert Test"}'`

**Rate limits:** 30 requests/minute per webhook. OpenCouncil admin alerts stay well within this.

## Security Notes

- ❌ Never commit webhook URL to version control
- ✅ Use a private Discord channel
- ✅ Rotate webhook periodically

## Customization

To disable: Remove `DISCORD_WEBHOOK_URL` from `.env`

To customize: Edit `/src/lib/discord.ts` - all admin alert functions are non-blocking.
