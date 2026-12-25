# Authority types: municipalities and regions

**Concept**

A `City` row holds one local authority. The authority is a municipality (δήμος) or a region (περιφέρεια). The column `City.authorityType` says which. The two kinds share every table, every page and every tool.

**Why it exists**

A region has its own council, its own head and its own name forms. A text that calls a region «δήμος» is wrong, and a search that reads «Περιφέρεια Αττικής» as the city of Athens gives the wrong meetings. So each place that depends on the kind reads it from the row, and one file holds the rules.

## Where the rules are

`src/lib/utils/authority.ts` holds the rules that depend on the kind. It has type-only Prisma imports, so a Client Component can import it.

| Need | Use |
|---|---|
| Is this row a region? | `isRegion(city)` |
| The message of a pair | `t(authorityKey('key', city))` |
| The bodies that a kind can have | `authorityAllowsBodyType`, `REGION_BODY_TYPES` |
| The documents that the platform builds for a kind | `authorityHasDocument` |
| Each value of the enum, or a value from a URL | `AUTHORITY_TYPES`, `toAuthorityType` |
| A Greek text that is not in a message catalog | `authorityNounEl`, `toAuthorityEl`, `officialNameEl`, `authorityWithShortNameEl`, `AUTHORITY_FORMS_EL` |

The rule that makes a city public does not read the kind. `PUBLIC_CITY_WHERE` in `src/lib/cityStatus.ts` applies to a region as it applies to a municipality: the statuses `demo` and `supported` are public.

## Texts

### Message pairs

A message that names the authority is a pair of leaves, `municipality` and `region`:

```json
"councilEyebrow": {
    "municipality": "Το δημοτικό συμβούλιο",
    "region": "Το περιφερειακό συμβούλιο"
}
```

The code reads the pair with `t(authorityKey('councilEyebrow', city))`. Write the call directly inside the translator call. `translation-key-references.test.ts` reads such a call as a reference to one leaf for each value of the enum. A kind with no text fails there, not on a page.

`src/lib/__tests__/region-catalog.test.ts` checks the pairs in the four locales (`el`, `en`, `fr`, `sr`):

- A region text has no municipal word. `MUNICIPAL_WORDS` holds the words for each locale.
- The two leaves of a pair take the same ICU arguments. The exceptions are in `PAIRS_WITH_OWN_ARGUMENTS`.
- The two leaves of a pair have different texts. A pair can keep one text only when the text is correct for the two kinds. Add such a pair to `PAIRS_WITH_ONE_TEXT`, with the locales where the two leaves are the same. A member of a keyword list is out of this check.

When one text is correct for the two kinds in every locale, do not make a pair. Write one neutral message, as `notificationOutcome.reason.cityUnsupported` does («αυτού του δήμου ή αυτής της περιφέρειας»).

### Greek texts outside the catalogs

Some Greek texts are not in the message catalogs: the offer letter, the usage report, the consultation pages and some emails. They take the noun from `AUTHORITY_FORMS_EL`:

- `authorityNounEl(type, case, { capital, article })` gives «τον δήμο», «της Περιφέρειας», or the noun alone.
- `toAuthorityEl(type, { capital })` joins the preposition «σε» to the article: «στον δήμο», «στην Περιφέρεια».
- `officialNameEl(city, case)` gives the official name with its article in a case: «του Δήμου Χανίων», «την Περιφέρεια Αττικής». It reads `name_municipality`. A name that does not start with the noun of its kind gets the noun before it: «τον Δήμο Χανιά».
- `authorityWithShortNameEl(city, shortName, case)` keeps the text that a municipality had before regions, the noun and the short name («τον Δήμο Χανιά»). A region gets its official name, because a short name of a region («Αττική») does not follow «Περιφέρεια» in the nominative.

The consultation views read the kind from `useConsultationAuthority()`. The consultation page sets it with `ConsultationAuthorityProvider`. The hook throws when no provider is above it. A default kind would show «Δήμος» on a region page with no error.

### Emails

An email template that names the authority keeps its copy for each locale in the template file, and takes `authorityType` as a prop. `ConsultationResponseEmail.tsx` and `HighlightCompleteEmail.tsx` are the examples. `AuthEmail.tsx` does the same for the email that confirms a comment on a consultation: `pendingCommentForEmail` reads the kind with the quote of the comment. The function that sends the email selects `authorityType` with the city.

## Search

The Elasticsearch index has no field for the kind of authority. A filter by kind is a list of city ids that the app builds, as the realm filter is.

**The filter by kind.** `SearchRequest.authorityTypes` keeps the cities of the given kinds. The search API, the MCP `search` tool and the search page all send it. `searchSubjectsInRealm` (`src/lib/search/core.ts`) reads the kind of each city of the realm and keeps the ids that match. `getCityAuthoritiesInRealm` (`src/lib/db/cityAuthority.ts`) gives the kind of a list of ids. The filter also applies to a city that the model reads from the query: a city of another kind does not become a filter. On the search page, the filter is the URL parameter `authorityType`. The city list of the page shows it as one entry for each kind («Όλοι οι δήμοι», «Όλες οι περιφέρειες») when the realm has the two kinds.

**The query reading.** `extractFilters` (`src/lib/search/filters.ts`) gives the model the list of the cities of the realm. When the list holds a region, each line also gives the kind and the official name, and the prompt carries `REGION_RULE`:

- A query that names the region as an authority selects the region, and no municipality inside it. «Περιφέρεια Αττικής» does not select the Municipality of Athens.
- A query that names a municipality does not select its region.
- The bare name of an area («στην Αττική») selects no authority and is no place for the proximity boost.

No code checks the text of the query against the names of the regions. The model applies the rule. The prompt of a realm with no public region is the prompt from before the regions.

**Place lookups.** A region is no candidate for the geocoding of a place name. So a region adds no Google request to a search. See [public-work-limits.md](./public-work-limits.md).

**Related subjects.** The «Άλλοι δήμοι» list of a municipal subject holds subjects of other municipalities only. For a subject of a region, the list has the title «Αλλού» and holds subjects of every other authority. `searchRelatedSubjectsInRealm` (`src/lib/search/core.ts`) makes the list of ids that a subject can relate to.

## MCP

The MCP texts (`src/lib/mcp/`) use these words:

- **city**: the row and its id (`cityId`, `list_cities`, `get_city`). The names of the tools and of the parameters do not change.
- **authority**: the organization that the row holds.
- **municipality** and **region**: where the kind matters.

`list_cities` and `get_city` return `authorityType`. Each subject of `search`, `list_hot_subjects` and `list_nearby_subjects` has `authorityType` too. The `search` tool and the `list_hot_subjects` tool take `authorityTypes`. For `list_hot_subjects`, the filter is a list of city ids that `mcpListHotSubjects` builds, as the search does.

## A new text or a new feature

1. Find the city that the code already has. Add `authorityType` to its select when the select does not have it.
2. For a text in a message catalog, make a pair in the four locales and read it with `authorityKey`.
3. For a Greek text outside the catalogs, use `authorityNounEl` or `officialNameEl`. Do not write «δήμος» in a string.
4. For a query that must keep one kind, build a list of city ids. Do not add a field to the index.
5. Run `npx jest src/lib/__tests__/region-catalog.test.ts`.

## Limits

- A query that names a region and a place gets no proximity boost for the place.
- The filter by a city does not find the subjects of the region whose area contains the city.
- French and Serbian have region texts for every pair. A Serbian speaker did not read the Serbian texts yet.
- Marketing pages, legal pages and pricing texts still name municipalities only.
