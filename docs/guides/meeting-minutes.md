# Meeting Minutes Generation

## Concept

A system for generating official meeting minutes (πρακτικά συνεδρίασης) from council meetings. Minutes combine transcript data, agenda subjects, and the facts stated in the decision documents each administrative body publishes on Diavgeia. They are rendered as a DOCX that municipalities can use as their official record. The same facts feed the decisions page and the voting records.

The governing rule: **Store the finest-grained thing a source states; derive the aggregates.** A page states its own roll call, its own arrivals and departures, a vote phrase and the members it names. opencouncil combines every page's statement into one roll call and one set of events (below). Who was present for each subject and who voted FOR are computed from that, never stored as facts.

## How a page becomes the minutes

```mermaid
flowchart TB
    pdf["Decision PDF on Diavgeia<br/>one per subject"]
    subgraph tasks["opencouncil-tasks — one page at a time"]
        read["Read<br/>the model reads one page;<br/>conventions arrive as prompt text"]
        match["Match names<br/>token-sort, then one LLM call per poll"]
    end
    subgraph app["opencouncil — every page of the meeting"]
        store["Store<br/>Decision.extraction, one row per page"]
        load["Load<br/>readings of task v4 or later"]
        resolve["Resolve<br/>opening roll call and session changes,<br/>by convention"]
        derive["Derive<br/>presence per subject, votes, issues"]
        write["Write, one transaction<br/>SubjectAttendance · SubjectVote ·<br/>MeetingAttendance · AttendanceEvent (output)"]
        show["Minutes · decisions page · issues"]
    end
    conv[("Body conventions")]
    manual[("The office's entry<br/>(manual rows; later: transcript)")]
    pdf -->|one PDF| read --> |names as printed| match
    match -->|"wire: one entry per page, names + ids"| store
    store -->|every stored page| load -->|usable readings| resolve -->|roll call + events| derive -->|rows + issues| write --> show
    conv -.->|prompt text| read
    conv -.->|rules| resolve
    conv -.->|rules| derive
    manual -.->|outrank the pages| resolve
```

opencouncil-tasks reads one page and matches its names; it never computes a fact from two or more pages. opencouncil stores each page's reading as it arrives and combines every stored page. A later poll only adds pages. `MeetingAttendance` and `AttendanceEvent` rows of source `decision` are derivation output, never read back; rows of any other source are stated facts and outrank the pages.

## Architectural split

Two repos:

1. **opencouncil-tasks** — the LLM work. It searches Diavgeia, matches decisions to subjects, and reads each matched PDF. It returns what the page *states*, with names resolved to person ids. It infers nothing across documents.
2. **opencouncil** — owns the data, the derivation and the rendering. It stores the stated facts and derives per-subject attendance and votes from them. It renders DOCX on demand, and shows the admin what could not be derived.

Once a meeting's documents are read, everything downstream runs without the task server: re-deriving and re-rendering are instant and cost nothing.

## The moving parts

```mermaid
flowchart LR
    PDF[Diavgeia PDFs]

    subgraph tasks [opencouncil-tasks]
        X[extractor<br/>what each document states]
    end

    subgraph oc [opencouncil]
        C[(AdministrativeBody<br/>decisionConventions)]
        A[admin form]
        F[(stated facts<br/>Decision readings · manual rows)]
        D[derivation<br/>roll call, changes, per-subject<br/>attendance and votes; issues]
        R[(SubjectAttendance · SubjectVote<br/>MeetingAttendance · AttendanceEvent)]
        M[minutes<br/>DOCX · decisions page]
    end

    PDF --> X --> F --> D --> R --> M
    D -. issues .-> M
    A -- confirms --> C
    C -- prompt --> X
    C -- rules --> D
```

The **production path** runs left to right: PDF, extractor, stated facts, derivation, rows, minutes. **Per-body conventions** are an input to both the extractor and the derivation, written or confirmed by a person.

### Extractor (opencouncil-tasks)

`pollDecisions` reads each matched PDF and returns the roll call, the arrivals and departures with the anchor the document pins them to (an agenda item, a decision number, a phase of the session), the vote phrase as printed, the voters the page names, and the document's own present list where the body prints one. Names are matched to person ids; unmatched names travel as strings. The task version on the wire says which of these a stored read carries. `docs/decision-extraction-eval.md` in opencouncil-tasks describes what it reads and how that is measured.

### Stated facts (opencouncil)

One place holds what the documents state, written by the poll callback in `src/lib/tasks/pollDecisions.ts`:

- **Per-document facts** — columns on `Decision` (the vote phrase, the mayor sentence, the declared item number, whether the read was incomplete, the unmatched names) plus `Decision.extraction`, the wire entry as received; the named votes, the printed tally, the per-decision present list and the presiding member are read from there. No vote outcome, tally or provenance is stored: all are views over the rows.

Each page's own roll call and its own stated arrivals and departures live inside that same `Decision.extraction`. They are not stored as meeting-wide facts: the derivation combines them (below) into the roll call and the events it writes as output.

### Derivation (opencouncil)

`src/lib/derivation/` turns stated facts into the resolved roll call, the resolved events and per-subject rows. It is pure and deterministic: `deriveMeetingFacts()` takes everything it needs as one input (`loadDerivationInput()` does the only database reads) and running it twice yields identical rows. Four steps:

1. **Resolve the session** (`resolveSession.ts`) — combine every stored page's own roll call, its own stated arrivals and departures, and its per-vote absences into one roll call and one set of events. The rule it combines them by depends on the body's conventions ([below](#rules-by-body-convention)).
2. **Place events** (`placeEvents.ts`) — each event's anchor becomes an index into the meeting's discussion order, the same order the minutes print. An anchor that matches nothing becomes an issue, not a row. One anchor has a fallback: a change during the out-of-agenda items, in a meeting with no out-of-agenda subject, takes effect before the first subject and raises `OUT_OF_AGENDA_PLACED_FIRST` (info). A decision number is placed at its own subject. When no subject has that number, the change takes effect at the first subject with a higher number, also for «after».
3. **Replay attendance** (`replayAttendance.ts`) — start from the roll call, apply the placed events subject by subject. Where the body prints a per-decision present list, that list wins for its subject and resets the state from there on. A change it implies without a stated event is reported. A list that is evidently cut does not win. The reader loses the end of a list that runs past its window of pages (Argos 62ΟΒΩΨΔ-Ε7Π keeps 13 of 20 names). The evidence of a cut is a member that the list leaves out and that the page names with a vote. ΑΠΟΧΗ does not count. The page's own roll call and the replay must both have that member present. The subject then replays as a page with no list, from the roll call and the stated changes. It raises `LIST_CUT` (warning) once. A list that is only shorter than the replay is not evidence of a cut. A per-decision roll call that lists a member as present, where a range of decisions on another page puts that member out of the room, also wins, and raises `SOURCES_DISAGREE`. Several changes of one member can take effect at one subject. `lastChange` (`orderChanges.ts`) gives their order from two facts: arrivals and departures alternate, and each change has a moment (before the item, during it, before its vote). In Corfu ΔΣ 10/12/2026, a member «συνδέθηκε» and «αποσυνδέθηκε» during item 3: a member who was out came and left. Changes that have no possible order raise `SOURCES_DISAGREE`, and the latest one stands. So do two sources that disagree. For a member whom the roll call does not name, the changes also show whether the member was there at the start. The same is true for a member with an arrival in a `cumulative` list. A per-vote absence takes the member out of its own subjects only. After it, the member is where the stated changes put them. `arrivalsAndDepartures.test.ts` checks every combination of three changes around three items.
4. **Derive votes** (`deriveVotes.ts`) — the named votes are `stated`. When the phrase permits it (unanimous, majority, or a counted phrase), every present member the page did not name gets FOR, marked `inferred`. A printed count that disagrees with the rows is reported. A named vote of a member who is absent on that subject stays, and raises `VOTE_BY_ABSENT_MEMBER` (warning): the vote or the absence is wrong. A page that says ΑΠΟΦΑΣΙΖΕΙ, read whole, with no vote phrase, no named voter and no count raises `NO_VOTE_RESULT` (error): the read lost the vote.

Where a fact is missing, unresolved or contradicted, the derivation returns an issue rather than guessing silently. The closed set of codes is `ISSUE_CODES` in `src/lib/derivation/types.ts`; the site that raises each one says why in its message. An issue that concerns one member (it carries a `personId`) names that member: the decisions page names the member from the city's people, and the scripts name the member from the roster (`issuePerson()` in `src/lib/derivation/issueText.ts`). A name that matched nobody (`UNMATCHED_NAME`) or two people (`NAME_MATCHED_TWICE`) has no person line, because the issue's own message prints the name. In audit mode the decisions page shows the worst issue of a subject on a line under its title. The line opens a row under the subject that lists every issue of that subject, grouped by code. The issues card in the rail states each issue of the whole meeting in full. It shows one line per code for the issues of subjects, and that line opens the first subject that has the code. The derivation dialog also explains the two notes that the line shows when a subject has no issue. Issues are not stored: the decisions page recomputes them on read (`explainMeeting()`).

`deriveAndPersist()` runs at these times:

- At the end of each poll callback that returns readings (`handlePollDecisionsResult()`).
- After an edit of a reading commits: a link that replaces a document, an unlink, a reset, or a candidate that moves to another subject (`src/lib/derivation/rederive.ts`).
- After a task saves the subjects of a meeting: summarize, processAgenda and a pasted agenda (`saveSubjectsForMeeting()` in `src/lib/db/utils.ts`). The attendance and the votes then follow the new order at once. It runs after the commit of the subjects and their discussion tags, before the pages refresh and before the minutes are sent. It does not run when the task deleted a subject with a linked document, for example an out-of-agenda item that summarize found and now finds again. The derivation would lose the facts that only that document states, so the rows stay until the next derivation, and the log names the subjects. A new transcribe that replaces the transcript removes the order that the old one gave, so it derives the meeting too (`handleTranscribeResult()`).
- After a person confirms or starts a body's conventions record, for every meeting of that body (`rederiveMeetingsOfBody()`). The route and the MCP tool schedule the work with `after()`, so the response does not wait. It reads no page ([below](#a-body-with-no-record)).
- When a superadmin clicks «Επανυπολογισμός» on the decisions page. The button is the `rederive` action of the meeting decisions route. It rewrites the rows without a poll. The button shows only in audit mode, because nothing else runs the derivation after a change to the people, or after a person edits the transcript or the marks on the page of a subject. The MCP tool `rederive_meeting` does the same for a superadmin (`rederiveMeetingOnRequest()` serves both).

A failure in any case but the last is logged, not thrown: the edit or the result of the task stands, and the rows keep their last snapshot.

Two codes pass on a warning that the reader stored with the page in `Decision.extraction.warnings`. `CLOSING_BLOCK_CUT` (warning) says that the member list or the signatures continue past the pages that the reader read, so the page's list and votes can be incomplete. `CLOSING_READ_FAILED` (warning) says that the reader could not read the pages after the decision, so the votes, the members and the number that they print can be missing. Each is raised once for the page's subject.

The write replaces every `decision`-sourced `MeetingAttendance`, `AttendanceEvent`, `SubjectAttendance` and `SubjectVote` row of the meeting at once, in one transaction. `MeetingAttendance` and `AttendanceEvent` rows of source `decision` are derivation output, never read back; rows of any other source are stated facts and outrank the pages. The derivation therefore refuses an input that would empty the rows: a document read before facts were stored, or no roll call at all. `derivationSkipIssue()` in `persist.ts` says why, and the stored rows stand. Only the votes that the office named are written also then, because they come from its entry. One case differs: the meeting has no roll call and no linked document left. The `decision` rows then come from a document that a person unlinked, so the write clears them, and the office can enter the attendance. Because this check runs first, the replay never receives an empty roll call, and only the write step raises `NO_ROLL_CALL`.

### Conventions (both repos)

`AdministrativeBody.decisionConventions` records how one body writes its documents: the roll-call layout, whether the present list is the opening roll call or already includes late arrivals, what changes are anchored to, whether each decision prints its own present list. The shape is `DecisionConventions` in `src/lib/decisionConventions.ts`; the glossary for every value lives under `messages/<locale>/admin.json → conventions` — the `el` text for the admin form, the `en` sentences opencouncil renders into the poll request for the extractor's prompt.

A person writes or confirms the record in the administrative body form. The MCP tool `update_administrative_body` does the same for a superadmin. Both set `provenance.source = 'manual'` and the person who confirmed. The `profile-body` skill (`.claude/skills/profile-body/`) finds the values from the body's documents and saves them after a person approves them. The records in `fixtures/body-conventions.json` came from a survey of each body's documents. Five of them still carry `provenance.source = 'profile'`, because no person has confirmed them. The derivation reads the record to decide what the present list means and whether a per-decision list is expected. It raises `CONVENTIONS_UNCONFIRMED` on every meeting of a body whose record says `profile`. A body with no record gets no extraction ([below](#a-body-with-no-record)).

#### Where a body's rules live

Two places, each with one job:

| what | where | who changes it |
| --- | --- | --- |
| **The record a body starts from** — one settled record per body, in the stored shape | opencouncil, `fixtures/body-conventions.json` | a page read that corrects it; edit the file |
| **The record in force** | the database, `AdministrativeBody.decisionConventions` | a person confirming it in the administrative body form, or through `update_administrative_body` |

The first one is in this repository because everything that gives it meaning is here too. That is the schema that validates it, the derivation that reads it, and the seed that needs it. A test parses every record against `decisionConventionsSchema`, so the file and the shape cannot drift apart unnoticed.

`scripts/import-body-conventions.ts` writes the file to the database in `DATABASE_URL`. It is idempotent, reports bodies the database does not hold, and **never overwrites a body a person has confirmed** — the file is a starting state, not an authority over admin. How it reaches each environment:

- **Local and preview databases**: `prisma/seed.ts` runs the same import after it creates the bodies, so a fresh database has conventions with no extra step. The seed imports the JSON rather than reading it from disk, because the preview runs an esbuild bundle of the seed with no `fixtures/` beside it.
- **Staging and production**: run `npx tsx scripts/import-body-conventions.ts` once after the migration that adds the column, and again whenever the file changes. A seed dump taken afterwards carries the conventions too.
- **Deploy order on production**: run the import **before** you deploy the opencouncil-tasks reader that takes the conventions. The migration has no backfill, and production runs no seed. A page that the task server reads without the hints keeps that reading, because the hints are part of the task's cache key.

#### A body with no record

A body with no conventions record gets no extraction. The poll sends `extract: false` (`src/lib/tasks/pollDecisions.ts`), so the task server only matches and links the body's decisions. It reads no page. A linked page with no usable reading keeps `needsExtraction`, so the next poll reads it with the hints. The scheduled poll (`pollDecisionsForRecentMeetings()`) selects only a meeting that has a subject with no linked decision. It therefore never returns to a meeting that was fully linked while the body had no record. After a person confirms the record, poll the body's meetings from their decisions page to read those pages. Confirming the record only derives the body's meetings again. The administrative body form offers an empty record to fill for such a body.

opencouncil-tasks must honour `extract`. A task server that does not know the field reads the pages without hints. A reading made that way derives with no conventions: the roll call replays as an opening roll call (`replayAttendance.ts`). `PRESENCE_UNKNOWN` marks each subject only in a meeting that states an arrival. `CONVENTIONS_UNCONFIRMED` does not fire, because no record exists to confirm.

A meeting also shows nothing until it has been polled under task v4, since attendance and votes derive from stored readings.

### Rules by body convention

Two questions about a body's documents, each answered by its own field of `DecisionConventions`:

| question | field | values |
| --- | --- | --- |
| Which moment does the top-of-page list describe? | `presentListMeaning` | `opening` — the start, the same on every page. `cumulative` — everyone who attended, late arrivals included, the same on every page. `per_decision` — the state at this page's own decision; it changes from page to page. `unknown` — not settled. |
| How does a page state a change? | `statesPerVoteAbsence`, `statesPerDecisionAttendance` | A sentence anchors a per-vote absence («αποχώρησε…»). A second list, ΤΑ ΜΕΛΗ, printed after the decision, states `statesPerDecisionAttendance`. |

`resolveSession.ts` combines every page's own roll call and events into one, by these rules:

- **Opening roll call.** For an `opening`, `cumulative` or `unknown` body: the roll call that more than half of the pages with a roll call print. A majority settles a misread. For a `per_decision` body: the roll call of the first page in the derivation's subject order. Either way, each page's own roll call still sets its own subject.
- **Session changes, a body whose pages carry their own list** (`per_decision`, or `statesPerDecisionAttendance` when at least one usable page of the meeting prints its list): every stated change counts, restatements merge, and a later page's list is checked against it.
- **Session changes, every other body:** the majority of pages decide, as the pre-C1 task did. A change needs more than half of the pages. A change that half of the pages or fewer state raises `CHANGE_NOT_CORROBORATED`.
- **A change pinned to the page's own subject** («προσήλθε κατά τη συζήτηση του θέματος»): counts on its own page, never voted. Some bodies restate every earlier change on each later page, pinned to that page: Thira prints «Κατά την ώρα της συζήτησης του θέματος προσήλθαν…» for the same members on every page after their arrival. So, in the derivation's order, a pinned change of the same kind as the member's previous change, with no opposite change between, restates that change. It merges into it, and that change counts its pages (`mergeRestatedChanges`). A page can pin both an arrival and a departure of one member to its subject. Each of the two that an earlier change of the same kind states is then a restatement, but only where more than half of the other later pages restate that earlier change too. When there is no other later page, it counts as a restatement. A page that states one change at two timings states two changes. A change anchored any other way is kept, because two anchors of one change are a disagreement to report.
- **A departure of a member who was never in the room:** the first change of a member absent in the opening roll call is dropped when it is a departure. A run of per-vote absences that starts at the first subject gives one, and so does a page that reads «Απουσίαζαν» as a departure at the start.
- **A per-vote absence** («απουσίαζε κατά την ψηφοφορία», «Εκτός αιθούσης στις με αρ. 31 – 40»): the reader returns it as its own kind, `absent_for_vote`. It names the page's own decision, or a range of decision numbers. A reading stored before that kind holds a departure before and an arrival after the page's own subject, and `pageStatementsOf()` reads that pair as the same absence. The resolver combines the absences of every page and never takes a vote on them:
  - **Runs.** The absences of one member on consecutive subjects of the derivation's order are one run. A run gives one departure before its first subject and one arrival before the next subject whose usable page does not state the absence. A run that reaches the last subject has no arrival. Nor does a run of a member whom the stated changes or the roll call have out at its end, because no page states that return (`withoutUnstatedReturns`).
  - **Gaps.** A subject with no usable page (no page, or a reading before task v4) states nothing, so it does not end a run.
  - **Ranges.** A range covers every subject whose decision number is in the range, and a subject with no decision number between two of those. A subject with a decision number outside the range is not covered, even when the discussion order puts it between two decisions of the range. Its usable page ends the run, and the range starts a new run after it. A run that reaches the end of a range ends after the range's last decision. When the range's last decision is not linked yet, the run continues across the subjects with no decision number and no usable page, and ends at the next subject with a decision number or a usable page. When the range's first decision is not linked yet, the run starts in the same way: after the last subject before the range that has a decision number or a usable page. A range thus starts and ends at decision numbers, and a missing page is not evidence of a departure or a return. A boundary that a range states is anchored at its decision number when that number places the event at the same subject; every other boundary is anchored at the subject.
  - **A range outside the meeting.** A range that covers no numbered subject gives no event, and raises `UNPLACEABLE_ANCHOR` once per member and range. The reason is `rangeNotInMeeting`, or `rangeNoDecisionNumbers` when no subject of the meeting has a decision number, or `rangeNumberNoDigits` when a number of the range has no digits. The message names the whole range, because neither the departure nor the arrival is placed. This happens during a partial poll, before the range's decisions are linked. The next derivation after they are linked places the range.
  - **Restatements.** A page that states the absence of a decision in a run again joins that run. The run's events count every page that states it.

Four page checks catch what these rules cannot settle from one page alone:

- `LATE_ARRIVAL_IN_OPENING_LIST` — an `opening` body's page lists a member under ΠΑΡΟΝΤΕΣ that the same page also says arrived later.
- `NAMED_VOTERS_UNEXPECTED` — a page names voters unlike its body's convention: FOR on a body that names only dissenters, anyone on a body that names nobody, or nobody FOR on a body that names everyone under a phrase that carried. A body that names everyone only on a split vote (`all_when_split`) also expects nobody under «Ομόφωνα» and everyone under «κατά πλειοψηφία». A unanimous page that names every member present on the subject (the mayor excluded), all with one vote, is a unanimous rejection and raises nothing. A unanimous page that names only some of them, with nobody FOR, lost the FOR names and raises the issue.
- `NAMES_SHARE_ID` — two entries of one list on one page matched to the same person; one match is wrong.
- `NAME_MATCHED_TWICE` — one printed name matched to two different people on two pages of the same meeting.

The mayor: never a member of a council or a community; a member of a committee only with an active role on it.

### Tools

`npm run decisions -- reread-count` counts the linked pages that the next polls will read again, because they have no usable reading. It only reads. Run it before a deploy for the cost of the first polls.

The quality tooling (the meeting checker with its claims fixture, the measure over every meeting with readings, and the per-meeting traces) comes in a follow-up pull request.

## How the DOCX is built

The minutes and the transcript are documents of blocks (#1036). A block prints one part of a document: the title, the roll call, the list of subjects, the subjects. A template is an ordered list of blocks with a page layout. `renderDocument` (`src/lib/documents/render.ts`) prints the blocks of a template in order and packs one DOCX.

- **The blocks**: `src/lib/documents/blocks/`, one file for each block. `src/lib/documents/blocks/index.ts` lists them.
- **The contract**: `src/lib/documents/block.ts`. A block has a `type`, a label, its settings and one `render` function. A setting is a choice from a fixed list. No setting takes text that a person types.
- **The settings**: a block names its choices in `settings`, and `render` gets the value of each. The first option of a choice is the value of a template that holds none. The template page shows each choice of a block with no other change. A choice that more than one block has is in `src/lib/documents/choices.ts`: the form of the speeches, and where the next block starts.
- **The checks**: `templateProblems` (`src/lib/documents/catalog.ts`) names why a template cannot print. A document holds each block one time: a second copy of the subjects would write the same bookmarks. A block names in `needs` the blocks that the document must also hold. When only one form of a block needs another block, the option of that form names it: the table of the list of subjects needs the subjects, and the plain list does not.
- **The data**: a block reads the context (`DocumentContext`). The context loads the minutes or the transcript on the first read, one time for the whole document. `meetingContext` (`src/lib/documents/meetingContext.ts`) is the context of one meeting.
- **The templates**: `MINUTES_TEMPLATE` and `TRANSCRIPT_TEMPLATE` in `src/lib/documents/templates.ts`. Every body gets these two today.

To add a block:

1. Add the file of the block to `src/lib/documents/blocks/`.
2. Add one line for the block to the list in `src/lib/documents/blocks/index.ts`.

A block prints only after a template names it.

To add a setting to a block, add a choice to the `settings` of the block. Make the first option of the choice what the block prints today. A document that is in use then stays the same.

To add a page layout, add its name to `LAYOUT_NAMES` in `src/lib/documents/layouts.ts`. Then add its renderer to `LAYOUTS` in `src/lib/documents/docx/layout.ts`. Then add its name and its description to `admin.documentTemplates` in each `messages/<locale>/admin.json`. The type check and the translation test fail until all three are there. A template stores the name as text, so a new layout needs no migration.

A block that reads a new kind of data also needs a new part:

1. Add the part to `DocumentData` in `block.ts`.
2. Add the loader of the part to `meetingContext`.

`src/lib/documents/__tests__/sameDocument.test.ts` compares each XML part of both documents with a snapshot. The parts include `docProps/core.xml`, which holds the properties of the file. The test replaces the two times of the render in that part with a fixed word. A change to that snapshot is a change to what a municipality receives. Read the difference before you record it again.

## Sending the minutes to the back office

The platform emails the minutes to the secretariat of the body (#874). A city admin switches the minutes on for each administrative body. The switch is in the "Αποστολή Εγγράφων" section of the body form, with the To and CC addresses. The transcript is in the same section. Switching the minutes on covers only the meetings held from that moment on. The transcript goes out when a reviewer ticks it, for any meeting.

The rule (`src/lib/documents/readiness.ts`) has two moments. First, the complete minutes go out when every eligible subject has its decision and we have read each of them (`isUnreadDecision` in `src/lib/decisionReading.ts`). The end of the decision poll that finds or reads the last decision sends them. An unread decision holds the minutes, also past the threshold, because the gap is ours. The team gets an alert each day, and the back office is told nothing. An unread decision of a body with no conventions record holds nothing, because no poll reads it. The votes that the office entered do not come from the document, so they do not count as a reading. Second, the provisional minutes go out after 5 calendar days (`MINUTES_THRESHOLD_DAYS`) if a subject still has no decision. The days count in the city's timezone, so a meeting on 1 Oct is due on 6 Oct. The subject line of the provisional email says that the minutes are provisional («Πρακτικά με εκκρεμείς αποφάσεις»). The email says why: the subjects without a decision on Diavgeia, which it lists. It also gives three steps: open the meeting page and sign in, open the decisions page, and link the subjects listed at the top. Both emails attach the DOCX, and their first sentence carries no link. Both forms need a complete human review, a meeting that took place, and a summarize that succeeded. The summarize adds the subjects discussed outside the agenda and the discussion of each subject, so the minutes wait for it. A λογοδοσία, an απολογισμός and a meeting of a secondary body take no decisions (`takesNoDecisions`), so their minutes are complete once the summarize succeeded, whatever the agenda holds. When the minutes are due and a subject still has no decision, one decision poll first looks for the decisions of the subjects that the summarize added. The result hook of the summarize starts that poll, and the hook of the poll sends the minutes. A meeting that the poll cron does not reach (no Diavgeia setup, older than 90 days) does not wait for a poll. A later part of a continued meeting sends nothing of its own. A superadmin may send the minutes by hand at any time, with what the meeting holds. The exceptions are an unreviewed meeting, a meeting with no succeeded summarize, and a meeting with no agenda subjects.

`getMinutesData` renders the record it is given: its own subjects and its own transcript. It does not merge the parts of a continued meeting, so the minutes of the first part cover the first part only.

Nothing goes out twice on its own. A send by hand counts too: after it, neither the cron nor the hooks send the minutes of that meeting. After a provisional send, the back office can complete the minutes on the decisions page and export them there. The minutes card of the decisions page also says where the minutes stand. It names the last send, with its date, its To address and the subjects it lacked. Before a send, it says when the minutes go out on their own. Its button «Αποστολή στη γραμματεία», which only a superadmin sees, sends them by hand, for example the complete minutes after a provisional send. Unconfirmed means that the email was handed to the provider, but its outcome was never recorded. Check whether it arrived before you send it by hand. The admin meetings list only marks the documents that went out. A provisional send has an amber mark with the count of subjects it lacked. The daily `send-documents` cron is the authority on these sends; see [task-architecture.md](../task-architecture.md#document-sends).

## Key design decisions

### Per-subject attendance is derived, not stated
Members arrive late and leave early, and documents say so ("ο X αποχώρησε κατά τη συζήτηση του θέματος Y"), so attendance is modelled per subject. But no document states per-subject attendance for a whole meeting. Each states the roll call and the changes, and the derivation replays them along the discussion order. Storing the replayed result as a fact would freeze one reading of the events and hide where it came from.

### Votes: stated and inferred are different things
Pages name dissenters and declarers and almost never the majority. A FOR the page did not print is therefore not a read fact. The extractor never invents one, and the derivation adds it only from presence, marked `inferred`. Before task version 4 the task server did this inference itself and the app wrote the result as-is. Moving it behind stored facts is what lets it be re-run, explained and checked.

### The mayor
The mayor is never in the member lists or the changes block of the minutes. The ΔΗΜΑΡΧΟΣ line carries a note instead. It is built from their roll-call row, their own arrivals and departures, and whoever the documents say presided in their place. Whether the mayor gets attendance and vote rows depends on the body. On a council they attend without a vote and are left out. On a committee they sit on they vote like everyone else (`mayorIsMemberOf()` in `src/lib/utils/roles.ts`). Documents of one meeting that disagree about who presided raise an issue.

### Transcript content in minutes
Minutes include the utterances the summarize task linked to each subject via `Utterance.discussionSubjectId`, procedural vote ones included. Utterances outside every subject (preamble, epilogue, gaps) are handled by the temporal windows in `src/lib/minutes/temporalWindows.ts`.

This linking is AI-driven with no manual editing UI. Misclassified or unlinked utterances silently disappear from the minutes output.

### Discussion order and sections
The minutes, the decisions page and the derivation use one order of the subjects: `orderedMinutesSubjects()` with `discussionOrderKeys()` in `src/lib/minutes/builders.ts`. An anchor such as «after item 3» is placed by position, so a second order would put a change on a different subject. `minutesSections()` adds the temporal windows and the assignment of every utterance. `getMinutesData()` calls it.

- A subject's discussion is one or more spans (`discussionSpans()` in `src/lib/minutes/temporalWindows.ts`). A span splits where another subject has a VOTE utterance between two utterances of the subject: the council left the subject pending and decided something else.
- A procedural vote of the subject that follows a span, before an utterance of another subject, closes that span. The vote to postpone a subject ends the span that it postpones. These votes do not change where a span starts or splits.
- A subject sorts at the start of its first span. The whole transcript therefore reads in time order. On Sparta may6_2026, item 5 prints after item 4.
- The first span is the subject's section. A later span prints where it happened, inside the section that was discussed before it, between the lines «[ Σχετικά με: «…» ]» and «[ Συνέχεια συζήτησης ]». The subject's own section names that section («Μέρος της συζήτησης πραγματοποιήθηκε κατά τη συζήτηση …»). On Sparta may6_2026, the resumed discussion and the vote of item 5 print at the end of item 14.
- The derivation uses the same order. A subject left pending therefore takes its attendance and its inferred votes at the position where its discussion started, not where it was voted. A page that states presence «στα θέματα 10-14 και 5» does not match that position.
- While no utterance of the meeting is linked to a subject, the order is the one of the Πίνακας: the out-of-agenda items first, in the order in which they were added, and then the agenda by section and number (`orderRecordSubjects()` in `src/lib/utils/subjects.ts`). The minutes print no «Σειρά συζήτησης» for that order. The reads give the subjects in the order in which they were added (`SUBJECT_ADDED_ORDER` in `src/lib/db/subjectOrder.ts`).
- The poll's request to the task orders the subjects by their first utterance of any status. No derived row depends on that order.

### Subject headings print the official agenda title
`Subject.agendaItemTitle` holds the item as written on the official agenda. `processAgenda` fills it for new meetings. The minutes print it in the table of contents, in each subject heading, and in cross-references. A subject without a title, for example one that summarize created, prints its summary name instead; `agendaItemTitleOrName()` in `src/lib/utils/subjects.ts` holds that rule. Web pages keep showing the summary name. The Diavgeia decision matcher receives the same title as the subject text of the poll request: the official wording matches decision titles far better than the summary name (issue #616).

### Excerpt and references are markdown
`Decision.excerpt` and `Decision.references` are stored as markdown to preserve PDF structure (bullet points, numbered lists, tables). Richness varies by municipality — Vrilissia has 14+ numbered reference items per decision, while Zografou often uses a single generic phrase.

### Dual creation pattern
`Decision`, `MeetingAttendance`, `SubjectAttendance` and `SubjectVote` rows can be created automatically (tracked by `taskId`) or manually (tracked by `createdById`), and carry a `source`. The derivation replaces the `decision`-sourced rows, and the manual votes of the items that the office entered. All other manual rows survive a re-derive. `SOURCE_PRECEDENCE` in `src/lib/derivation/types.ts` says which source wins when two state different values for one fact. The office's entry (below) gives the manual rows.

On `Decision`, `createdById` says who linked the document. `enteredByOffice` is a different fact: the office entered the decision from the Draft Minutes. `enteredById` says who entered it.

## The office's entry of the Draft Minutes

The council's office keeps handwritten Draft Minutes (Πρόχειρο Πρακτικό) of each meeting. It can type them into the decisions page (issue 1029). From the entry, the office gets the Πίνακας αποφάσεων with no decision document. Every municipality and body can use the entry. There is no setting.

**The page.** The entry has no mode of its own. For the first five days after the meeting (the days that the law gives for the Πίνακας), the questions card asks three things in order: who was present, which out-of-agenda items the meeting had, and what the body decided on each item (`EntryGuide`). After the five days the card asks them only when the office started the entry and did not complete it. The entry of one item is a step of the row panel (`ItemEntryForm`, inside `LinkPanel`), so it stays possible after the five days. While the guide does not show and no summarize ran, a card in the rail holds the controls of the out-of-agenda items (`OutOfAgendaCard`): add, remove, and the answer «Όχι, κανένα» with its undo. A number that the office entered shows as plain text in the table. It becomes a link when a document is linked.

**Who may change what.** The office fills what is empty, and it changes what it entered. An item that the office marked withdrawn stays the office's, also when a document is linked to it. The page and the server ask the same rules (`src/lib/decisions/entry.ts`). `saveItemEntry()` refuses an item whose decision came from a document only, and `saveAttendance()` refuses when the documents gave the attendance and the office entered none (`fromDocument`). The office can still change the title of an item that has only a document: `saveItemTitle()` saves the title alone, because the title comes from the agenda and not from the document. `clearItemEntry()` takes the entry of an item back.

The entry writes the models that the documents fill. Each fact has a mark that the office entered it. The user ids (`createdById`, `editedById`, `enteredById`) only say who. The deletion of the account empties them, and the marks stay:

| The office enters | Where it goes |
|---|---|
| An out-of-agenda item | `Subject` with `nonAgendaReason: outOfAgenda` and `addedByOffice` |
| A new title | `Subject.agendaItemTitle`, with `titleSetByOffice` |
| A withdrawn mark | `Subject.withdrawn`, with `withdrawnOrNoDecisionSetByOffice`. On an out-of-agenda item, the mark of the office says that the item was withdrawn («Αποσύρθηκε»). The mark of summarize says that the body did not accept the item as urgent («Δεν εγκρίθηκε»). `withdrawnMeaning()` in `src/lib/utils/subjects.ts` holds this rule. When the office saves «Αποσύρθηκε» on an item that summarize marked, the mark becomes the one of the office. An undo then removes it. |
| An item that the body discussed and took no decision on | `Subject.noDecision`, with `withdrawnOrNoDecisionSetByOffice`. A `Decision` with `enteredByOffice` holds its «Περίληψη». The subject waits for no document (`DECISION_ELIGIBLE_SUBJECT_WHERE`), and it has no votes. |
| The decision number, the «Περίληψη», unanimous or majority | `Decision` with `enteredByOffice`. `pdfUrl` stays null until the document is linked. A number that the office typed has the mark `decisionNumberSetByOffice`. The minutes print the number before the document is linked, and not the «Περίληψη». |
| A party or a member with κατά, λευκό, παρών or αποχή | `Decision.entryPicks`, as the office named them. The derivation writes the `SubjectVote` rows of source `manual` from them. |
| The opening roll call | `MeetingAttendance` rows of source `manual`. One save (`saveAttendance()`) replaces the roll call and the changes together. The form lists the members of the body. Where the minutes print a ΔΗΜΑΡΧΟΣ line, it also lists the mayor. Such a mayor is not in the count of the members, and the picks do not offer them. The saved mark decides for a person with no arrival or departure that has an effect, and for a person whose changes do not settle it. For every other person, the changes decide (below). |
| An arrival or a departure | `AttendanceEvent` of source `manual`, anchored to the item (`SUBJECT`, timing `DURING`). When the item is withdrawn, the change takes effect at the next item that is not withdrawn (`placeOfficeChanges()` in `src/lib/derivation/placeEvents.ts`). With no such item, the change has no effect. When changes from two items meet at one item, only their sum takes effect there. The changes of a person, in the order of discussion, give the presence at the start (`statusAtStart()` in the same file): absent before an arrival, present before a departure. A change at a withdrawn item counts at its own place in that order. An arrival and a departure at one item have no order between them, and the later changes can settle it: a member who left at item 2, came back at item 2 and left at item 5 was present at the start. When no change settles it, the form leaves the mark open, present by default, and asks the office for it (`openAtStart()`). Changes that cannot all have happened, as two departures with no return between them, are saved as they are. The form then shows that a change is missing (`missingChanges()`). It shows the same for a departure of a member whom the office marked absent at the start. While the order of discussion is not known (`discussionOrderKnown`), these notices say that the order can still change. When the office removes an out-of-agenda item, the changes at it go to the next item in the order of discussion (`removeOutOfAgendaItem()`), and so do the changes that are typed in an open form. The confirmation names that item and the members. The removal can complete the decision numbers and so change the order. The office then checks that the item is the correct one. |
| The protocol number of the Πίνακας | `CouncilMeeting.decisionsTableProtocolNumber` |
| «Δεν υπάρχουν έκτακτα θέματα» | `CouncilMeeting.noOutOfAgendaItems` |

Every write that the derivation reads derives the meeting again (`src/lib/db/meetingEntry.ts`): the attendance, an item, the undo of an item, and an out-of-agenda item that the office adds or removes. A title alone, the protocol number and «Δεν υπάρχουν έκτακτα θέματα» do not.

**The derivation.** An entered decision is the record of its subject. It stores the picks of the office, not the members. Each derivation expands them (`expandPicks()` in `src/lib/decisions/entryPicks.ts`): a party names its members present at the item, and a member named alone keeps that vote over the vote of the party. A member who is absent has no vote. Before a roll call exists, a party names its members on the body. The named votes are the manual rows, and the other present members get FOR, as for a page. After a change of the attendance or of a decision number, the names and the result follow, and the office does not save the item again. The form and the Πίνακας ask the same module for the members of a party. The derivation writes no `decision` row for a member that the entry names, so a subject keeps one vote row per member. A document that arrives later is only compared with the entry: a different decision number, result, vote, opening roll call or attendance at an item raises `ENTRY_DISAGREES` (warning, audit mode, superadmins only). The numbers are compared only when the office typed one (`decisionNumberSetByOffice`). An item with no decision has no votes, also when it has a document. A document that states a vote on such an item raises one `ENTRY_DISAGREES`. For a person that the office's roll call names, only the office's changes move the attendance. A page's list or a page's arrival or departure does not move it, and the minutes do not print that arrival or departure. The pages still set the attendance of a person that the office's roll call does not name. A decision with `enteredByOffice` and no document is not a document: the poll, the eligibility checks and the minutes readiness still wait for its PDF (`withDocument()` in `src/lib/decisions/document.ts`, `AWAITING_DOCUMENT_SUBJECT_WHERE`).

The attendance of the office and the attendance that the documents state are two facts. `replayAttendance()` replays each one alone. The office's replay gives the presence rows of the people that it names. The replay of the documents gives the votes of an item with a document and no entry, and every check of a page: a cut list, a vote of an absent member, a printed count, the named voters. So these votes and checks are the same as in a meeting with no entry. One case differs: the documents resolve no roll call. A meeting with no entry then derives nothing. With an entry, FOR is inferred from the office's attendance, moved by what the pages state. A check that needs the attendance of the documents raises nothing, with two exceptions that use what their own page prints: a cut list, from the roll call of the page, and the named voters, from the list or the roll call of the page.

| What can disagree | What counts | Who sees it |
|---|---|---|
| The number, the result or a vote of an entered item, against its document | The entry | Superadmins: `ENTRY_DISAGREES` (`decisionNumber`, `result`, `vote`) |
| An entered item with no decision, against a document that states a vote | The entry: the item has no votes | Superadmins: `ENTRY_DISAGREES` (`noDecision`) |
| The office's attendance, against a roll call, a list or a change that the pages state | The office's attendance, for the presence rows | Superadmins: `ENTRY_DISAGREES` (`rollCall` at the start, `attendance` at an item) |
| A vote that a document names, on an item with no entry, of a member that the office has absent | Both: the vote stays, and the member stays absent | Superadmins: `ENTRY_DISAGREES` (`attendance`). When the documents also have the member absent, the last row applies instead. |
| The attendance that the votes of a document use, on an item with no entry, against the office's attendance, where no page states the difference. For example, the office enters a departure that no page states, and the member has a vote υπέρ on an item where the member is absent. | Both: the votes stay as the document gives them, and the attendance stays as the office entered it | Superadmins: `ENTRY_DISAGREES` (`attendance`), one time for each difference, at the first item where the vote does not fit the office's attendance: a member with a vote whom the office has absent, or a member whom the office has present and who has no vote. Where the vote fits, there is no issue. For example, the page names every voter and does not name the member who left. A difference that one of the rows above reports gives no second issue. When the documents say nothing about the attendance, the votes use the office's attendance, and there is no issue. |
| The documents against each other, or a page against itself | The rules for a meeting with no entry | City admins and superadmins: the code of that contradiction, for example `VOTE_BY_ABSENT_MEMBER` or `LIST_CUT`. The codes that say that a page moved the attendance of a member (`IMPLIED_CHANGE`, `SOURCES_DISAGREE` about attendance, `LIST_DROPS_PRESENT`, `LIST_ADDS_ABSENT`) do not show for a member that the office entered. |

All these issues show in audit mode only.

**A later poll.** The poll request carries the decision number that the office entered for each subject with no document (`enteredDecisionNumber`), and the number that an earlier read took off each known document. The task server links a document that declares the meeting and prints that number to the subject, before the resolver call (`pairByEnteredNumber()` in opencouncil-tasks). The poll adds the PDF and the reading to an entered decision. It keeps `summary`, `voteResultPhrase`, and a `decisionNumber` that the office typed (`decisionNumberSetByOffice`). When the office left the number empty, the entry takes the number of the document. The document's own values stay in `Decision.extraction`, where the derivation compares them. A reset of the reading clears only what the reading wrote. An unlink of the document keeps the entry, without a number that came from the document.

**A re-run of processAgenda or summarize.** `saveSubjectsForMeeting` keeps a subject that the office holds (`isHeldByOffice()` in `src/lib/db/subject-helpers.ts`). An arrival or a departure of the office at the item also holds it. It does not delete such a subject, and it keeps its withdrawn mark. It matches a held out-of-agenda item by its id, and then by its name. It keeps the title only when the office wrote it (`titleSetByOffice`). An undo of the entry removes the withdrawn and no-decision marks. The office still holds the item, so a re-run does not set them again. Summarize gets the office's subjects with their ids. When the office closed the list of out-of-agenda items (`outOfAgendaListClosed()`), the request carries `outOfAgendaComplete: true`. Summarize then assigns the discussion to the office's items and creates no other out-of-agenda subject. The app drops a new one if the task returns it anyway. After a summarize, the office can only rename the out-of-agenda items: it cannot add or delete one. Each of these runs derives the meeting again, also a pasted agenda. The entry of the office stays, and its attendance and votes follow the new items and their order.

**The order of discussion.** A body whose decision numbers follow the order in which it took up the items has the convention `decisionNumbersFollowDiscussion`. While no utterance of the meeting is linked to a subject, the order starts from the order of the Πίνακας: the out-of-agenda items first, and then the agenda. When the body has the convention and every subject that takes a decision has a number, the derivation orders the subjects by their numbers instead. A withdrawn item and an item with no decision have no number. Such an item is placed by the rule for an item with no utterances (`sortSubjectsByDiscussionOrder()`). It stays after the item before it on the Πίνακας and before the next one, unless the body took these two up the other way round. The out-of-agenda items and the agenda are placed each by themselves. That place is an estimate until the transcript, and the attendance around the item can be wrong. The form of the item names the arrivals and departures at it, also those that are typed in the open attendance form and not saved. The attendance form shows a notice while one stands at such an item. Both ask the office to check the attendance. No text shows for the attendance at an item with no decision when nobody arrived or left at it. The minutes use the same order. Once utterances are linked, the order of the transcript applies. The convention is on for the two Zografou bodies. The presence at the start follows the order too. After a decision number, a new agenda or a new transcript changes the order, the meeting derives again, and the derivation reads the presence of each person at the start again. The attendance form, the opening roll call of the minutes and the Πίνακας then agree with it, and the office does not save the attendance again. An edit of the transcript by a person derives nothing, and neither does a change of the withdrawn or the out-of-agenda mark on the page of a subject: they wait for the next derivation. The form reads the order when the page loads and after each write of the entry.

**The result.** A vote is unanimous when nobody voted κατά, also when members voted λευκό (`calculateVoteResult()`). When κατά has as many votes as υπέρ, or more, the item is not approved. The office enters no such result: the votes give it, also when nobody voted υπέρ. For an entered item, the result that the office chose counts only while no presence is known at the item. The Πίνακας and the preview of the form ask the same function (`entryResult()` in `src/lib/utils/decisionResult.ts`). This holds for every municipality.

**The Πίνακας.** The DOCX has the four columns of the table that Zografou posts: «α/α», «Αριθμ. Απόφασης», «Θέμα», «Περίληψη - Ψηφοφορία». One cell holds the result, the «Περίληψη» and the members who did not vote FOR (`namedVoteGroups()` in `src/lib/decisionsTable/namedVotes.ts`). On a council, a party shows as a whole, with the surnames of its members, when every member of the party present at the item voted the same way. A committee names each member with the party. An entered item prints only the «Περίληψη» that the office wrote.
