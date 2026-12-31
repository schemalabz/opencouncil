# Limits on public entry points that reach paid services

**Concept**

Some entry points need no session and start work that a provider bills: a model call, a Google lookup, a job on the task server. Each of them has a ceiling, so that a crawler or a script cannot run up a bill before the invoice shows it.

**Why it exists**

In October 2026 the Google Places usage went from about 5,000 requests in a month to more than 170,000. Every subject page linked to `/search?query=<the subject's title>`. A search with a query in its URL runs when the page opens, and it read the title for filters: one model call, and two Google requests for every municipality when the title named a place. Crawlers followed one such link per subject. No code counted the requests, and no log named the caller.

## The five questions for a public entry point

When an entry point needs no session and reaches a paid service, answer each of these.

| Question | What the code offers |
|---|---|
| **Reach.** Can a program get to it? | `isAutomatedClient` in `src/lib/crawler.server.ts`: a crawler, an HTTP library, a headless browser, or a request with no user agent. `admitPerson` in `src/lib/rate-limit/request.ts` for an entry point that only a person's browser uses, where a wrong refusal costs the reader little. `admitClient` counts the client and refuses no user agent: use it in the middle of a form. `robots.txt` (`src/app/robots.ts`) and `rel="nofollow"` for a link that starts work. |
| **Work per request.** Does this request need the paid work? | Do the work only for the caller that needs it. The search reads its query for filters only for a person's question; see `admitPublicSearch`. |
| **Repetition.** Does the same request pay twice? | `createCache` in `src/lib/cache/index.ts`. Throw on a failure, so that the cache keeps answers only. |
| **Ceiling.** What is the most a day can cost? | A cap per client and a shared budget, both in `src/lib/rate-limit/publicWork.ts`. |
| **Visibility.** Who called, and how much? | The limiter alerts Discord on the first refusal of a cap in an hour, and once in a window when a shared budget passes half. Every search logs its entry point and whether a program sent it, next to the id of the search. The request record of the same trace holds the path, the user agent and the client address (`docs/infrastructure.md`, Logs). |

## The three kinds of ceiling

All three live in `src/lib/rate-limit/publicWork.ts`, which holds one table for each. They use the shared limiter (`src/lib/rate-limit/limiter.ts`): the counts are in Valkey, so every container sees the same window. Without `CACHE_URL` the counts are in the memory of the process.

**A cap per client** counts the requests of one network address at the entry point (`claimClientWork`). Where the entry point decides later whether the work starts, the cap counts where the work starts (`claimClientWorkAt`), as `decision-poll` does. `reverse-geocode` is the exception on purpose. It also counts a cell that the cache already holds. Its cap is on how often one client asks, and a person asks a few times. An IPv6 client is its /64 (`addressGroup` in `src/lib/utils/clientAddress.cjs`). A counter key holds a keyed hash of the address, never the address. The cap stops a script. It does not stop a slow crawler, which stays under any cap that a person can live with. Where the work draws on a shared budget per day, the cap has a second part per day, so that one client cannot spend the budget alone. The place lookups of a search are the exception: see "What the numbers mean". The contact form has no part per day, because its budget is per hour. The cap per client of the contact form holds one client to 5 in each of its own hour windows. The window of the client and the window of the budget do not start at the same time. So one client can send up to 10 of the 60 in one window of the budget.

**A shared budget** counts the billed calls where the call is made, whoever asked for it (`claimSharedBudget`). It is the real ceiling. When it is spent, the work stops for every caller until the window ends. Put the claim inside the cached function, so that only a cache miss counts.

**A cap per address** counts the emails to one email address, from every client together (`claimAddressWork`). A sign-in email has one (5 per hour) and the contact form has one (3 per hour). The key holds a keyed hash of the address.

All of them fail open: when Valkey does not answer, the request goes through uncounted, and the team gets one alert per ten minutes. A count waits at most one second for Valkey. After such a wait, the counts of the next five seconds do not wait. The cached paid answers are in the same Valkey, so they are paid again in that time.

Where a paid answer is cached, the cache is the Next cache (`createCache`). Its namespace changes with each build, so each deploy starts it again, and the first search for each known text or place after a deploy pays again.

These Google lookups have no cache: the suggestions and the place details of an address field (`getPlaceSuggestions`, `getPlaceDetails`), and `GET /api/geocode`. None of the three had a cache before these limits. Their caps and budgets bound the cost of a repeat. The reverse geocode of the signup and the place lookups of a search have a cache.

### Caps per client

| Surface | Cap | Per day | Entry point | Past the cap |
|---|---|---|---|---|
| `search` | 300 per 10 minutes | | `search()` Server Action, `POST /api/search`, `GET /api/map/search` | Refused: 429, or `limited` in the response of the Server Action |
| `search-extraction` | 120 per hour | 600 | the same three, counted on a cache miss | The search runs on the text alone |
| `places-autocomplete` | 120 per 10 minutes | 1,000 | `getPlaceSuggestions` | Answers `OVER_QUERY_LIMIT` |
| `places-details` | 40 per 10 minutes | 300 | `getPlaceDetails` | Answers `OVER_QUERY_LIMIT` |
| `geocode` | 40 per 10 minutes | 300 | `GET /api/geocode` | 429 |
| `reverse-geocode` | 20 per 10 minutes | 300 | `reverseGeocodePlace` | Answers `limitExceeded` |
| `decision-poll` | 10 per hour | 60 | `requestPollDecisionForSubject`, counted on a job start in `src/lib/tasks/pollDecisions.ts`. A click that joins a running poll is not counted | Status `refused` |
| `magic-link` | 30 per hour | | the `signIn` callback of `src/auth.ts`, before each sign-in email | The sign-in page names the wait |
| `contact-form` | 5 per hour | | `submitContactForm` | The form answers "Too many requests" |

The search page searches at each pause in typing, so one question is three or four readings. That is why the cap on readings counts only the ones that are paid, and why it is higher than a count of questions suggests.

A query longer than 300 characters (`MAX_EXTRACTION_QUERY_LENGTH`) is not read for filters: a person types a few words. The search runs on the text alone, and the API answers 200 with empty `derivedFilters`.

### Shared budgets

| Budget | Cap | Counted in | Past the budget |
|---|---|---|---|
| `search-extraction` | 3,000 per day | `src/lib/search/filters.ts`, on a cache miss | The search runs on the text alone |
| `search-geocode` | 700 per day | `src/lib/search/filters.ts`, one per place and municipality, on a cache miss | The search runs without the proximity boost |
| `google-places-autocomplete` | 4,000 per day | `src/lib/google/geo.ts` | The lookup answers `OVER_QUERY_LIMIT` |
| `google-places-details` | 1,500 per day | `src/lib/google/geo.ts` | The lookup answers `OVER_QUERY_LIMIT` |
| `google-geocoding` | 2,000 per day | `src/lib/google/geo.ts` | The lookup answers `OVER_QUERY_LIMIT` |
| `decision-poll` | 300 per day | `src/lib/tasks/pollDecisions.ts`, polls that readers start | Status `refused` |
| `mcp-anonymous-semantic` | 5,000 per hour | `src/lib/mcp/data.ts`, callers without a token | The search runs on the words alone |
| `contact-form` | 60 per hour | `src/lib/actions/contact.ts`, emails of the contact form | The form answers "Too many requests" |

A window starts at the first hit and lasts its length. It is not a calendar day.

One window of a Google budget can hold two windows of `search-geocode`, because the windows do not start at the same time: 1,400 place lookups of search. That is 1,400 of the 4,000 suggestion requests and 1,400 of the 1,500 details requests. A flood of searches therefore cannot spend a Google budget alone, but it can leave the address fields only 100 details requests in that window.

### What the numbers mean

The numbers are a first estimate. A normal day in September 2026 was about 180 Places requests. The Google budgets together allow 7,500 requests in a day. That is about 40 times a normal day, and a month at that ceiling is more than the month of the incident. The ceiling does not make such a month cheap. It makes it visible on its first day: the limiter alerts when a budget passes half, and again when it is spent. Lower a number when a few weeks of alerts show the room that real use needs.

Inside one day window of a client, its part per day is at most a quarter of the budget that its surface draws on. The two windows do not start at the same time, so one window of a budget can hold two day windows of one client. In that window one client can take up to half of the budget. Each of the two geocoding surfaces takes at most 300 of the 2,000 requests of `google-geocoding` in one of its own day windows. The windows of the two surfaces and the window of the budget do not start together. So in one window of the budget, the two surfaces together can take up to three fifths of `google-geocoding`.

The place lookups of a search are the exception. They have no part per client, because one search that names a place and no municipality costs one lookup for each municipality of the realm: a part per client would stop a real reader after a few such searches. One client can therefore spend all of `search-geocode` in a day, about 54 such searches with 13 municipalities. Search then runs without the proximity boost for every reader until the window ends, and that client has also taken up to 700 requests of each Places budget, or up to 1,400 when two windows of `search-geocode` fall inside one window of a Places budget. Add a part per client if the alerts show such a client.

A shared budget can also be spent by several clients together. The feature is then off for every reader until the window ends. The other choice is no ceiling.

Not counted here: the hosted embedding of a search on the page, the map and the API. It has no cache either. The cap of `search` per client is its only bound.

## Business rules

- A refusal degrades where it can. A search past a budget still answers, without the extra work. A lookup has no cheaper form, so it answers that it is unavailable.
- A Server Action does not throw for a refusal. A throw reaches the team as an alert (`onRequestError` in `src/instrumentation.ts`), and a script can throw as often as it likes. It returns a value that says so. The same goes for malformed input. `onRequestError` sends one alert per place that throws in ten minutes (`src/lib/requestErrorAlert.ts`), and every error stays in the log. That bounds the alerts of a throw that nobody expected. It is not a reason to throw.
- On `POST /api/search` a program is the expected caller. Nothing there depends on the user agent. The caps and the cached reading bound its cost.
- The query of a program on the search page or the map is not written to the record of searches (`skipQueryLog` in `admitPublicSearch`).
- A headless browser with its default user agent (`HeadlessChrome`, Playwright, Lighthouse) is a program for `isAutomatedClient`. On the search page and the map it gets no filters read from the query, the address box of the map answers 429, and the "fetch decision" button is refused. To check these features with a script, give the browser the user agent of a normal browser.
- The MCP server has no cap per client. claude.ai and ChatGPT reach it from a few addresses that all their users share. Notis (`services/notis`) calls it without a token too, so the searches of Notis share the budget `mcp-anonymous-semantic` with every other caller without a token.
- Every Places or Geocoding request of the app leaves from `src/lib/google/geo.ts`. A new use of those APIs goes through that module, so that it is counted.
- Avoid one link per record to a URL that starts paid work when it opens. Where one exists (the "see more" link of a subject), it has `rel="nofollow"`, its target is disallowed in `robots.txt`, and the target is cheap for a program.
- The two public forms that send an email have their caps in the same table: the sign-in email (`src/lib/auth/magicLinkLimit.ts`) and the contact form (`src/lib/actions/contact.ts`). Each counts the client first, then the address, so that a client past its cap does not use up the count of an address.

## What an alert means

`🚦 Rate limit reached: <surface>` names the surface and the cap (`client`, `client-day`, `address` or `all`). Each deployment has its own alert window, so a refusal on staging does not silence the same alert on production.

- Cap `client` or `client-day`: one address sends many requests. The alert does not name the address, and neither does a log line. The request records in PostHog do: filter on the route of the surface and group by client address. For a search, the log line `Search Session Started` carries `origin`: the entry point, and whether a program sent it.
- Cap `address`: many emails to one email address, from any client.
- Cap `all`: the budget of the window is spent. The work is off until the window ends. Check whether the traffic is real use (raise the number) or a crawler (close its way in).

`🚦 Half of a budget used: <budget>` comes before that refusal. It names the budget, its number and its window. A shared budget sends it once in each window, at the first count above half of its number: count 2,501 of `mcp-anonymous-semantic`, count 31 of `contact-form`. The refusal alert comes later, when the count goes past the full number. The work is still on, so there is time for the same check. When this alert comes in every window, normal use is above half, and the number is too low. A cap per client or per address sends no such alert. A count that Valkey does not answer sends none either.

## The ceiling outside the code

The budgets here protect the bill only while Valkey answers. Set a daily quota on the key in the Google Cloud console as well, and a budget alert on the billing account. For the model calls, the spend limit of the Anthropic account has the same part.

Set the quota of Google above the budgets in this guide. The budgets then refuse first: a refused lookup does not leave, and the team gets one alert per hour. The quota of Google is the last line, for the time when Valkey does not answer. A quota below the budgets is reached first, and each lookup after that is a request that Google refuses.

## What the code cannot show

- The cap per client reads the address from the `do-connecting-ip` header, through `connectingAddress` in `src/lib/utils/clientAddress.cjs`. It holds only while the edge of App Platform replaces a value that the client sends in that header. That file records the check on staging. To repeat the check: send 301 searches in ten minutes, each with another value in that header. A 429 on the last one means that the edge replaces it.
- A request that did not pass the edge has no address, and no cap per client counts it. On a local run and on a preview that is every request. In production it must be none. The shared budgets count in every environment. To see a cap per client on a preview, send the `do-connecting-ip` header yourself: nothing replaces it there.
