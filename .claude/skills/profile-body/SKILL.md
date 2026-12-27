---
name: profile-body
description: Find out how a Greek municipal body (Δημοτικό Συμβούλιο, Δημοτική Επιτροπή) or a regional one writes its decisions on Diavgeia, and set its decision conventions — choose representative meetings, read their decisions as page images, propose each value with its quote, stop for approval, save through the MCP, then check the first poll. add-city calls it for a new Greek city. Use it alone when a body has no conventions, when they are doubtful, or when its decisions changed form.
---

# profile-body

`pollDecisions` reads the decisions of a body only when the body has decision conventions: a record of what its documents state, and how. A wrong value gives wrong attendance and votes on every meeting. This skill finds the values from the documents, and a person approves them.

You and your subagents do all the reading. No step before the first poll spends money on the task server.

## Before you start

- **Tools.** The OpenCouncil MCP with a superadmin token (`get_city`, `list_people`, `update_administrative_body`, `get_meeting_decisions`, `get_decision_reading`, `start_task`), the Diavgeia MCP, the Notion MCP, and the Diavgeia CLI:
  ```bash
  D="npx -y -p @schemalabs/diavgeia-cli@0.3.0 diavgeia"   # or: nix run github:schemalabz/diavgeia-cli/v0.3.0#diavgeia --
  ```
- **Can we save?** `update_administrative_body` must accept `decisionConventions`. If the connected server does not have the field yet, run up to the approval and say that the save waits for a deployment.
- **What the body has.** `get_city(cityId)` returns, in its `admin` block, the `diavgeiaUnitIds` and the `decisionConventions` of each body. A record with `provenance.source: "manual"` was confirmed by a person: propose changes against it, field by field. A body with no units has no scope: find them first (country guide «Greece» in Notion, "Diavgeia units of each body"), or stop and say so.
- **The fields.** The input schema of `update_administrative_body` describes every field and value, in the words of the admin form. Read it there. Do not work from memory: fields are added.
- **Working folder.** `.context/<date>-<cityId>-profile/` (untracked): `pdf/`, `tables/`, `evidence/<body>-<meeting>.md`. It holds working files only. What the team needs later goes to Notion (step 8).

Profile the council and the committee separately. They differ in almost every city.

## 1. List the body's decisions

```bash
$D decisions list --org <org uid> --body <unit uid> --from 2026-01-01 --json > <dir>/<body>.json
```
For a scope `unit:signer`, keep only the decisions of that signer (`signerIds`), with your own filter: the `--signer` option of CLI 0.3.0 has no effect. From the numbers and dates, note:
- how many of the year's decision numbers are on Diavgeia. A gap is normal (Glyfada's council: 89 of 130), and a decision that is not there can never be linked;
- numbers typed wrong in the metadata (a wrong year, a number out of sequence): count them once, as what the page prints;
- decisions of another body in the unit, and signs of a wrong scope. Report them. Do not change the units without approval.

## 2. Choose the meetings

The sample unit is a **whole meeting**, never single decisions: what the present list means shows only when you compare the decisions of one meeting before and after an arrival. Take two meetings per body that together cover the most cases, after July 2026 (the half-term change altered the form in several cities). At least one must have an arrival or a departure.

**a. The decisions table of the municipality.** Since July 2026, Law 5314/2026 (art. 133 §2) asks for a table of the decisions of each meeting, and most municipalities publish one. Names differ: «Πίνακας αποφάσεων», «Πίνακας δημοσίευσης αποφάσεων», «Πίνακας συζητηθέντων θεμάτων», «Περίληψη θεμάτων». Look under the body's section of the site, its announcements, and the site's own search. A table gives, for free, the decision numbers of one meeting and usually the result of each. Shortlist the meetings with split votes, abstentions («λευκό», «παρών», «απείχε») and out-of-agenda items. Some municipalities publish only a yearly list with no results: it still groups the decisions by meeting.

**b. Meetings with an arrival or a departure.** Most tables do not show them. Read one decision of the body to learn how it writes attendance. Then use one of two ways.

When the body writes a sentence, search inside the PDFs for its words:
```bash
$D search query --org <org uid> --unit <unit uid> --content '<word>' --from <date> --to <date> --all --json
```
Try «συνδέθηκε», «αποχώρησε», «αποσυνδέθηκε», «προσήλθε κατά». Read one hit before you trust a word: «αποχώρησε» in Glyfada was twice about a tenant, and «προσήλθε» alone matches «δεν προσήλθαν» on every page. The search probably misses scanned PDFs, so no hit is not proof of no arrival.

When the body writes no sentence, or the search finds nothing, the lists can still change: Argos moves a late member from ΑΠΟΝΤΕΣ to ΠΑΡΟΝΤΕΣ and says nothing. Download the decisions of a few months, take the printed number of members present from the text (`pdftotext -layout`), and look for a number that changes inside one meeting. Use this text only to choose meetings. It is never evidence for a value.

**c. No table.** Group the decisions of step 1 by consecutive numbers and by the meeting date that each page prints, and find split votes with the same search («κατά πλειοψηφία», «μειοψήφησε»).

Two sessions on one day are two meetings: group by session number, not by date.

When the site has tables, compare them with step 1: they name the decisions that Diavgeia does not have.

If the two meetings leave a case open, add a third. For a body with no arrival in 2026, search the earlier years of the term before you accept `unknown`: Heraklion's council stated one arrival in 1,567 decisions, and it settled the field.

## 3. Read the pages

Download every decision of the chosen meetings:
```bash
$D decisions download <ΑΔΑ> [<ΑΔΑ> …] -o <dir>/pdf --skip-existing
```
Give each meeting to one subagent (Sonnet is enough; about 15 decisions and 1–5 minutes each), all in parallel. It reads the PDFs with the Read tool, as page images, never through `pdftotext`: broken fonts, two columns and tables lose exactly what we look for. Ask for **evidence, not verdicts**, each with the ΑΔΑ and the exact line:
- the opening lists as printed, with their headers, and the quorum sentence with its number («σε σύνολο N … παρόντα M»);
- every arrival and departure sentence, what it is pinned to, and **which list, if any, the person is in on that page**. Then the same person on the decisions before and after it;
- the closing block: does it name people («ΤΑ ΜΕΛΗ»), who is missing from it, and does it change inside the meeting;
- the vote sentence of every decision: who is named for, against, λευκό, παρών, αποχή; unanimous or split;
- the sentence about the mayor, and whether the mayor is in a member list;
- substitutes («αναπληρώνει», «αναπλ. μέλος»), and whether the page says whom they replace;
- absence from a vote, and recusals;
- a second roll call on the page. Council pages often quote a whole committee decision with its own ΠΑΡΟΝΤΕΣ;
- anything unusual, and any page that differs from the others of its meeting.

The subagent returns text. Write it to `evidence/`. Open yourself every page that a doubtful value depends on.

## 4. Decide each value

- **rollCallLayout.** Prose counts as lists: «παρόντα τριάντα δύο, δηλ. … ότι οι κ.κ. … δεν προσήλθαν» is `present_and_absent`. Check the list sizes against the printed number.
- **presentListMeaning.** The decisive field. Follow one person who arrived late:
  - in the absent list or in neither list, also after the arrival ⇒ `opening`;
  - in the present list from the first decision, and counted in the quorum ⇒ `cumulative`;
  - moves between the lists from one decision to the next ⇒ `per_decision`, also when no sentence states the arrival;
  - no arrival or departure anywhere, or evidence both ways ⇒ `unknown`, with the number of decisions and years searched.
- **attendanceChangeAnchors.** Each anchor that the sentences use. «του 8ου θέματος» ⇒ `agenda_item`; «προ ημερησίας», «πριν τη συζήτηση των θεμάτων» ⇒ `phase`; «στο σημείο αυτό», «του θέματος αυτού» ⇒ `subject`; «στην απόφαση 286» ⇒ `decision_number`. A sentence about absence from the vote of this decision is `subject` too. No sentence at all ⇒ an empty list.
- **statesPerDecisionAttendance.** On when the closing block names people **and** the names follow the arrivals and departures, whether a sentence states them or the present list shows them. Names that never change ⇒ off, and say that the sample could not test it. A closing list that still names a member whom the page says was out of the room is a prediction for step 6.
- **listOmitsSecretary.** Only when the closing block names people and a member is the secretary.
- **namedVoters.** Look at unanimous and split decisions apart. Named on both ⇒ `all`; only on split ones ⇒ `all_when_split`; only those who did not vote for ⇒ `dissenters_only`. When pages differ inside a meeting, take `dissenters_only`: `all` would record the unnamed majority as not voting.
- **mayorStatedSeparately.** On for a sentence of its own. Off when the mayor is a row in the list, as a mayor who chairs the committee usually is.
- **usesSubstitutes, statesPerVoteAbsence.** Only from the body's own attendance and votes. «Αναπληρωματικό μέλος» in the text of a decision (an appointment elsewhere) is not evidence. For a sentence that few decisions have, give the count: a rare true case still turns the flag on.
- **The form changed during the year.** Take the value of the newest meetings, and say from when. The older meetings are a doubt for step 7.
- **A field not in this list.** Read its description in the tool, and look for its evidence in the same pages.

## 5. Notes: empty unless needed

The notes go into the prompt that reads each decision of the body. A needless note costs on every page, and one made the reader drop a correct recusal. Propose a note only when it passes all three checks:
1. The base prompt does not say it: `EXTRACTION_SYSTEM_PROMPT` in `src/tasks/utils/decisionPdfExtraction.ts` of `schemalabz/opencouncil-tasks` (`gh api` reads it).
2. The hint of a value you chose does not say it: `messages/en/admin.json` → `conventions`.
3. Without it, wrong attendance or votes would be stored. The derivation handles «ΟΜΟΦΩΝΑ» with a named λευκό, and changes repeated on every page.

Never a fact that is true of every municipality. At most two sentences, in Greek, with one ΑΔΑ as evidence. An example that passed: «Οι αποφάσεις του Συμβουλίου παραθέτουν συχνά ολόκληρη απόφαση της Δημοτικής Επιτροπής με το δικό της παρουσιολόγιο· η παρουσία του Συμβουλίου είναι μόνο η πρώτη ενότητα.»

## 6. Roster check and predictions

- Compare the names on the pages with `list_people(cityId, activeOnly: false, tier: "all")`. A member or an alternate who sat and has no role in the body loses attendance and votes. A different spelling can fail to match. Report both. A gap in roles before July 2026 is expected after add-city: say it once.
- Write what the first poll should show for each body: known errors of the source, people who will not match, issues that the site will raise and why, and pages whose vote a person must judge (a unanimous result with members named against). Step 8 checks them.

## 7. APPROVAL

One message per body. The reader has not seen the documents, so give enough to check each value without opening your files:

1. **Target**: environment, city, body, and the record that it has now (none, or the old values).
2. **What was read**: each meeting with its date and number of decisions, why it was chosen, and the table's link. How many of the body's decisions Diavgeia holds.
3. **Values**, doubtful ones first, then the certain ones. Every field of the record, off flags included:

   | Field (label of the Greek form) | Value | Quote | Decision | What it changes |
   |---|---|---|---|---|

   The labels are in `messages/el/admin.json` → `conventions`. The decision is a link: `https://diavgeia.gov.gr/doc/<ΑΔΑ>`. For a doubtful value, say what argues against it and what would settle it. For `presentListMeaning`, name the person and the decisions on both sides of the arrival.
4. **Notes**: the exact text, the ΑΔΑ and the three checks. The rejected candidates, one line each with the check that failed.
5. **Not seen**: the cases that the sample does not cover.
6. **Roster problems and predictions** (step 6).
7. **What happens next**: the save records the user as the person who confirmed. It calculates the attendance and votes of the body's meetings again, at no cost. The next poll of a meeting reads its unread decisions, at about $0.10–0.20 each.
8. **The Notion page** that step 8 will write, in outline.

Then ask for a yes per body. An answer that changes a value is an approval of that value, not of the others: repeat the final record when anything changed. Do not send the user to the admin form.

## 8. Save, poll, check, record

1. **Save**: `update_administrative_body(cityId, bodyId, decisionConventions)` with every field, and `survey: {profiledAt, documentsSampled}`. The record is replaced whole. Compare the returned `changes` with what was approved.
2. **First poll.** It needs a meeting of the body whose summarize has finished, because out-of-agenda subjects exist only then. It is paid: say how many decisions it will read, get a yes, then `start_task(pollDecisions)`. With no such meeting, say that the values are not tested yet.
3. **Check** the meeting with `get_meeting_decisions`, and with `get_decision_reading` for one decision with an arrival, one split vote and each decision with an issue. Compare the roll call, the changes and the votes with the pages, and with the municipality's table. Go through the predictions of step 6 one by one.
4. **A wrong value**: go back to the approval with the new evidence. A changed record is not applied to decisions that were already read: `reset_decision_reading` clears one, and the next poll reads it again, paid. The user decides.
5. **Record it in Notion**: one sub-page, «Αποφάσεις στη Διαύγεια», under the page of the city in the Δήμοι database (search by the city's name; for a region, ask where). The user's yes at step 7 covers it. Update an existing sub-page in place. Keep it to one screen per body: units and signers, share of decisions on Diavgeia, the link of the decisions tables and what they show, the meetings read, each value with its quote and ΑΔΑ, notes and rejected notes, what was not seen, the result of the first poll, and the date. No PDFs and no raw evidence.

## Report

Per body: saved or waiting, the doubtful values, what the first poll confirmed or did not test, roster problems for a person to fix, and the link of the Notion sub-page.

## Never

- Never save a value that the user did not approve in this session, and never save to production unless the user asked for production.
- Never start a poll without a yes.
- Never give a value without a quote. An absence is stated with the number of decisions read.
