# Accounts and permissions

This document says who can edit what in OpenCouncil, and how a person gets that
right.

An account belongs to a person: a citizen, an elected member or an employee of
a municipality. An account has an email address and an optional phone number. An
account with no grant and no superadmin flag edits its own things only, for
example its profile, its highlights and its notification preferences.

An account gets more rights in two ways:

- A **grant** gives one role at one scope. The scope is a realm, a city, an
  administrative body, a party or a person. The section "Granular permissions"
  below describes the roles and the scopes. A grant is a row of `Administers`
  in `prisma/schema.prisma`.
- The **superadmin flag** (`User.isSuperAdmin`) gives every right everywhere.

A superadmin opens every page of `/admin`. An `admin` of a realm opens the
`/admin` pages that hold data of cities, and sees the cities of that realm
only. `src/lib/admin/superadminPages.ts` lists the pages that stay with a
superadmin. No other account opens a page of `/admin`.

### The profile page

A person signs in with a link in an email, or with a Google account where that
is available. The sign-in goes to `/profile` when no other page asked for it.

At the first visit the account is not onboarded. The page then shows one form:

1. The full name. It is mandatory.
2. The phone number. It is optional. A code in an SMS can verify it.
3. The voiceprint consent of each person that the account claimed. The section
   "Voiceprint consent" below describes it.

The save of this form sets `User.onboarded`. After that, `/profile` shows the
settings of the account. An account that holds a grant also sees the
administration card. The card has one row per active grant, with the scope, the
kind of the scope and the role. Each row links to the page of the scope. A
superadmin also sees a link to `/admin`. A pending invite has no row. An account
that holds nothing has no card.

## Admins of one administrative body (#828)

A body admin holds the role `admin` on one administrative body, through
`Administers.administrativeBodyId`. An example is the secretary of a youth
council. A body admin manages the meetings and the members of that body. They
manage nothing else in the city. The other roles on a body hold a part of these
rights. The section "Granular permissions" below says which part.

### The scopes of the check

The checks in `src/lib/auth.ts` accept the shapes below. `AuthorizationScope` in
`src/lib/auth/grants.server.ts` defines them. A grant passes a check when its
role holds the right that the check asks for.

- `{}`: a superadmin only.
- `{ realm }`: a grant on the realm.
- `{ cityId }`: a grant on the city. A grant on a body never passes this shape.
  A mutation that nobody converts therefore stays closed to a body admin.
- `{ cityId, councilMeetingId }`: a grant on the city, or on the body that holds
  the meeting.
- `{ cityId, administrativeBodyId }`: a grant on the city, or on that body. The
  body must belong to the city.
- `{ partyId }`: a grant on the party, or on its city.
- `{ personId }`: a grant on the person, on its city, or on the bodies that own
  the person.

A grant on the realm of the city passes every shape below the realm. A
superadmin passes every shape. A grant on a party gives no right on the people
of the party.

A body admin owns a person when two conditions are true:

- The person has at least one role.
- Every role of the person is on a body that the admin holds.

### What a body admin can do

A body admin can do these things for the meetings of their bodies:

- Create, edit and release a meeting.
- Upload the recording and the agenda.
- Start the tasks `processAgenda`, `transcribe`, `fixTranscript`,
  `fixFromMinutes`, `summarize` and `generateHighlight`.
- Poll the decisions, and read and edit them. A forced extraction and the
  actions that discard extracted data stay with the city.
- Replay or delete the rows of the tasks above. `taskScope` in
  `src/lib/tasks/types.ts` sets this rule.
- Edit the transcript and the speakers.
- Export the minutes, the transcript and the decisions table.
- Manage the highlights of every author.
- Prepare notifications for the readers. They wait for an approval.
- See the unreleased meetings. `getUnreleasedScope` sets this rule.
- Move a meeting between two bodies that they administer.

A body admin can also do these things:

- Add and edit the members of their bodies. Every role in the payload must be
  on a body that they hold. `getRoleLimitForCity` and
  `validateRolesForBodyAdmin` apply this rule.
- Run the roster tools of their bodies (#829): import a pasted list of
  members, end a membership, start a new term, and make the claim links of the
  members who have no account. `src/lib/db/bodyMembers.ts` gates each one on
  the body. The admin gives the day that a membership or a term ends: today
  by default, or a past day, and never a day after today in the city. A new
  term ends the roles that started before that day, so a member whom the
  admin added first for the new term stays. A council gets no new term: its
  seats end after an election (`mayStartNewTerm`). An import with no start
  date starts the memberships where the last membership of the body ended, so
  the members of a new term stay out of the minutes of the old term. A claim
  link claims the whole person, so it goes only to a member whose every role
  is on the body. A member with a seat elsewhere in the municipality gets
  their link from the city admin.
- Change the YouTube channel and the document send settings of their body. On a
  secondary body, switch the updates to its followers on and off (#829).
- Confirm the reading rules of the decisions of their body.
- Invite and remove the admins of their body, on the page of the body. The Team
  tab of the city does the same for every role on the body. Both use
  `/api/admin/grants`.
- Open the embed configurator of their body, at `/{cityId}/widget?body={bodyId}`
  (#829). The configurator is locked to the body.

A person whose every role is on a youth council consents to a voiceprint from
their own account only (#829). The rule reads the body type, not the tier: a
youth council can have members under 18. `youthCouncilOnly` in
`src/lib/utils/youthCouncil.ts` names the rule. Neither an admin of the realm nor
a superadmin can record a consent for them. No voiceprint task starts for them
without their own consent. The consent counts only from the account that claimed
their page: a delegate that a superadmin added cannot give it, and a consent from
any other account does not start a voiceprint. The same account alone adds their
photo.
`withPersonImageAuthorized` in `src/lib/db/personImage.ts` refuses a photo from
any other account, and the member form of a youth council offers no photo
field. `withPersonImageKept` applies the rule after a change of roles too: a
change that makes a person who keeps a photo youth-only answers 409, unless
the photo goes in the same save or the member's own account makes the change.

The page of the body, at `/{cityId}/bodies/{bodyId}`, holds these forms: the
meeting form, the member form, the contact settings, the list of admins, the
claim links and the way to the embed configurator. The profile of a body admin
links to it.

A body has a maximum of 20 members of its team, whatever their role. An admin of
the body or of its city invites and removes them on the page of the body or on
the city Team tab. A superadmin or a realm admin can also do this on
`/admin/team`. The section "Who grants" below gives the full rule. Only an admin
of the city or of a higher scope can remove the last admin of a body.

### What stays with the city

A body admin cannot do these things:

- Open the city form.
- Move a meeting to a body that they do not administer.
- Delete a meeting.
- Complete a human review.
- Send the transcript.
- Send notifications without an approval, or approve the ones that wait. An
  admin of the realm or a superadmin does that. The `processAgenda` and
  `summarize` tasks also create notifications. The notification behavior of the
  body decides what happens with them. An admin of the city sets it. On a
  secondary body, the body admin switches it on and off.
- Force the extraction of the decisions, or discard the extracted data.
- Run, see, replay or delete voiceprint tasks. Only a superadmin does that:
  the task scope of `generateVoiceprint` is `superadmin`, because a voiceprint
  task holds a person's voice and tells that the person consented.
- Edit parties.
- Edit a person who has a role outside the bodies of the admin.

A person who claimed their own page edits their name and photo only. Their form
sends no roles.

The MCP admin tools `create_meeting`, `update_meeting` and `start_task` apply
the same scopes, with one exception. `start_task` runs `pollDecisions` for an
`admin` of the city only.

A service holds a machine account: a user that a superadmin creates on
`/admin/machines` and that never signs in. Its address is on a reserved
domain. A superadmin mints its MCP tokens on that page. A token acts with the
rights of its account, the superadmin flag and the grants, like the token of a
person. The REST routes accept a session only.

## Granular permissions (#875)

A grant is a row of `Administers`: one role, at one scope, for one account.
The scope is a realm, a city, an administrative body, a party, or a person. The
role says what the account can do there. `src/lib/auth/rights.ts` maps each
role to its rights.

| Role         | What the account can do at its scope                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `admin`      | Everything. Only this role edits transcripts, speakers, people and parties, and only this role invites.                              |
| `records`    | Read and edit the decisions, poll them, and confirm their reading rules. Export the minutes, the decisions table and the transcript. |
| `meetings`   | Create, edit and release a meeting. Upload its files. Start and replay its tasks.                                                    |
| `highlights` | Manage the highlights of every author. Prepare notifications, which wait for an approval.                                            |
| `viewer`     | Read the decisions page. Export the transcript. No edit.                                                                             |

Every role also reads the unreleased meetings of its scope. The rows above
describe a role on a city or on a body. Some actions need the role on the city,
and a role on a body does not hold them. The section "What stays with the city"
above lists them.

A right resolves on the scope of the target and on every scope above it. An
`admin` of a city holds every right of every body, party and person of the
city. A superadmin holds every right everywhere.

`src/lib/auth.ts` answers the question on the server. `hasRight(right, scope)`
returns a boolean, and `withRight(right, scope)` throws. `isUserAuthorizedToEdit`
and `withUserAuthorizedToEdit` ask for the right `admin`.

### Who grants

An account grants a role at a scope when it holds `admin` at that scope or
above it. An `admin` of a body invites to that body only. An `admin` of a
city invites to the city and to each of its bodies and parties. An `admin`
of a party does not invite, not even to that party: no page lists the members
of a party for them, so the party's team is the city's to manage. A person
scope, a realm and the global scope are for a superadmin only. A superadmin
invites anywhere. `canGrant` in `src/lib/auth/rights.ts` applies
this rule, and `/api/admin/grants` refuses the rest.

### The Team tab

The city page has a Team tab for every account that holds `admin` on the
city, on one of its bodies, or above. An admin of the city sees the grants on
the city and on its bodies, its parties and its people. An admin of a body sees
the grants on the bodies that they administer. The members, the invites and the
history each have a list of their own. The tab has one dialog: an email, a role,
and a scope the account can grant. An account that administers one body only chooses no kind of scope: the
dialog picks that body.

Each list names a person once, with every role they hold in it. Both pages filter
the lists by name, email or scope and by role. `/admin/team` also filters by city:
the city itself, and its bodies, parties and people. The number beside a choice of
a menu is the number of people that the choice shows in the open list.

The page `/admin/team` lists the same rows for every realm the account
administers, and for every realm when it is a superadmin. It also shows a
superadmin the people with the superadmin flag, as one more role with no date.
It shows them to nobody else, and the flag changes on `/admin/users` only. With
a city chosen, a line under the members counts the people who have access from
above the city (the superadmins, and who holds a role on its realm), and shows
their names on hover, tap or keyboard. The line follows the search. The role
filter shows the superadmins for a chosen city too. Both pages show a grant that
a person got by a claim of their own page, and neither page can remove it. A
superadmin removes it on `/admin/users`.

### The lifecycle of an invite

An invite is a grant row with `acceptedAt` null. It is not a right yet. The
account holds the right after its first sign-in, which sets `acceptedAt`. An
account that signed in before gets the right at once, and a notice email
says so. An invite that nobody accepts expires `PENDING_GRANT_DAYS` days (14)
after it was last sent. The Team tab shows the invite as open or expired,
and offers to resend or to withdraw it. A resend renews the row in place: it
sets `createdAt` to the time of the send, so the invite is open for
`PENDING_GRANT_DAYS` days again. The resend of an expired invite needs a free
place under the cap. A resend from the users page `/admin/users` renews each
pending row of the account that has a place under the cap. An expired row
without a place stays expired. A resend to an account that signed in after
the invite expired gives the right at once. The first sign-in, every write
that sets `acceptedAt` and every removal take a lock on the account. An invite
that arrives during the first sign-in is thus not left pending, and a removal
sees an invite that was accepted a moment ago.

A scope holds 20 members at most. The cap counts people, not rows: a second role
of a member is free, and an open invite counts. An expired invite does not count.

A withdrawal, and a removal of a member, set `revokedAt` on the row and keep
it. The history of a grant stays: who gave it, when, and who revoked it. The
users page `/admin/users` shows the date and the inviter of each row of an
account.

### What a deletion leaves

An account is personal data. A deletion removes it, and the cascade removes
its grant rows. When the account held a role, the app posts a Discord admin
alert with each role and its scope, and nothing else. See
`docs/admin-alerts.md`. A person scope appears as "A person" with the city, and
not with the name. A pending invite counts as no role. The alert goes when the
account deletes itself on the profile page and when a superadmin deletes it on
`/admin/users`. A machine account cannot be deleted. A superadmin revokes its
tokens instead.

### Voiceprint consent

A consent comes from one of two sources:

- **The person, in the app.** Only the account that claimed the person by its QR
  code has the consent box on `/profile`. An account that a superadmin gave the
  person to edits the page of the person, and has no consent box. The consent is
  a first-person statement, and the claim is what makes the account the person.
- **The person, on paper.** A superadmin or an `admin` of the realm of the city
  records that consent, on `/admin/people`. An `admin` of the city alone cannot
  record it. The box on `/profile` is then locked, and the person withdraws the
  consent by email. The section "What a body admin can do" gives the exception:
  a person whose every role is on a youth council consents in the app only.

The same admins can also withdraw a consent when the person asks for it. A
withdrawal deletes the voiceprints and the voice clips of the person.
`src/lib/db/personConsent.ts` holds these rules.
