# After the poll: how a decision gets linked to its item

## Concept

Each agenda item that takes a decision gets one decision document. The poll makes each link that it is sure of, with no person. A person on the decisions page, or an assistant through the MCP tools, corrects the rest. This guide shows who can do what, and what the system does after each change. It stays at the level of the flow. The linked guides and the code hold the rules.

Read it before you change the poll, the decisions page or a decision tool.

## The two records

| Record | What it is | How long it lives |
|---|---|---|
| Candidate | A document that a poll found on Diavgeia. The poll read its first page: the session date, the body and the number. | For ever, one per ΑΔΑ. It is open, linked or dismissed. |
| Decision | The link of one document to one item. It also holds the reading of the document: the attendance, the votes and the text. | Until somebody unlinks or replaces it. The reading goes with it. |

A decision is **candidate-backed** when a candidate points at it. An unlink returns that candidate to the meeting, so the link can be made again. A document that a person added from outside Diavgeia has no candidate. An unlink of it deletes the only record.

## The flow

```mermaid
flowchart TD
    subgraph DV["Diavgeia"]
        published["Decisions published<br/>(after the meeting)"]
    end
    subgraph OC["OpenCouncil"]
        fetch["Poll: fetches the documents of the body<br/>from the meeting date on"]
        place["Reads the first page of each one:<br/>session date, body, number"]
        match["Matches the documents of this meeting<br/>to the items that have no decision"]
        read["Reads each linked document:<br/>attendance, votes, text"]
        derive["Derives the attendance and the votes<br/>of the meeting"]
    end
    subgraph PA["Person on the decisions page, or assistant through the MCP tools"]
        review["Links or dismisses a candidate"]
        lookup["Looks an ΑΔΑ up"]
        manual["Adds a PDF from outside Diavgeia"]
        undo["Unlinks or replaces a link"]
    end

    cand[/"Candidates of the meeting"/]
    dec[/"Decision of an item"/]

    published --> fetch --> place --> cand
    place --> match
    match -->|"sure of the item"| dec
    match -->|"not sure"| cand
    cand --> review --> dec
    lookup --> fetch
    manual --> dec
    dec --> undo
    undo -->|"candidate-backed"| cand
    dec -->|"a poll"| read --> derive
```

The poll comes back on its own while an item of the meeting has no decision. It comes less often with time, and then it stops. [task-architecture.md](../task-architecture.md) has the schedule.

A poll matches only the items that have no decision. It never moves a link that exists.

A poll reads each linked document that is not read yet, its own new links included.

## Who can do what

A person works on the decisions page. An assistant works through the MCP tools, and the decision tools are for superadmins. Both use the same writes, so the same rules hold on both paths.

| Action | Decisions page | MCP tools |
|---|---|---|
| See the items, the links, the candidates and the issues | Yes | Yes |
| Link or dismiss a candidate | Yes | Yes |
| Bring in a Diavgeia decision that the poll did not find, by its ΑΔΑ | Yes | Yes |
| Add a PDF from outside Diavgeia | Yes | Yes |
| Unlink | Yes | Yes |
| Replace the decision of an item | One confirmed action | One transaction, after the user confirms |
| Correct the number of a linked decision | Only for a PDF that a person added | Yes |
| Settle two items that claim one ΑΔΑ | One step | Two steps: unlink, then link |
| See what was read from one decision, and the attendance and the votes derived from it | Yes. The origin of each row and the sentences of the document: superadmin, in audit mode | Yes |
| Derive the attendance and the votes of the meeting again | Superadmin, in audit mode | Yes |
| Reset the reading of one decision | Superadmin | Yes |
| Reset the readings of the whole meeting | Superadmin | No |
| Force a new reading of every decision of the meeting | Superadmin | No |
| Start a poll | City admin | City admin |

On both paths, an ΑΔΑ reaches an item only through a candidate.

## What the system does after a change

| Change | What happens next |
|---|---|
| A new link by the poll | The same poll reads the document, and the meeting is derived again. |
| A new link by a person or an assistant | The document is not read yet. The page counts such links, and its poll button asks for one reading of all of them. A person who links several thus starts one poll. Without it, the next poll of the meeting reads them. The meeting is then derived again. |
| A PDF from outside Diavgeia, on the page | The page starts a poll at once. |
| A link through the MCP tools | The answer says whether the document is read, and it asks for a poll when it is not. |
| An unlink | The reading goes with the link. The meeting is derived again without it. |
| A replace, or a move to another item | The same as an unlink and a new link. The next poll reads the document again. |
| A reset of a reading | The link stays. The reading goes, and the meeting is derived again without it. The next poll reads the document again. The task server keeps the answers of its reader, so the same reader gives the same reading. |
| A correction of the number | The link and the reading stay. The meeting is derived again at once, so the attendance and the votes follow the new number. |

## An item that the office entered

The council office can enter the decision of an item from its Draft Minutes, before the document exists. [meeting-documents.md](./meeting-documents.md) describes the entry. Such an item has a decision with no document, so the poll still looks for its document.

- **A link** fills the entry with the document. The number, the result and the text of the office stay.
- **An unlink or a replace** takes away the document only. The entry stays, and a candidate returns to the meeting.
- **The MCP tools** show no decision for the item until a document is linked.

## A link to the wrong item

A read document prints its own item number. When that number is not the number of the item that holds the document, the meeting shows the issue `ITEM_NUMBER_DISAGREES`. An item out of the agenda has no number, so there a person compares the titles.

To correct the link, unlink the document and link its candidate to the right item. The document is then read again by the next poll.

## Documents outside Diavgeia, and corrected copies

- **Outside Diavgeia.** Some decisions are only on the site of the municipality. A person adds the PDF by hand. It has no ΑΔΑ and no candidate. The poll does not find it on Diavgeia, but the poll reads it.
- **A corrected copy under the same ΑΔΑ («ορθή επανάληψη»).** The document URL stays, and the PDF behind it changes. The link stays.
- **A corrected copy with a new ΑΔΑ.** It arrives as another candidate of the meeting. A person replaces the old link with it.

## Known limits

- **The version of an act is not read.** After a corrected copy under the same ΑΔΑ, a stored reading still describes the old PDF.
- **An unread decision can wait for its automatic poll.** The cron polls a fully linked meeting again when a decision has no reading, on the same schedule as other meetings: once a week from the fourth week, and not after 90 days. A person can start a poll at any time.
- **A reading of an old version gets no automatic poll.** The next poll of the meeting reads the document again, but a fully linked meeting is not polled for this reason alone.
- **A body with no conventions record gets no reading.** A poll links its documents and reads none of them. See [meeting-minutes.md](./meeting-minutes.md#a-body-with-no-record).
- **A corrected number of a Diavgeia decision can be lost.** A later reading of the document writes the printed number back. A number typed for a PDF from outside Diavgeia stays.

## See also

- [meeting-minutes.md](./meeting-minutes.md): how the readings become the attendance and the votes, and the rules of the minutes send.
- [../task-architecture.md](../task-architecture.md): the poll task, the cron and the manual poll.
- The code: `src/lib/tasks/pollDecisions.ts` (the poll), `src/lib/db/decisionLinks.ts` (each link write), `src/lib/mcp/adminTools.ts` (the tools, with what each one takes and gives).
