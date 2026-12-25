import * as z from 'zod';
import { AdministrativeBodyType, Realm } from '@prisma/client';
import type { McpServer, ServerContext } from '@modelcontextprotocol/server';
import { identityFromContext } from './auth';
import { currentAdminAccess, currentMcpIdentity } from './realm-context';
import { registerAdminTools } from './adminTools';
import { category, run, runStructured } from './toolSupport';
import { cityProfileSchema, getCityToolInput } from './citySchemas';
import { latitude, longitude } from '@/lib/zod-schemas/primitives';
import { jsonPageFields } from '@/lib/zod-schemas/listQuery';
import { TIER_SCOPE_RULE, tierScopeSchema } from '@/lib/zod-schemas/administrativeBody';
import { searchAuthorityTypesSchema } from '@/lib/zod-schemas/search';
import {
    mcpCreateHighlight,
    mcpFetch,
    mcpGenerateHighlightVideo,
    mcpGetHighlight,
    mcpGetCity,
    mcpGetMeeting,
    mcpGetParty,
    mcpGetPerson,
    mcpGetSubject,
    mcpGetSubjectTranscript,
    mcpGetTranscript,
    mcpListCities,
    mcpListHighlights,
    mcpListHotSubjects,
    mcpListNearbySubjects,
    mcpSetHighlightShowcase,
    mcpListMeetings,
    mcpListPeople,
    mcpSearch,
} from './data';

const paginationShape = {
    page: jsonPageFields.page.default(1).describe('Page number, starting at 1'),
};

/**
 * The body-type filter list_meetings and search share. min(1): the data layer
 * skips an empty filter, so `[]` would widen the query to every body — the
 * opposite of what passing it means.
 */
const administrativeBodyTypesFilter = z.array(z.enum(AdministrativeBodyType)).min(1).optional()
    .describe('Restrict to bodies of these kinds, inside the tier: council (Δημοτικό or Περιφερειακό Συμβούλιο; also matches meetings with no body, from cities imported before bodies existed), committee (Δημοτική or Περιφερειακή Επιτροπή), community (Δημοτική Κοινότητα; municipalities only), youthCouncil (Δημοτικό Συμβούλιο Νέων). A type narrows and never widens: a secondary youth council needs `tier` as well');

/** The tier switch every reader list shares (see BodyScope). */
const tierFilter = tierScopeSchema.optional().describe(`Which tiers of body: ${TIER_SCOPE_RULE}`);

/**
 * The render settings both highlight write tools accept. Shared so the two
 * never advertise different capabilities for the one renderer.
 */
const renderOptionsShape = {
    aspectRatio: z.enum(['default', 'social-9x16']).default('default')
        .describe('"default" is landscape (16:9); "social-9x16" is vertical, for Reels/TikTok/Stories'),
    includeCaptions: z.boolean().default(true).describe('Burn subtitles into the video'),
    includeSpeakerOverlay: z.boolean().default(true)
        .describe('Show the speaker\'s name, role and party on screen'),
};

export function registerOpenCouncilServer(server: McpServer) {
    server.registerTool(
        'search',
        {
            title: 'Search subjects',
            annotations: { readOnlyHint: true, openWorldHint: false },
            _meta: category('discovery'),
            description:
                'Full-text and semantic search over council meeting subjects (agenda items). ' +
                'Filter by city, kind of authority (municipality or region), person, party, administrative body, topic or date range. With a query, results are ' +
                'ranked by relevance, not by date: the top hit is not the most recent match, and ' +
                'absence from the first page is not absence from the record — page on, or widen ' +
                'the filters, before concluding something does not exist. It ranks subjects, not ' +
                'meetings — to find when a body last met, use list_meetings. ' +
                'Omit the query to list everything matching the filters, newest first — e.g. all ' +
                'subjects a person spoke about, or all subjects in a date range. ' +
                'Returns compact results with URLs; each result has `authorityType`, the kind of the authority whose council discussed the subject. ' +
                'use get_subject / get_subject_transcript with a result id for details. `pagination.total` is ' +
                'the search index\'s own match count — report it as approximate ("about N"), and ' +
                'note it and `pagination.totalPages` are omitted when results had to be withheld. Read `note` when it is ' +
                'present: it says that results were withheld, that the ranking used only the words of the query, or that the authorityTypes filter left nothing to search. It searches subjects, so ' +
                'a meeting that is transcribed but not yet summarized has nothing here to match — use ' +
                'list_meetings before you report that a topic was never discussed.',
            inputSchema: z.object({
                query: z.string().optional().describe('Search query (Greek works best). Omit for a filter-only listing sorted by date'),
                cityIds: z.array(z.string()).optional().describe('Restrict to these city IDs (see list_cities)'),
                authorityTypes: searchAuthorityTypesSchema.optional()
                    .describe('Restrict to authorities of these kinds: municipality (δήμος) or region (περιφέρεια). A region is its own authority with its own council: its subjects are not the subjects of the municipalities in its area. With cityIds also set, a city must match both'),
                personIds: z.array(z.string()).optional().describe('Restrict to subjects a person spoke about'),
                partyIds: z.array(z.string()).optional().describe('Restrict to subjects a party spoke about'),
                administrativeBodyIds: z.array(z.string().min(1)).min(1).optional()
                    .describe('Restrict to subjects of meetings of these administrative bodies, in any tier (see get_city). An unknown id is an error, not an empty list. With administrativeBodyTypes also set, a subject must match both'),
                administrativeBodyTypes: administrativeBodyTypesFilter,
                tier: tierFilter,
                topics: z.array(z.string()).optional()
                    .describe('Restrict to these topic labels, as returned in results (e.g. "Παιδεία", "Συγκοινωνίες"). An unknown label answers with the full list'),
                dateFrom: z.iso.date().optional().describe('ISO date (YYYY-MM-DD), inclusive'),
                dateTo: z.iso.date().optional().describe('ISO date (YYYY-MM-DD), inclusive'),
                pageSize: jsonPageFields.pageSize.max(20).default(10),
                ...paginationShape,
            }),
        },
        (args, ctx: ServerContext) => run(() => mcpSearch(args, identityFromContext(ctx)))
    );

    server.registerTool(
        'list_hot_subjects',
        {
            title: 'List hot subjects',
            annotations: { readOnlyHint: true, openWorldHint: false },
            _meta: category('discovery'),
            description:
                'The most-discussed subjects across all cities (municipalities and regions) over a recent period, ranked ' +
                'by debate time — start here for "what is happening in the councils", a weekly ' +
                'roundup, or picking topics worth clipping. Covers every city at once (no ' +
                'city id needed) and does not depend on the search index. It ranks summarized ' +
                'meetings only — a meeting that is transcribed but not yet summarized has no ' +
                'subjects to rank, so use list_meetings to find those. Each subject has `authorityType`: ' +
                'the kind of the authority whose council discussed it. Read `note` when it is present: ' +
                'it says that the authorityTypes filter left nothing to rank.',
            inputSchema: z.object({
                daysBack: z.number().int().min(1).max(365).default(7)
                    .describe('How far back to look, in days'),
                cityIds: z.array(z.string()).optional()
                    .describe('Restrict to these cities (omit for all of them)'),
                authorityTypes: searchAuthorityTypesSchema.optional()
                    .describe('Restrict to authorities of these kinds: municipality (δήμος) or region (περιφέρεια). With cityIds also set, a city must match both'),
                topics: z.array(z.string()).optional().describe('Restrict to these topic labels'),
                tier: tierFilter,
                limit: z.number().int().min(1).max(50).default(10),
            }),
        },
        args => run(() => mcpListHotSubjects(args))
    );

    server.registerTool(
        'list_nearby_subjects',
        {
            title: 'List subjects near a location',
            annotations: { readOnlyHint: true, openWorldHint: false },
            _meta: category('discovery'),
            description:
                'Recent council subjects around a geographic point — "what has the council discussed ' +
                'about this neighborhood" (for the decision, follow up with get_subject). ' +
                'Resolves the covered municipality containing the point, then returns subjects ' +
                'pinned within the radius first, followed by recent municipality-wide subjects; each ' +
                'group is ranked by a recency/discussion blend, like the site\'s own nearby widgets. ' +
                'distanceMeters is the subject\'s distance from the point — null means a ' +
                'municipality-wide subject with no pinned location, NOT something near the point, so ' +
                'count only non-null distances when saying how much happened "nearby". Results only ' +
                'cover the municipality\'s recent meetings: meetingsScanned and oldestMeetingScanned ' +
                'bound the window, so report an empty list as "nothing since {oldestMeetingScanned}", ' +
                'never as "nothing ever".',
            inputSchema: z.object({
                lat: latitude.describe('Latitude (WGS84)'),
                lng: longitude.describe('Longitude (WGS84)'),
                radiusMeters: z.number().int().min(50).max(10000).default(1000)
                    .describe('Radius in meters around the point for location-pinned subjects'),
                tier: tierFilter,
                limit: z.number().int().min(1).max(50).default(10),
            }),
        },
        args => run(() => mcpListNearbySubjects(args))
    );

    server.registerTool(
        'fetch',
        {
            title: 'Fetch a record',
            annotations: { readOnlyHint: true, openWorldHint: false },
            _meta: category('discovery'),
            description:
                'Fetch the full content of a single record by id. Accepts a subject id (default), or ' +
                'prefixed ids: "city:{cityId}", "person:{personId}", "party:{partyId}", "meeting:{cityId}/{meetingId}". ' +
                '"city:{cityId}" returns the get_city profile, with its `admin` block for a superadmin or an admin of the city.',
            inputSchema: z.object({
                id: z.string().min(1),
            }),
        },
        (args, ctx: ServerContext) => run(() => mcpFetch(args.id, identityFromContext(ctx)))
    );

    server.registerTool(
        'list_cities',
        {
            title: 'List municipalities and regions',
            annotations: { readOnlyHint: true, openWorldHint: false },
            _meta: category('directory'),
            description: 'List the cities available on OpenCouncil, with ids and counts. A city is a municipality or a region: authorityType says which.',
            inputSchema: z.object({
                realm: z.enum(Realm).optional()
                    .meta({ description: 'Superadmins only: list another realm than the one of this domain (list_realms names them).' }),
                includePending: z.boolean().optional()
                    .meta({ description: 'Superadmins only: include the cities that are not public yet, with their status and content language.' }),
            }),
        },
        (args, ctx: ServerContext) => run(() => mcpListCities(identityFromContext(ctx), args))
    );

    server.registerTool(
        'get_city',
        {
            title: 'Get municipality or region',
            annotations: { readOnlyHint: true, openWorldHint: false },
            _meta: category('directory'),
            description:
                'Get the profile of a city (a municipality or a region, see authorityType): its political parties, and its administrative ' +
                'bodies — the council, committees, κοινότητες and youth councils that hold meetings. A region has a council and committees only. ' +
                'Each body carries the id that list_meetings and search filter by, and its tier. A secondary body ' +
                '(every youth council, by default) shows its meetings only when you pass `tier` or its id; a body type narrows inside the tier. ' +
                'Includes status, realm, language, timezone, ' +
                'official names and compact boundary metadata; null boundary means no outline is stored. ' +
                'For a superadmin or an admin of the city, not for the admin of one body, `admin` holds the stored settings of the city and of each body.',
            inputSchema: getCityToolInput,
            outputSchema: cityProfileSchema,
        },
        (args, ctx: ServerContext) => runStructured(() => mcpGetCity(args.cityId, identityFromContext(ctx)))
    );

    server.registerTool(
        'list_people',
        {
            title: 'List council members',
            annotations: { readOnlyHint: true, openWorldHint: false },
            _meta: category('directory'),
            description:
                'List the people of a city (councillors, the mayor or the head of the region, etc.) with their roles and party. ' +
                'By default, the people of the primary tier: a person whose every role is on a secondary body ' +
                '(a youth council, by default) is listed only when you pass `tier`.',
            inputSchema: z.object({
                cityId: z.string().min(1),
                activeOnly: z.boolean().default(true).describe('Only people with currently active roles'),
                tier: tierFilter,
            }),
        },
        args => run(() => mcpListPeople(args.cityId, args.activeOnly, args.tier))
    );

    server.registerTool(
        'get_person',
        {
            title: 'Get person',
            annotations: { readOnlyHint: true, openWorldHint: false },
            _meta: category('directory'),
            description: 'Get a person profile with all their roles. Use search with personIds to find what they discussed.',
            inputSchema: z.object({ personId: z.string().min(1) }),
        },
        args => run(() => mcpGetPerson(args.personId))
    );

    server.registerTool(
        'get_party',
        {
            title: 'Get party',
            annotations: { readOnlyHint: true, openWorldHint: false },
            _meta: category('directory'),
            description: 'Get a political party with its members.',
            inputSchema: z.object({ partyId: z.string().min(1) }),
        },
        args => run(() => mcpGetParty(args.partyId))
    );

    server.registerTool(
        'list_meetings',
        {
            title: 'List meetings',
            annotations: { readOnlyHint: true, openWorldHint: false },
            _meta: category('meetings'),
            description:
                'List the meetings of a city (a municipality or a region), newest first (or soonest first for ' +
                'upcoming). Unfiltered it mixes scheduled meetings in with held ones, and a ' +
                'scheduled meeting sorts ahead of every held one — pass timeFilter to separate ' +
                'them. administrativeBodyIds answers "when did this body last meet": pair it ' +
                'with timeFilter "past" for the last held session, "upcoming" for the next one. ' +
                'Each row carries subjectCount, hasTranscript and summarized: `hasTranscript: true` ' +
                'with `summarized: false` is a meeting that is transcribed but not yet summarized — ' +
                'with no subjects, or with the agenda document\'s items only — and get_transcript ' +
                'still holds everything that was said in it. '
                + 'Read scheduleStatus before you call a row the last meeting of a body: a '
                + '"postponed" or "cancelled" meeting did not take place on its date. '
                + 'postponedFromDate is set on the new meeting of a postponement. '
                + 'A caller who may see the unreleased meetings of the city gets them too, '
                + 'of every tier when it passes no tier.',
            inputSchema: z.object({
                cityId: z.string().min(1),
                from: z.iso.date().optional().describe('ISO date (YYYY-MM-DD), inclusive'),
                to: z.iso.date().optional().describe('ISO date (YYYY-MM-DD), inclusive'),
                timeFilter: z.enum(['upcoming', 'past']).optional()
                    .describe('Keep only meetings already held ("past") or still to come ("upcoming"). Omitted, the list holds both'),
                administrativeBodyIds: z.array(z.string().min(1)).min(1).optional()
                    .describe('Restrict to these administrative body ids, in any tier (see get_city). An unknown id is an error, not an empty list. Takes precedence over tier and administrativeBodyTypes'),
                administrativeBodyTypes: administrativeBodyTypesFilter,
                tier: tierFilter,
                pageSize: jsonPageFields.pageSize.max(50).default(10),
                ...paginationShape,
            }),
        },
        (args, ctx: ServerContext) =>
            run(() =>
                mcpListMeetings(
                    args.cityId,
                    {
                        page: args.page,
                        pageSize: args.pageSize,
                        from: args.from,
                        to: args.to,
                        timeFilter: args.timeFilter,
                        tier: args.tier,
                        administrativeBodyIds: args.administrativeBodyIds,
                        administrativeBodyTypes: args.administrativeBodyTypes,
                    },
                    identityFromContext(ctx)
                )
            )
    );

    server.registerTool(
        'get_meeting',
        {
            title: 'Get meeting',
            annotations: { readOnlyHint: true, openWorldHint: false },
            _meta: category('meetings'),
            description:
                'Get a council meeting with its agenda. Each subject carries discussionSeconds — how ' +
                'long it was actually debated, the best proxy for which subjects mattered, since ' +
                'agenda order does not reflect weight. Subjects are returned in agenda order. ' +
                'An empty `subjects` list does not mean an empty meeting: subjects come from a ' +
                'summarization step that runs after transcription, so a meeting can hold the full ' +
                'verbatim record and no agenda yet. Read `hasTranscript` and `summarized` — while ' +
                '`summarized` is false, the subjects are at most the agenda document\'s items, with no ' +
                'discussion, no contributions and nothing raised before the agenda; work from ' +
                'get_transcript instead (summarize it yourself, quote it, or clip a highlight ' +
                'from it) rather than reporting that there is nothing to show or that an item was ' +
                'not raised. Each subject carries nonAgendaReason: "beforeAgenda" for an item raised ' +
                'before the agenda (προ ημερησίας), "outOfAgenda" for an urgent item added to it. '
                + 'scheduleStatus "postponed" or "cancelled" means that the meeting did not take place on its date.',
            inputSchema: z.object({
                cityId: z.string().min(1),
                meetingId: z.string().min(1),
            }),
        },
        (args, ctx: ServerContext) => run(() => mcpGetMeeting(args.cityId, args.meetingId, identityFromContext(ctx)))
    );

    server.registerTool(
        'get_subject',
        {
            title: 'Get subject',
            annotations: { readOnlyHint: true, openWorldHint: false },
            _meta: category('meetings'),
            description:
                'Get a subject (agenda item) in detail: status, description, per-speaker contribution summaries, ' +
                'decision. Carries its meeting context (meetingName, meetingDate, and ' +
                'administrativeBody — the body that met, e.g. «Δημοτική Επιτροπή», or null when the ' +
                'record names none). `withdrawn` means the subject did not proceed: when `nonAgendaReason` ' +
                'is "outOfAgenda", the body did not approve it as urgent; otherwise the subject was ' +
                'withdrawn or postponed without discussion. ' +
                'Speaker `role` labels are resolved as of the meeting date (get_person ' +
                'lists roles across all time). This tool does not report the vote tally; the subject page ' +
                'at `url` shows it. For the verbatim discussion use get_subject_transcript.',
            inputSchema: z.object({ subjectId: z.string().min(1) }),
        },
        (args, ctx: ServerContext) => run(() => mcpGetSubject(args.subjectId, identityFromContext(ctx)))
    );

    server.registerTool(
        'get_subject_transcript',
        {
            title: 'Get subject transcript',
            annotations: { readOnlyHint: true, openWorldHint: false },
            _meta: category('meetings'),
            description:
                'The verbatim transcript of everything said about one subject, as utterances with ids, ' +
                'speaker names, roles (resolved as of the meeting date) and timestamps. Utterance ids ' +
                'from here are what highlight creation needs (available on authenticated connections).',
            inputSchema: z.object({
                subjectId: z.string().min(1),
                ...paginationShape,
            }),
        },
        (args, ctx: ServerContext) =>
            run(() => mcpGetSubjectTranscript(args.subjectId, args.page, identityFromContext(ctx)))
    );

    server.registerTool(
        'get_transcript',
        {
            title: 'Get meeting transcript',
            annotations: { readOnlyHint: true, openWorldHint: false },
            _meta: category('meetings'),
            description:
                'The full transcript of a meeting as speaker segments, paginated. Speaker roles are ' +
                'resolved as of the meeting date. Long — prefer ' +
                'get_subject_transcript when you care about one subject. Pass personId for ' +
                'everything one councillor said in the meeting (the way to gather their own ' +
                'moments). Pass query for the segments that say a word, a name or a body: search ' +
                'ranks subjects by their summaries, so a verbatim mention is reachable only here — ' +
                'one call per meeting. Set includeUtteranceIds to get utterance ids for highlight creation. ' +
                'This is also the whole record of a meeting that get_meeting reports with ' +
                '`hasTranscript: true` and `summarized: false` — one that is transcribed but not yet ' +
                'summarized, with no subjects or with the agenda document\'s items only. For such a ' +
                'meeting this is the only record — summarize it, quote it, ' +
                'and pick highlight utterances from it. It carries no agenda, decision or vote ' +
                'tally, so never report those from a transcript alone.',
            // Strict: a client that still sends the old segmentsPerPage gets an
            // error, not the default page size and page numbers that no longer match.
            inputSchema: z.strictObject({
                cityId: z.string().min(1),
                meetingId: z.string().min(1),
                personId: z.string().optional()
                    .describe('Only this person\'s segments (see list_people)'),
                query: z.string().trim().min(2).max(100).optional()
                    .describe('Only segments whose words contain every term, accent- and case-insensitive. ' +
                        'For «was X mentioned» and «what was said about X». Combine with personId for one ' +
                        'person\'s words on X. Matched segments carry snippets around the hits.'),
                pageSize: jsonPageFields.pageSize.max(100).default(40)
                    .describe('Speaker segments per page'),
                includeUtteranceIds: z.boolean().default(false),
                ...paginationShape,
            }),
        },
        (args, ctx: ServerContext) =>
            run(() =>
                mcpGetTranscript(
                    args.cityId,
                    args.meetingId,
                    {
                        page: args.page,
                        pageSize: args.pageSize,
                        includeUtteranceIds: args.includeUtteranceIds,
                        personId: args.personId,
                        query: args.query,
                    },
                    identityFromContext(ctx)
                )
            )
    );

    // --- Prompts ----------------------------------------------------------

    server.registerPrompt(
        'weekly_roundup',
        {
            title: 'Weekly topics roundup',
            description: 'Summarize the key topics discussed in the councils of an area recently, with a draft social post.',
            argsSchema: z.object({
                area: z.string().optional().describe('Area, municipality or region name, e.g. "Αττική" or "Athens"'),
                days: z.string().optional().describe('How many days back to look (default 7)'),
            }),
        },
        ({ area, days }) => ({
            messages: [
                {
                    role: 'user' as const,
                    content: {
                        type: 'text' as const,
                        text:
                            `Give me a roundup of the key topics discussed in the municipal and regional councils of ${area || 'Greece'} ` +
                            `in the last ${days || '7'} days. Use list_cities to find the relevant municipalities and regions, then search ` +
                            `with dateFrom/dateTo and cityIds. Group by theme, name the authorities and key speakers, ` +
                            `cite subject URLs, and end with a draft social media post (Greek) highlighting the most ` +
                            `important contributions with participant names.`,
                    },
                },
            ],
        })
    );

    server.registerPrompt(
        'councillor_profile',
        {
            title: 'Councillor activity profile',
            description: 'Profile a member of a municipal or a regional council: the key subjects they have participated in and their positions.',
            argsSchema: z.object({
                personName: z.string().describe('The councillor\'s name'),
                cityName: z.string().optional().describe('Municipality or region name, to disambiguate'),
            }),
        },
        ({ personName, cityName }) => ({
            messages: [
                {
                    role: 'user' as const,
                    content: {
                        type: 'text' as const,
                        text:
                            `Build an activity profile for councillor "${personName}"${cityName ? ` of ${cityName}` : ''}. ` +
                            `Find them with list_cities + list_people, then search with their personId to find the key ` +
                            `subjects they participated in. Read the most important ones with get_subject. Summarize their ` +
                            `main themes and positions, citing subject URLs and quoting short verbatim excerpts.`,
                    },
                },
            ],
        })
    );

    // Highlight tools (and their prompt) require authentication end to end,
    // so anonymous connections don't get them advertised at all —
    // MCP_INSTRUCTIONS still tells those users how to create a personal URL.
    // Registration runs per request (a fresh server per POST), which is what
    // makes per-caller advertisement possible. Registered last so the base
    // tool and prompt orders are identical for every caller, merely extended.
    if (currentMcpIdentity()) {
        registerHighlightTools(server);
    }

    // Same rule, one level up: the admin tools go only to a caller who has
    // admin access, and the access decides which of them. After the highlight
    // suite, so every list a caller sees is a prefix of the next larger one.
    const adminAccess = currentAdminAccess();
    if (adminAccess) {
        registerAdminTools(server, adminAccess);
    }
}

/**
 * The highlight suite: creation, rendering, listing, showcasing. Every one
 * of these requires an identity (an mcp_ token), so they are only
 * registered — and therefore only advertised — on authenticated connections.
 */
function registerHighlightTools(server: McpServer) {
    server.registerTool(
        'create_highlight',
        {
            title: 'Create highlight',
            annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
            _meta: category('highlights'),
            description:
                'Create a highlight from a selection of a meeting\'s utterances (get utterance ids ' +
                'from get_subject_transcript, or from get_transcript with includeUtteranceIds when the ' +
                'meeting has no subjects yet). The utterances need not be consecutive — skip filler ' +
                'and interruptions, or cut together moments like a question and its answer; playback ' +
                'is always in meeting order. Requires a personal MCP URL or bearer token, created on ' +
                "this site's /mcp page. Confirm the selection with the user once, before calling — " +
                'and if they want a video, pass `video` here to render it in the same call, rather ' +
                'than asking them to confirm a second time for generate_highlight_video.',
            inputSchema: z.object({
                cityId: z.string().min(1),
                meetingId: z.string().min(1),
                name: z.string().min(1).describe('Short human-readable title for the highlight'),
                utteranceIds: z.array(z.string()).min(1).describe('Utterance ids, in order'),
                subjectId: z.string().optional().describe('Subject to attach the highlight to'),
                video: z.object(renderOptionsShape).optional()
                    .describe('Render the clip in this same call — pass {} for the default landscape format. Include it only when the user has asked for a video; omitting it saves the selection alone'),
            }),
        },
        (args, ctx: ServerContext) => run(() => mcpCreateHighlight(identityFromContext(ctx), args))
    );

    server.registerTool(
        'generate_highlight_video',
        {
            title: 'Generate highlight video',
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            _meta: category('highlights'),
            description:
                'Start rendering an existing highlight into a shareable video clip, in landscape or ' +
                'vertical (9:16) format, with optional burnt-in subtitles and speaker name/party ' +
                'overlays — the same options the website offers. Use it for a highlight created ' +
                'without `video`, or to re-render one in another format: for a new highlight, pass ' +
                '`video` to create_highlight instead and save the user a second confirmation. ' +
                'Generation is asynchronous and takes a few minutes: poll get_highlight for the ' +
                'result. Calling this again with different options re-renders the clip in the new ' +
                'format; calling it with the same options returns the existing video. Requires the ' +
                'same authentication as create_highlight. Rendering spends real capacity, so ask the ' +
                'user before a render they have not requested — but never ask twice for the same clip: ' +
                'a user who already agreed to this video has confirmed it.',
            inputSchema: z.object({
                highlightId: z.string().min(1),
                ...renderOptionsShape,
            }),
        },
        (args, ctx: ServerContext) =>
            run(() =>
                mcpGenerateHighlightVideo(identityFromContext(ctx), args.highlightId, {
                    aspectRatio: args.aspectRatio,
                    includeCaptions: args.includeCaptions,
                    includeSpeakerOverlay: args.includeSpeakerOverlay,
                })
            )
    );

    server.registerTool(
        'list_highlights',
        {
            title: 'List highlights',
            annotations: { readOnlyHint: true, openWorldHint: false },
            _meta: category('highlights'),
            description:
                'The highlights you can manage, newest first — your own, plus every highlight in ' +
                'cities you administer. Use it to pick up work from a previous session ' +
                'instead of needing an id you no longer have.',
            inputSchema: z.object({
                cityId: z.string().optional(),
                meetingId: z.string().optional(),
                limit: z.number().int().min(1).max(100).default(20),
            }),
        },
        (args, ctx: ServerContext) => run(() => mcpListHighlights(identityFromContext(ctx), args))
    );

    server.registerTool(
        'set_highlight_showcase',
        {
            title: 'Showcase a highlight',
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            _meta: category('highlights'),
            description:
                'Publish (or unpublish) a rendered highlight on the city\'s pages on ' +
                'opencouncil.gr. Needs a rendered video and city-administrator rights. Ask the ' +
                'user before publishing.',
            inputSchema: z.object({
                highlightId: z.string().min(1),
                showcased: z.boolean().default(true).describe('false unpublishes it again'),
            }),
        },
        (args, ctx: ServerContext) =>
            run(() => mcpSetHighlightShowcase(identityFromContext(ctx), args.highlightId, args.showcased))
    );

    server.registerTool(
        'get_highlight',
        {
            title: 'Get highlight',
            annotations: { readOnlyHint: true, openWorldHint: false },
            _meta: category('highlights'),
            description:
                'Get a highlight and the status of its video: not_generated, generating (with progress), ' +
                'failed, or ready with the final video URL and the format it was rendered in. Use this ' +
                'to poll after generate_highlight_video.',
            inputSchema: z.object({
                highlightId: z.string().min(1),
            }),
        },
        (args, ctx: ServerContext) => run(() => mcpGetHighlight(identityFromContext(ctx), args.highlightId))
    );

    server.registerPrompt(
        'create_meeting_highlights',
        {
            title: 'Create meeting highlights',
            description: 'Find the most important subjects of a meeting and create highlights for them (requires auth).',
            argsSchema: z.object({
                cityName: z.string().describe('Municipality or region name'),
                meetingHint: z.string().optional().describe('Which meeting (e.g. "latest", a date, or a meeting id)'),
            }),
        },
        ({ cityName, meetingHint }) => ({
            messages: [
                {
                    role: 'user' as const,
                    content: {
                        type: 'text' as const,
                        text:
                            `For the ${meetingHint || 'latest'} council meeting of ${cityName}: find the meeting ` +
                            `(list_cities, list_meetings), pick the 3 most important subjects from get_meeting — rank them ` +
                            `by discussionSeconds, not agenda order — and for each ` +
                            `use get_subject_transcript to select the utterances that best capture ` +
                            `the moment. If the meeting has no subjects yet but hasTranscript is true, read ` +
                            `get_transcript with includeUtteranceIds and pick the moments from there instead. ` +
                            `Show me your proposed highlights (subject, speakers, quoted text) and ask me once ` +
                            `whether I want videos. Then create them with create_highlight in a single pass — ` +
                            `pass \`video\` in the same call if I said yes — and do not ask me to confirm each ` +
                            `render separately.`,
                    },
                },
            ],
        })
    );
}
