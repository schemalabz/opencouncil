# Notification System PRD

## Overview

OpenCouncil's notification system sends automated updates to users about council meeting subjects relevant to their location and topic preferences. Notifications are sent before meetings (agenda preview) and after meetings (meeting summary).

In Greek text that users read, the name of the feature is «ενημερώσεις», not «ειδοποιήσεις». The test `src/lib/__tests__/el-glossary.test.ts` enforces this name in the Greek catalogs and in the Greek text in the code. The privacy and terms pages keep the old word until their legal text is revised.

## System Architecture

### Data Models
- **Notification**: Core notification record linking user, meeting, and type
  - Relations:
    - user: User (cascade delete)
    - city: City (cascade delete)  
    - meeting: CouncilMeeting (cascade delete)
    - deliveries: NotificationDelivery[]
    - subjects: NotificationSubject[]
  - Fields:
    - type: NotificationType (beforeMeeting/afterMeeting)
- **NotificationSubject**: Links notifications to relevant subjects (unique for (notification, subject)).
  - Relations:
    - notification: Notification (cascade delete)
    - subject: Subject (cascade delete)
  - Fields:
    - reason: NotificationSubjectReason (proximity/topic/generalInterest)
- **NotificationDelivery**: Represents an upcoming or past notification delivery.
  - Medium: email/message (messages could be WA, could be SMS -- we treat these as the same medium)
  - Fields: title, body, email, phone
  - Message type (if sent): whatsapp/sms
- **AdministrativeBody**: Now includes `notificationBehavior` field controlling notification flow
  - `NOTIFICATIONS_DISABLED`: No notifications created for this administrative body
  - `NOTIFICATIONS_AUTO`: Notifications auto-sent immediately after creation
  - `NOTIFICATIONS_APPROVAL`: Notifications created but require admin approval to be released

### Notification Creation Triggers

The app creates notifications by itself only for a released meeting, and only while the meeting is news. Email and Notis (WhatsApp) use one rule for "news", so both channels decide the same way. `@opencouncil/ui/lib/meeting-news` holds the rule. The Notis poller and `src/lib/notifications/freshness.ts` import it.

| Phase | Notification | News when |
|---|---|---|
| `processAgenda` succeeds | `beforeMeeting` | the meeting is in the future |
| `summarize` succeeds | `afterMeeting` | the meeting is in the past |

For both phases, the task must have completed in the last 7 days. A meeting older than 15 days is never news. Email adds one condition that Notis does not check: a postponed or cancelled meeting gets no `beforeMeeting` email.

`notificationOutcome` (`src/lib/notifications/freshness.ts`) is the one decision: no email (and why), sent at once (`NOTIFICATIONS_AUTO`), or left for approval (`NOTIFICATIONS_APPROVAL`). The task callbacks act on it. The release, the release dialog, the review dialog, the task buttons of the meeting admin page and the MCP tools (`get_meeting`, `start_task`) describe it with the same text (`messages/*/notificationOutcome.json`).

1. **After a task**
   - `notifySubscribersOfTask` runs after the task status becomes `succeeded` (`src/lib/tasks/tasks.ts`), not inside the result handler.
   - An unreleased meeting gets no notifications at this point.

2. **On release**
   - Before the release, a dialog in the meeting admin panel shows what the release does: the email recipients, and whether the meeting is eligible for a Notis message.
   - The release creates the email notifications for the phase that is news (`notifySubscribersOnRelease`). It counts only succeeded tasks, so a task that is still writing its results notifies by itself once it succeeds.
   - The body's `notificationBehavior` applies, as after a task.
   - Notis sends its WhatsApp message on its own schedule, once per meeting and phase. The app cannot stop it.

3. **Manual Creation**
   - Only a superadmin can manually create notifications from the meeting admin page. The page hides the controls from every other admin, and the routes answer 403 to them:
     - first, by selecting a NotificationType (before/after meeting)
     - then, by choosing the following for each subject: (1) whether they are doNotNotify, normal or high importance (2) whether their proximity importance is none, near or wide
     - by setting a switch to either create pending or send immediately (by default "create pending"). 
   - Button in meeting admin UI to "Create Notifications" with type selector

### Creating notifications: matching subjects to users' notification preferences

The process of creating notifications revolves around a meeting -- which has multiple subjects, and belongs to an admin body and a city. Through the city, the notification is linked to all users which have set a NotificationPreference (i.e. enabled notifications) for that particular city.

Each Subject has:
- A summary and title
- A Topic (from the Topic model)
- An optional Location (from the Location model)

When creating notifications (automatically or manually), each subject requires two additional properties that determine notification targeting:

- topicImportance:
  - doNotNotify: no topic-based notifications
  - normal: notify users interested in the subject's topic
  - high: notify all users with notification preferences

- proximityImportance:
  - none: no location-based notifications
  - near: notify users with locations within 250m of subject location
  - wide: notify users with locations within 1000m of subject location

A User U will receive a notification for Subject S if any of these conditions are met:

1. S.topicImportance is high
2. S.topicImportance is normal AND S.topic exists in U.notificationPreference.interests
3. S.proximityImportance is near AND any of U.notificationPreference.locations are within 250m of S.location
4. S.proximityImportance is wide AND any of U.notificationPreference.locations are within 1000m of S.location

Important: if there are no subjects selected through this process, then no notification is created at all.

The notification creation process should produce two statistics to inform of its impact: the number of notifications created (which equals the number of users notified), and the number of NotificationSubjects created (that is, the sum of subjects all users are notified about).

### Notification Deliveries

NotificationDeliveries represent the sending of a notification to a user through a channel. This app creates **email deliveries only**. WhatsApp and SMS are the channel of the Notis service (`services/notis`), which reads the notifications and the preferences through database views; see [`services/notis/README.md`](../services/notis/README.md). The delivery process consists of two phases: **creation** and **sending**.

**Delivery Lifecycle:**
1. All NotificationDeliveries are initially created with `pending` status
2. Deliveries are later sent either through:
   - Admin approval via the specialized notification approval UI, OR
   - Immediate sending (for notifications marked "send immediately" or when the administrative body uses `NOTIFICATIONS_AUTO`)

#### Creating Notification Deliveries

**Delivery Types Created:**
- **Email delivery**: Created when the preference has `notifyByEmail`
- **Phone channel**: No delivery row. A reader with `User.notifyByPhone` and a preference without email produces a notification with zero deliveries, and the Notis service serves it.

**Email Notification Content:**
- **Title format**: `OpenCouncil {municipalityName}: {adminBody} - {date}`
- **Body content**: Formatted HTML email containing:
  - Titles, topics, and descriptions of all notification subjects
  - The introducer (εισηγητής) of each subject: the name, and the role on the day of the meeting. The email leaves the line out when the subject has no `introducedBy`. This is common before a meeting, because many agendas name no person
  - Navigation buttons (top and bottom) linking to the notification view page
- **Order of the subjects**: the email and the notification view page use one rule (`longestDiscussionFirst` in `src/lib/db/notifications.ts`). The subject with the longest discussion comes first. The measure is the seconds of discussion from `getDiscussionSecondsForSubjects`. The cards of the page show this number. Notis, the hot subjects and the landing map order by it. The lists of one meeting (the meeting page, the meeting cards) still order by the number of speaker contributions. Subjects with the same discussion time follow their stored importance (`high`, then `normal`, then unset) and then their agenda position. Before a meeting no subject has discussion time, so importance and agenda position decide. The email keeps the order of the moment that the notification was created. The page sorts when it loads, so the page of an existing notification follows the current discussion times and can differ from its email.
- **Future enhancement**: LLM-generated titles incorporating keywords from the most important subjects

#### Sending Notification Deliveries

**Email Delivery Process:**
- Sent using Resend service
- Uses the title and body content created during delivery creation

**Phone channel:**
The Notis service owns the WhatsApp templates, the WhatsApp-first delivery with SMS fallback, the quiet hours, and the ΣΤΟΠ ceremony. Its README documents them. The release step marks a `message` delivery row from before the switch as `skipped`. This app has no Bird webhook and sends no notification. Its one call to Bird is the SMS with a phone verification code.

**Delivery Status Updates:**
- Successful sending updates the delivery `status` field

### Administrative Body Notification Behavior Flow

Each administrative body will now have a property which configures notification behaviour for its meetings: 

1. **NOTIFICATIONS_DISABLED**: Skip notification creation entirely
2. **NOTIFICATIONS_AUTO**: Create notifications and immediately send them
3. **NOTIFICATIONS_APPROVAL**: Create notifications with delivery records in `pending` status. The notifications then require admin approval.

#### The setting binds every path (#829)

Three paths create or send notifications for a meeting. All three read the setting of the meeting's body:

- The automatic path, after `processAgenda` and `summarize` succeed, after a pasted agenda (`src/lib/agendaText.ts`), and on release. All of them decide through `notificationOutcome` in `src/lib/notifications/freshness.ts`, called from `src/lib/notifications/meetingNotifications.ts`.
- The manual path, `POST /api/cities/{cityId}/meetings/{meetingId}/notifications`. It accepts a superadmin only. It answers 409 for a disabled body.
- The Notis path. The view `notis_meeting_events` skips the meetings of a disabled body. A meeting with no body stays in the view.

The default of a new body comes from `defaultNotificationBehavior` in `src/lib/utils/bodyTier.ts`, which reads the tier of the body. A primary body starts on `NOTIFICATIONS_APPROVAL`. A secondary body, such as a youth council, starts on `NOTIFICATIONS_DISABLED`. The meeting page does not promise a subscriber an update for a disabled body.

#### A secondary body has its own followers (#829)

A subscriber of a municipality signed up for the meetings of its own bodies. The meetings of a secondary body reach the readers who follow that body, and nobody else.

One rule decides the audience of a meeting. A preference receives a meeting in two cases. The body is secondary and the preference follows it. Or the body is primary or absent and the city has `supportsNotifications`. In a city without `supportsNotifications`, the meetings of its own bodies reach nobody, older rows included. When a city starts to support notifications, every reader of the city gets its meetings, the readers who signed up for a secondary body alone included. `preferenceCoversBody` in `src/lib/utils/bodyTier.ts` states the rule and names its other forms.

- The signup offers each secondary body of the city with a public meeting and its updates on behind a tick, under the topics. Nothing is ticked by default. A body that the reader follows stays on offer after its updates go off, so the reader can untick it. The save keeps the ticked bodies in `NotificationPreference.bodies`. A body of another city or of the primary tier is dropped, as an unknown topic is.
- `createNotificationsForMeeting` reads the audience of a meeting through `meetingAudienceWhere`. The release preview (`countEmailRecipientsForMeeting`) and the impact preview of a manual send (`previewNotificationImpact`) count the recipients of the same function, `matchMeetingRecipients`. So a preview and the send share the audience and the matching. The send also skips a reader with no channel and a reader who already has a notification of the type. The impact preview refuses a meeting that the send refuses (`requireManualNotificationsAllowed`): a missing meeting (404) and a body with its notifications off (409).
- The Notis views carry the same rule. `notis_fanout_targets.bodies` lists the bodies a preference follows. `notis_meeting_events.followersOnly` is true for the events of a secondary body, with the body in `adminBodyId`. The view leaves out the event of a primary body, or of no body, in a city without `supportsNotifications`. The poller wakes the followers of the body for an event with `followersOnly`, and every reader of the city for every other event.
- The admin of a secondary body switches its updates on and off from the page of the body. On is `NOTIFICATIONS_AUTO`: nobody approves a pending notification for a body that runs its own pipeline. The switch is not offered on a primary body.
- A municipality that does not support notifications still offers the signup for a secondary body whose updates are on. The page then shows the bodies alone, ticked from the start, and asks for the channels: no intro, no places, no topics. The save writes an ordinary row with the ticked bodies. With no such body, the reader is sent to the petition page, as before. When the reader unticks every body, `preferencesAction` in `src/components/notifications/signup/signup-state.ts` decides what the action does, and it never deletes more than follows:
  - A new reader cannot continue.
  - A row with topics or places continues: the save keeps them, with no body.
  - A row that follows a body and holds nothing else gets «Διακοπή παρακολούθησης», which deletes the row through the delete of the profile.
  - A row that follows no body starts with the offered bodies ticked, as a new reader does.
- `bodyOffersFollow` in `src/lib/utils/bodyTier.ts` decides which bodies a reader may follow: a secondary body with its updates on and a released meeting. The signup offers the tick of such a body, and the page of the body links to the signup by the same rule. `bodyOffersUpdates` is the rule at the level of a meeting: the meeting strip reads it, and `notificationOutcome` and the release dialog use it to say when a meeting sends nothing.
- The profile lists the bodies a preference follows beside its topics and places.

## Implementation Requirements

### 1. Database Schema Implementation

#### Schema Updates Required:
- **AdministrativeBody**: Add `notificationBehavior` enum field
- **Notification Models**: All notification-related models
- **Database Migration**: Create migration for new `notificationBehavior` field with default `NOTIFICATIONS_APPROVAL`

### 2. Core Notification Logic

#### `src/lib/db/notifications.ts` - Core notification creation:
```typescript
export async function createNotificationsForMeeting(
  cityId: string,
  meetingId: string,
  type: NotificationType,
  subjectImportanceOverrides?: Record<string, {topicImportance: string, proximityImportance: string}>
) {
  // 1. Get administrative body notification behavior
  // 2. If NOTIFICATIONS_DISABLED, return early
  // 3. Get all users with NotificationPreferences for this city
  // 4. For each subject, apply importance rules and match to users
  // 5. Create Notification records with NotificationSubjects
  // 6. Create NotificationDeliveries (email + message if phone exists)
  // 7. If NOTIFICATIONS_AUTO, immediately send deliveries
  // 8. Return statistics: {notificationsCreated: number, subjectsTotal: number}
}

export async function calculateProximityMatches(
  userLocations: Location[],
  subjectLocation: Location,
  distanceMeters: number
): Promise<boolean> {
  // Implement PostGIS distance calculation
  // Return true if any user location is within distanceMeters of subject location
}
```

#### `src/lib/notifications/deliver.ts` - Delivery system:
```typescript
export async function releaseNotifications(notificationIds: string[]) {
  // Email delivery via Resend
  // A `message` delivery from before the switch to Notis is skipped
  // Update delivery status
}

export async function generateEmailContent(notification: Notification): Promise<{title: string, body: string}> {
  // Generate HTML email with subject cards and navigation buttons
}
```

### 3. Automatic Notification Triggers

`src/lib/notifications/meetingNotifications.ts` holds the automatic triggers:

- `notifySubscribersOfTask(cityId, meetingId, phase)`: `handleTaskUpdate` and `processTaskResponse` call it after the status becomes `succeeded`.
- `notifySubscribersOnRelease(cityId, meetingId)`: `toggleMeetingRelease` calls it through `after()` when a meeting becomes public.
- `getReleaseOutlook(cityId, meetingId)`: the release dialog reads it through the `getMeetingReleaseOutlook` Server Action.
- `getTaskNotificationOutcome(cityId, meetingId, phase)`: the MCP tools read it.

A failure in these triggers does not fail the task or the release. A Discord alert asks an admin to create the notifications by hand.

### 4. Notification View Page

#### `src/app/notifications/[id]/page.tsx` - Public notification view:
**Requirements:**
- **Unauthenticated access**: No login required
- **Mobile-first responsive design**: Optimized for mobile devices
- **Personalized content**: Show user's specific notification subjects

**Components:**
- **Meeting Context Card**: City, administrative body, meeting date/name, meeting type (before/after)
- **Subject Cards**: Each NotificationSubject as a card showing:
  - Subject title and description  
  - Topic badge and location (if applicable)
  - Reason for notification (proximity/topic/generalInterest)
  - Link to full meeting when available
- **Footer Actions**: Unsubscribe link, feedback options

**URL Structure**: `/notifications/{notificationId}`

### 5. Meeting Admin UI Enhancements

#### Update `src/components/meetings/admin/Admin.tsx`:
- **"Create Notifications" Button** with type selector popover
- **Subject Importance Configuration Modal**:
  - List all meeting subjects
  - For each subject: topicImportance dropdown (doNotNotify/normal/high)
  - For each subject: proximityImportance dropdown (none/near/wide)  
  - Preview: "X users will be notified about Y subjects"
  - Toggle: "Create pending" vs "Send immediately"

### 6. Admin Notification Management

#### `/admin/notifications` page structure:
```
├── Administrative Body Settings Panel
│   ├── City Filter Dropdown
│   ├── Administrative Body List
│   │   ├── Body Name [DISABLED|AUTO|APPROVAL] [Edit Button]
│   │   └── Impact Summary ("5 pending notifications")
├── Notification Filters (Status, City, Administrative Body, Date Range)
├── Grouped Notification List
│   ├── City Name Header
│   │   ├── Administrative Body Name [Behavior Badge]
│   │   │   ├── Meeting Name & Date
│   │   │   │   ├── Before Meeting (X notifications) [Release] [Preview] [Edit]
│   │   │   │   └── After Meeting (Y notifications) [Release] [Preview] [Edit]
```

**Bulk Actions:**
- Release All, Release Selected, View Failed Deliveries
- Convert administrative body to NOTIFICATIONS_AUTO

#### The Configuration tab (#1032)

`/admin/notifications?tab=configuration` shows the notification setting of each body of each city. Only a superadmin sees the tab, because it covers every realm. A realm admin sees the deliveries list only.

- The first line counts the bodies on each setting, for the cities that the list shows.
- The default view lists the supported cities. A switch adds the pending and demo cities, each with its status.
- Each city is folded and shows how many of its bodies are on each setting. A click on the city shows its bodies.
- The cities with sign-up off (`City.supportsNotifications` is false) are in their own group. A primary body there sends to nobody, whatever its setting. A secondary body there still sends to its followers when it is not Disabled.
- Each city shows its email subscribers (`NotificationPreference.notifyByEmail`) and its phone subscribers. The phone count is the roster of Notis through `summarizeSignups`, the same read as `/admin/signups`. When Notis does not answer, the phone counts show a dash.
- A superadmin changes one body with the control of its row, or selects many bodies and uses **Disable notifications** or **Set to Automatic**. The write is `PATCH /api/admin/notifications/configuration` (`setNotificationBehavior` in `src/lib/db/administrativeBodies.ts`). The write changes every body of the request or none. When one body no longer exists, the answer is 404. The tab then loads the list again.
- The tab says what each setting sends. Automatic sends email and WhatsApp. With Approval holds the email for approval and sends WhatsApp. Disabled sends neither.
- A change away from Disabled asks first. While a body is Disabled, Notis does not record the news of its meetings as sent. After the change, Notis can send that recent news on WhatsApp.
- Disable does not recall a pending email or a message that Notis has already queued.

### 7. User Notification Preferences

#### Signup

`/{cityId}/notifications` is a three-step flow on one narrow column, built for a phone (`src/components/notifications/signup/`):

1. **Intro**: what Νότης is, with the municipality preselected and a playable example conversation.
2. **Preferences**: locations and topics. `?step=2` deep-links here. The municipality picker at `/notifications` and the subscribed card on the city page use it.
3. **Channels**: a WhatsApp/SMS card with the phone number inside (`User.notifyByPhone`, one consent per reader, not per municipality), an email summary card (`NotificationPreference.notifyByEmail`), and the account fields for a signed-out reader.

`saveNotificationPreferences()` persists the email flag on the preference and the WhatsApp request on the reader. Notis is the truth for the WhatsApp card (`src/lib/notis/phone-channel.ts`): a signed-in reader's card starts from what Notis says about them, and from their own request only when Notis has not met them. A reader who said ΣΤΟΠ to Νότης starts with the card unticked. Only an explicit tick re-activates them, through the Notis API (`src/lib/actions/notis.ts`). An unticked card from a reader Νότης serves is the profile switch's off. The page does not wait for Notis: the signup asks in the background and step 3 waits for the answer only if it has not arrived yet.

A subject page also links to step 2, with `&subject={subjectId}` ([issue #280](https://github.com/schemalabz/opencouncil/issues/280)). The topic and the place of the subject then start picked. They are added to what the reader has, and to a draft that this browser kept. A topic or a place that the reader takes out does not come back after the trip to the inbox. The completion screen gives a link back to the subject.

The completion screen shows the real first message (`notis_intro`) and says when it arrives. The Notis poller sends it on its next tick; the main app sends a welcome email only.

##### The region of a municipality (#994)

A region is a `City` row with `authorityType = region`. It has its own signup page and its own `NotificationPreference` rows, and a meeting of a region matches its readers with the rules of a municipality. No rule is special for a region.

`City.regionId` links a municipality to its region. Only a municipality has one, and the target is a region of the same realm (`src/lib/db/cityRegion.ts` checks both on each write; a `CHECK` constraint holds the first rule in the database). The city form and the `update_city` MCP tool set the link.

A preference for a municipality gives nothing from its region. The reader asks for the region:

- **At signup**: the last step of the signup of a municipality shows one checkbox, not ticked, when the municipality has a region that supports notifications and the reader does not follow it. The draft carries the answer as `alsoRegion`. `saveNotificationPreferences()` does not trust the client for the region: it finds the region of the municipality and checks `supportsNotifications` again. In the same transaction it makes a second preference for the region, with copies of the places and the same topics, and with no bodies. A preference that the reader has for the region does not change. One welcome email names the municipality and the region.
- **In the profile**: the row of a municipality shows a button for its region under the same conditions. `POST /api/user/notification-preferences/{id}/region` makes the preference with the places and the topics of the row.

A reader who subscribed before this change has no preference for a region, so they get nothing from one.

`/notifications` lists the municipalities that support notifications, with a search. A tap lands on step 2 of that municipality's signup. A search hit that Notis does not serve yet is offered the petition. A signed-in reader sees which municipalities they are already in, and the row offers to change their preferences instead of joining.

#### The card on a subject page

`SubjectSubscribeCard` (`src/components/meetings/subject/`) is after the summary of a subject. It names the topic and the place of the subject.

- **A reader who gets no updates from the municipality** sees an invitation to the signup. A preference with every channel off counts as no updates. Notis decides if the phone channel is on, and the card asks him only when the email is off. A reader who said ΣΤΟΠ and has no email gets the invitation, and so does a reader for whom Notis does not answer. After a signup in this tab, the invitation does not show again in the tab for that municipality.
- **A reader who gets updates, but not for this topic or place**, adds what is missing with one tap (`followSubject` in `src/lib/db/subjectInterest.ts`). The save only adds. It gives the preference a place of its own, not the place of the subject. A street or an area gives one point on it.
- **A reader who follows both** sees one line of text with a link to their preferences.
- **A reader who hides the card** gets no invitation and no offer to add, on any subject, in this browser (`oc:subject-subscribe-hidden` in local storage).

PostHog gets the path by `subject_id`: `subject_subscribe_shown` when the card scrolls into view, `subject_action` for each press, `subject_subscribe_added` or `subject_subscribe_failed` for an add, and the `notification_signup_*` events for a signup.

`missingInterest` in `src/lib/notifications/subjectInterest.ts` is the one rule for what is missing. A saved preference with no topic means every topic, so the rule adds no topic to it: one topic would narrow it.

There is no card when the meeting sends no updates (`bodyOffersUpdates`), when the body is secondary, when the meeting is not released, or when the subject has no topic and no place.

#### Petition

`/{cityId}/petition` is the same flow for a municipality OpenCouncil does not cover yet, on the same components (`src/components/signup/` holds the shared chrome, the card checkbox, the account fields, the municipality picker; `src/components/petition/` holds the two steps). Step 1 explains and shows how many have asked, in the landing map's buckets. Step 2 asks the reader's relation to the municipality and, for a signed-out reader, the account. `/petition` is its municipality-agnostic entry with the same picker in petition mode. `savePetition()` is unchanged.

#### Profile

`src/components/profile/NotificationPreferencesSection.tsx`:
- **Νότης switch**: one switch for the WhatsApp channel of the whole account (`NotisSwitch.tsx`). It shows the subscription status from the Notis API and falls back to `User.notifyByPhone` only while enrollment is pending. Both flips ask Notis first; the request follows a confirmed answer. A flip Notis does not confirm changes nothing and offers a retry, so a refused number never leaves the request on, and an outage never leaves the request off against a subscription Notis still serves. Notis unreachable freezes the switch on its last known state.
- **Per-city rows**: topics and locations, an email checkbox (`notifyByEmail`), edit (step 2 of the signup), delete. The row of a municipality also offers its region, see [The region of a municipality](#the-region-of-a-municipality-994).
- **History**: past notifications with their delivery statuses.

#### Phone verification

A reader can prove that they own their mobile number with a code ([issue #813](https://github.com/schemalabz/opencouncil/issues/813)). The step is optional, so that it costs no signups.

- **Nothing waits for it.** A number is saved on the account at once, in the signup, the petition and the profile. Νότης writes to it as before, verified or not.
- **Where it is offered.** The profile's phone field shows «Δεν έχει επιβεβαιωθεί» with a "confirm with a code" button. The code opens in a dialog (`src/components/phone/PhoneCodeForm.tsx`). A verified number shows a tick.
- **What the proof gives.** `User.phoneVerifiedAt` is set. A verified number cannot be claimed by another account. A number that another account only typed passes to the reader who proves it. A changed number is unverified again.
- **The one case that needs a code.** A reader saves a number that another account already typed. The profile saves the other fields and opens the code dialog for that number.
- **The code.** Six digits, kept as an HMAC with `NEXTAUTH_SECRET`, good for 10 minutes, void after 5 wrong attempts. A reader may ask for a code every 30 seconds, and 3 times an hour. One number receives at most 5 codes an hour, from all accounts together (`src/lib/phone-verification/constants.ts`).
- **The limits hold under concurrency.** Each code that goes out is a `PhoneCodeSend` row, and the limits count these rows. A request checks the limits and reserves its row under a Postgres advisory lock on the number and on the account. An SMS that Bird refuses releases the reservation. An SMS that gets no answer keeps it, because the SMS may still arrive. A wrong-code attempt is claimed in one conditional update before the comparison. A confirmation takes the same lock on the number, so two accounts cannot both win it.
- **Alerts.** Three requests post a Discord alert the moment the code goes out. These are a number outside the realm countries, the third code to one number within an hour, and the fifth code to one number. A failed Bird call posts one alert per ten minutes.
- **The carrier.** The main app sends the code as one SMS, straight to Bird's SMS channel (`src/lib/phone-verification/sms.ts`). The code does not go through Notis. Without the three Bird values, a development or preview deployment prints the code to the server log. Production refuses.

#### Unsubscribe

- **ΣΤΟΠ on WhatsApp**: Notis unsubscribes the reader and keeps their preferences. The profile switch shows the subscription status, so it shows off.
- **Profile switch off**: Notis `unsubscribed` first, then `User.notifyByPhone=false`. The unticked WhatsApp card in a signup does the same.
- **«All notifications» link in an email**: `notifyByEmail=false` on every preference, `User.notifyByPhone=false`, then Notis `unsubscribed` (best effort).
- **Delete per city**: removes the `NotificationPreference` record after a confirmation dialog.
- **Email unsubscribe links**: TODO

### 8. API Endpoints

#### Core API Routes:
```typescript
// Admin endpoints  
POST /api/cities/[cityId]/meetings/[meetingId]/notifications - Create notifications manually
GET /api/admin/notifications - List all notifications with filters
POST /api/admin/notifications/release - Release pending notifications
PATCH /api/admin/notifications/configuration - Set the notification setting of bodies (superadmin)

// Administrative body management
GET /api/admin/administrative-bodies - List with notification behavior

// User preference management  
GET /api/users/[userId]/notification-preferences - Get user preferences
PATCH /api/users/[userId]/notification-preferences - Update preferences
```

### 9. Email and Message Templates

#### Email Template Components:
```typescript
// src/lib/notifications/templates/email.tsx
export function NotificationEmailTemplate({notification, subjects, unsubscribeUrl}) {
  // HTML email with:
  // - Header with city/administrative body branding
  // - Meeting context section
  // - Subject cards with topics and descriptions  
  // - Footer with unsubscribe and view online links
}
```

#### WhatsApp Templates:
The Notis service owns every WhatsApp template. [`services/notis/README.md`](../services/notis/README.md) lists the shells, their variables and the `BIRD_WHATSAPP_TEMPLATE_*` variables that hold their Bird project ids.

Two shells name «τον δήμο σου», which is wrong for a reader who follows a region: `notis_intro` and `demos_update_news`. Each has a successor that names no kind of authority (`notis_intro_v2`, `notis_update_news`). Notis sends a successor from the moment its Bird project id is set, and the old shell until then. A region gets `supportsNotifications` only after both ids are set.

### 10. Error Handling & Monitoring

#### Logging Requirements:
- **Notification Creation**: Log statistics and any matching failures
- **Delivery Attempts**: Log all email/SMS attempts with status
- **Delivery Failures**: Structured error logging with retry logic
- **Performance Metrics**: Track notification creation and delivery times

#### Error Recovery:
- **Failed Deliveries**: Retry mechanism with exponential backoff
- **Bulk Processing**: Chunked processing to prevent timeouts
- **Circuit Breaker**: Pause delivery if failure rate exceeds threshold

### 11. Internationalization Support

#### Multi-language Implementation:
- **Email Templates**: Localized based on city's primary language
- **WhatsApp Templates**: Separate templates per language in Bird
- **Notification View Page**: Support Greek and English
- **Admin Interface**: Localized admin labels and messages

### 12. Admin Sidebar Integration

Update `src/components/admin/sidebar.tsx`:
```typescript
{
  title: "Notifications",
  icon: Bell,
  url: "/admin/notifications",
  badge: pendingNotificationsCount // Show pending count
}
```

## Security & Authorization

- Only super admins can access `/admin/notifications`
- City admins can create notifications for their city's meetings
- Delivery content is sanitized before sending

## Future improvements 

- Admin alerts for delivery failures > threshold
- Advanced logging for all notification operations