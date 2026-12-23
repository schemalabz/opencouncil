/** @jest-environment node */

// server.ts only closes over the data functions inside tool callbacks — it never
// calls them at registration time — so a blanket stub keeps ../data's Prisma,
// Elasticsearch and next-intl imports out of the test, without a name list that
// goes stale every time a tool is added.
jest.mock('../data', () =>
    new Proxy({ __esModule: true } as Record<string, unknown>, {
        // Memoized, not a fresh mock per access: the forwarding tests below
        // assert on the same function object the tool callback closed over.
        get: (target, prop: string) => (target[prop] ??= jest.fn()),
    })
);

// The admin tools close over ../adminData in the same way.
jest.mock('../adminData', () =>
    new Proxy({ __esModule: true } as Record<string, unknown>, {
        get: (target, prop: string) => (target[prop] ??= jest.fn()),
    })
);

// auth.ts reaches Prisma (and through it env.mjs, which jest won't transform).
// Same stub gate.test.ts uses; registration never touches the client.
jest.mock('../../db/prisma', () => ({ __esModule: true, default: {} }));

import { Realm } from '@prisma/client';
import type { McpServer, ServerContext } from '@modelcontextprotocol/server';
import { registerOpenCouncilServer } from '../server';
import { mcpRealmStore, requestContext } from '../realm-context';
import type { McpIdentity } from '../auth';
import type { McpAdminAccess } from '../adminAccess';
import * as data from '../data';
import * as adminData from '../adminData';
import { actorWith, cityGrant, realmGrant, superadmin } from '@/lib/auth/__tests__/fixtures';

const HIGHLIGHT_TOOLS = [
    'create_highlight', 'generate_highlight_video', 'list_highlights',
    'set_highlight_showcase', 'get_highlight',
];
const USER: McpIdentity = { userId: 'u1' };

const CATEGORIES = ['discovery', 'directory', 'meetings', 'highlights', 'admin'];

const MEETING_ADMIN_TOOLS = ['create_meeting', 'update_meeting', 'create_upload_url', 'complete_upload', 'list_transcript_edits', 'revert_transcript_edit', 'inspect_media', 'start_task'];
const REALM_ADMIN_TOOLS = ['update_city', 'list_realms', 'create_topics', 'create_city', 'populate_city'];
// The tools that came after the roles stay with the superadmin: bodies, decisions, contracts.
const SUPERADMIN_TOOLS = ['create_administrative_body', 'update_administrative_body', 'get_meeting_decisions', 'get_decision_reading', 'rederive_meeting', 'reset_decision_reading', 'link_decision', 'unlink_decision', 'dismiss_candidate', 'list_contracts', 'get_contract_usage', 'list_offers', 'create_offer', 'update_offer'];
const CITY_ADMIN: McpAdminAccess = actorWith([cityGrant('athens')]);
const SUPERADMIN: McpAdminAccess = superadmin();

type RecordedToolConfig = {
    title?: string;
    annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
    _meta?: { category?: string };
    description?: string;
    inputSchema?: { parse: (value: unknown) => unknown };
};
type ToolHandler = (args: never, ctx: ServerContext) => Promise<unknown>;

/** A tool context carrying the identity verifyMcpToken would have attached. */
const ctxFor = (identity: McpIdentity) =>
    ({ http: { authInfo: { extra: { identity } } } }) as unknown as ServerContext;

/** What a connection with this identity would see in tools/list & prompts/list. */
function advertised(
    identity: McpIdentity,
    { inRequestScope = true, adminAccess = null }: { inRequestScope?: boolean; adminAccess?: McpAdminAccess | null } = {}
) {
    const tools: string[] = [];
    const prompts: string[] = [];
    const meta: Record<string, RecordedToolConfig> = {};
    const handlers: Record<string, ToolHandler> = {};
    const recorder = {
        registerTool: (name: string, config: RecordedToolConfig, handler: ToolHandler) => {
            tools.push(name);
            meta[name] = config;
            handlers[name] = handler;
        },
        registerPrompt: (name: string) => { prompts.push(name); },
    } as unknown as McpServer;

    const register = () => registerOpenCouncilServer(recorder);
    if (inRequestScope) {
        mcpRealmStore.run(requestContext(Realm.greece, 'opencouncil.gr', identity, { adminAccess }), register);
    } else {
        register();
    }
    return { tools, prompts, meta, handlers };
}

describe('highlight tools are advertised only on authenticated connections', () => {
    it('withholds exactly the highlight suite from anonymous callers', () => {
        const anon = advertised(null);
        const authed = advertised(USER);

        // Asserting the *difference*, not an inventory: adding a public tool
        // needs no test edit, but a tool crossing the boundary in either
        // direction fails here.
        expect(authed.tools.filter((n) => !anon.tools.includes(n))).toEqual(HIGHLIGHT_TOOLS);
        expect(anon.tools).toEqual(authed.tools.filter((n) => !HIGHLIGHT_TOOLS.includes(n)));
        expect(authed.prompts.filter((n) => !anon.prompts.includes(n)))
            .toEqual(['create_meeting_highlights']);
    });

    it('withholds every highlight-named tool, including ones added later', () => {
        expect(advertised(null).tools.filter((n) => n.includes('highlight'))).toEqual([]);
    });

    it('fails closed when there is no request scope at all', () => {
        expect(advertised(null, { inRequestScope: false }).tools)
            .toEqual(advertised(null).tools);
    });
});

describe('admin tools are advertised by admin access', () => {

    it('withholds the whole suite from a caller with no admin access', () => {
        const admin = [...MEETING_ADMIN_TOOLS, ...REALM_ADMIN_TOOLS, ...SUPERADMIN_TOOLS];
        expect(advertised(null).tools.filter(n => admin.includes(n))).toEqual([]);
        expect(advertised(USER).tools.filter(n => admin.includes(n))).toEqual([]);
        // The identity alone decides nothing: the route resolves the access.
        expect(advertised(USER).tools.filter(n => admin.includes(n))).toEqual([]);
    });

    it('gives a city administrator the meeting tools only', () => {
        const base = advertised(USER).tools;
        const cityAdmin = advertised(USER, { adminAccess: CITY_ADMIN }).tools;
        expect(cityAdmin.filter(n => !base.includes(n))).toEqual(MEETING_ADMIN_TOOLS);
    });

    it('gives a superadmin the city tools as well', () => {
        const base = advertised(USER).tools;
        const superadmin = advertised(USER, { adminAccess: SUPERADMIN }).tools;
        expect(superadmin.filter(n => !base.includes(n))).toEqual([...MEETING_ADMIN_TOOLS, ...REALM_ADMIN_TOOLS, ...SUPERADMIN_TOOLS]);
    });

    it('gives a realm administrator the city tools as well: they onboard cities', () => {
        const base = advertised(USER).tools;
        const realmAdmin = advertised(USER, { adminAccess: actorWith([realmGrant(Realm.poland)]) }).tools;
        expect(realmAdmin.filter(n => !base.includes(n))).toEqual([...MEETING_ADMIN_TOOLS, ...REALM_ADMIN_TOOLS]);
    });

    it('offers no tool that deletes a meeting', () => {
        const { tools } = advertised(USER, { adminAccess: SUPERADMIN });
        expect(tools.filter(n => /delete.*meeting|meeting.*delete/.test(n))).toEqual([]);
    });

    it('marks the writes that lose data as destructive', () => {
        const { meta } = advertised(USER, { adminAccess: SUPERADMIN });
        const destructive = Object.keys(meta).filter(name => meta[name].annotations?.destructiveHint === true);
        // force can delete a transcript; a city update can replace a boundary; a body update replaces the unit list;
        // a new derivation replaces the derived rows, and a reset deletes a reading; a link can replace a decision,
        // and an unlink drops one; an offer update replaces the terms of a contract.
        expect(destructive).toEqual(['start_task', 'update_city', 'update_administrative_body', 'rederive_meeting', 'reset_decision_reading', 'link_decision', 'unlink_decision', 'update_offer']);
    });

    it('forwards the caller identity to the data layer', async () => {
        const { handlers } = advertised(USER, { adminAccess: SUPERADMIN });
        await handlers.start_task({ cityId: 'athens', meetingId: 'm1', type: 'transcribe' } as never, ctxFor(USER));
        expect(adminData.mcpStartTask).toHaveBeenCalledWith(USER, { cityId: 'athens', meetingId: 'm1', type: 'transcribe' });
    });

    it('accepts only the four pipeline steps for start_task', () => {
        const { meta } = advertised(USER, { adminAccess: CITY_ADMIN });
        const base = { cityId: 'athens', meetingId: 'm1' };
        expect(() => meta.start_task.inputSchema?.parse({ ...base, type: 'humanReview' })).toThrow();
        expect(meta.start_task.inputSchema?.parse({ ...base, type: 'summarize' })).toMatchObject({ type: 'summarize', force: false });
    });

    it('rejects an option of another step instead of dropping it', () => {
        const { meta } = advertised(USER, { adminAccess: CITY_ADMIN });
        const base = { cityId: 'athens', meetingId: 'm1' };
        expect(() => meta.start_task.inputSchema?.parse({ ...base, type: 'processAgenda', videoUrl: 'https://youtu.be/x' })).toThrow(/transcribe only/);
        expect(() => meta.start_task.inputSchema?.parse({ ...base, type: 'transcribe', videoUrl: 'https://youtu.be/x' })).not.toThrow();
    });

    it('rejects a meeting date without a UTC offset', () => {
        const { meta } = advertised(USER, { adminAccess: CITY_ADMIN });
        const base = { cityId: 'athens' };
        expect(() => meta.create_meeting.inputSchema?.parse({ ...base, dateTime: '2026-10-05T18:00:00' })).toThrow();
        expect(() => meta.create_meeting.inputSchema?.parse({ ...base, dateTime: '2026-10-05T18:00:00+03:00' })).not.toThrow();
    });

    it('drops derived names on create and rejects them on update', () => {
        const { meta } = advertised(USER, { adminAccess: CITY_ADMIN });
        const names = { name: 'Ειδική Συνεδρίαση για το Λιμάνι', name_en: 'Special Meeting on the Port' };
        const created = meta.create_meeting.inputSchema?.parse({ cityId: 'athens', dateTime: '2026-10-05T18:00:00+03:00', ...names });
        expect(() => meta.update_meeting.inputSchema?.parse({ cityId: 'athens', meetingId: 'm1', ...names })).toThrow();
        for (const parsed of [created]) {
            expect(parsed).not.toHaveProperty('name');
            expect(parsed).not.toHaveProperty('name_en');
        }
    });
});

describe('tool metadata', () => {
    // An invariant, not an inventory: adding a tool needs no test edit, but a
    // tool registered without annotations (which would land in the client's
    // "Other" permissions bucket) or with a category outside the known set
    // (which would mint a stray $mcp_tool_category value in PostHog) fails
    // here. Nothing else in the repo reads these fields, so this is the only
    // place that can notice. Filtering into an array makes Jest name the
    // offending tool.
    it('gives every tool a readOnlyHint and a known category', () => {
        const { tools, meta } = advertised(USER, { adminAccess: SUPERADMIN });
        expect(tools.filter(name =>
            typeof meta[name].annotations?.readOnlyHint !== 'boolean'
            || !CATEGORIES.includes(meta[name]._meta?.category ?? '')
        )).toEqual([]);
    });

    it('distinguishes rejected urgent subjects from withdrawn agenda subjects', () => {
        const description = advertised(USER).meta.get_subject.description;

        expect(description).toContain('did not approve it as urgent');
        expect(description).toContain('withdrawn or postponed without discussion');
    });
});

describe('the wording of the tools for the two kinds of authority (#994)', () => {
    // A city is a municipality or a region. A tool text that says only
    // "municipality" tells the assistant that a region is one.
    // `list_nearby_subjects` gets its region text with the map change.
    const NOT_YET = ['list_nearby_subjects'];

    it('names the region in each tool text that names the municipality', () => {
        const { meta } = advertised(USER, { adminAccess: SUPERADMIN });
        const municipalOnly = Object.keys(meta).filter(name => {
            const text = `${meta[name].title ?? ''} ${meta[name].description ?? ''}`;
            return /municipalit/i.test(text) && !/region/i.test(text);
        });

        expect(municipalOnly).toEqual(NOT_YET);
    });

    it.each(['list_cities', 'get_city'])('%s says that a city is a municipality or a region', name => {
        const { meta } = advertised(USER);

        expect(meta[name].title).toMatch(/municipalit.* region/i);
        expect(meta[name].description).toContain('authorityType');
    });
});

describe('administrative-body filtering', () => {
    // Regression guard for a real incident: an assistant asked "when did the
    // 3rd κοινότητα last meet", found no body filter on list_meetings, fell
    // back to relevance-ranked search, and reported a session six months
    // stale. The filter has to reach the data layer, not just the schema.
    beforeEach(() => jest.clearAllMocks());

    it('accepts both body filters on list_meetings', () => {
        const schema = advertised(USER).meta.list_meetings.inputSchema!;
        expect(schema.parse({
            cityId: 'athens',
            administrativeBodyIds: ['body-1'],
            administrativeBodyTypes: ['community'],
        })).toMatchObject({
            administrativeBodyIds: ['body-1'],
            administrativeBodyTypes: ['community'],
        });
    });

    it('forwards the tier of list_meetings, list_people, list_hot_subjects, list_nearby_subjects and search to the data layer (#829)', async () => {
        const { handlers, meta } = advertised(USER);
        const base = { cityId: 'athens', lat: 38, lng: 23.7 };
        for (const tool of ['list_meetings', 'list_people', 'list_hot_subjects', 'list_nearby_subjects', 'search'] as const) {
            expect(meta[tool].inputSchema!.parse({ ...base, tier: 'all' })).toMatchObject({ tier: 'all' });
            expect(() => meta[tool].inputSchema!.parse({ ...base, tier: 'youth' })).toThrow();
        }
        await handlers.list_meetings({ cityId: 'athens', page: 1, pageSize: 10, tier: 'all' } as never, ctxFor(USER));
        expect(data.mcpListMeetings).toHaveBeenCalledWith('athens', expect.objectContaining({ tier: 'all' }), USER);
        await handlers.list_people({ cityId: 'athens', activeOnly: true, tier: 'secondary' } as never, ctxFor(USER));
        expect(data.mcpListPeople).toHaveBeenCalledWith('athens', true, 'secondary');
        await handlers.list_people({ cityId: 'athens', activeOnly: false } as never, ctxFor(USER));
        expect(data.mcpListPeople).toHaveBeenLastCalledWith('athens', false, undefined);
        await handlers.search({ query: 'πάρκα', page: 1, pageSize: 10, tier: 'secondary' } as never, ctxFor(USER));
        expect(data.mcpSearch).toHaveBeenCalledWith(expect.objectContaining({ tier: 'secondary' }), USER);
        await handlers.list_hot_subjects({ daysBack: 7, limit: 10, tier: 'all' } as never, ctxFor(USER));
        expect(data.mcpListHotSubjects).toHaveBeenCalledWith(expect.objectContaining({ tier: 'all' }));
        await handlers.list_nearby_subjects({ lat: 38, lng: 23.7, radiusMeters: 1000, limit: 10, tier: 'all' } as never, ctxFor(USER));
        expect(data.mcpListNearbySubjects).toHaveBeenCalledWith(expect.objectContaining({ tier: 'all' }));
    });

    it('rejects a body type outside the schema enum', () => {
        const schema = advertised(USER).meta.list_meetings.inputSchema!;
        expect(() => schema.parse({ cityId: 'athens', administrativeBodyTypes: ['κοινότητα'] }))
            .toThrow();
    });

    it('rejects an empty body filter rather than listing every meeting', () => {
        // The data layer skips a zero-length filter, so `[]` would widen the
        // query to the whole city — the opposite of what passing it means.
        const schema = advertised(USER).meta.list_meetings.inputSchema!;
        expect(() => schema.parse({ cityId: 'athens', administrativeBodyIds: [] })).toThrow();
        expect(() => schema.parse({ cityId: 'athens', administrativeBodyTypes: [] })).toThrow();
    });

    it('forwards both body filters and the caller identity to the data layer', async () => {
        const { handlers } = advertised(USER);
        await handlers.list_meetings(
            {
                cityId: 'athens',
                page: 1,
                pageSize: 10,
                administrativeBodyIds: ['body-1'],
                administrativeBodyTypes: ['community'],
            } as never,
            ctxFor(USER)
        );

        expect(data.mcpListMeetings).toHaveBeenCalledWith(
            'athens',
            expect.objectContaining({
                administrativeBodyIds: ['body-1'],
                administrativeBodyTypes: ['community'],
            }),
            USER
        );
    });

    it('accepts both body filters on search, with the same type list as list_meetings', () => {
        const { meta } = advertised(USER);
        const parsed = meta.search.inputSchema!.parse({
            query: 'πάρκα',
            administrativeBodyIds: ['body-1'],
            administrativeBodyTypes: ['community'],
        });

        expect(parsed).toMatchObject({ administrativeBodyIds: ['body-1'], administrativeBodyTypes: ['community'] });
        expect(() => meta.search.inputSchema!.parse({ administrativeBodyTypes: ['κοινότητα'] })).toThrow();
    });

    it('accepts the kinds of authority on search, and forwards them to the data layer', async () => {
        const { meta, handlers } = advertised(USER);
        const schema = meta.search.inputSchema!;

        expect(schema.parse({ query: 'πάρκα', authorityTypes: ['region'] })).toMatchObject({ authorityTypes: ['region'] });
        expect(() => schema.parse({ authorityTypes: ['περιφέρεια'] })).toThrow();
        expect(() => schema.parse({ authorityTypes: [] })).toThrow();

        await handlers.search({ query: 'πάρκα', page: 1, pageSize: 10, authorityTypes: ['region'] } as never, ctxFor(USER));
        expect(data.mcpSearch).toHaveBeenCalledWith(expect.objectContaining({ authorityTypes: ['region'] }), USER);
    });

    it('accepts the kinds of authority on list_hot_subjects, and forwards them to the data layer', async () => {
        const { meta, handlers } = advertised(USER);
        const schema = meta.list_hot_subjects.inputSchema!;

        expect(schema.parse({ authorityTypes: ['region'] })).toMatchObject({ authorityTypes: ['region'] });
        expect(() => schema.parse({ authorityTypes: ['περιφέρεια'] })).toThrow();
        expect(() => schema.parse({ authorityTypes: [] })).toThrow();

        await handlers.list_hot_subjects({ daysBack: 7, limit: 10, authorityTypes: ['region'] } as never, ctxFor(USER));
        expect(data.mcpListHotSubjects).toHaveBeenCalledWith(expect.objectContaining({ authorityTypes: ['region'] }));
    });

    it('rejects an empty body filter on search rather than searching every body', () => {
        const schema = advertised(USER).meta.search.inputSchema!;
        expect(() => schema.parse({ administrativeBodyIds: [] })).toThrow();
        expect(() => schema.parse({ administrativeBodyTypes: [] })).toThrow();
    });

    it('forwards both body filters of search to the data layer', async () => {
        const { handlers } = advertised(USER);
        await handlers.search(
            {
                query: 'πάρκα',
                page: 1,
                pageSize: 10,
                administrativeBodyIds: ['body-1'],
                administrativeBodyTypes: ['community'],
            } as never,
            ctxFor(USER)
        );

        expect(data.mcpSearch).toHaveBeenCalledWith(
            expect.objectContaining({
                administrativeBodyIds: ['body-1'],
                administrativeBodyTypes: ['community'],
            }),
            USER
        );
    });

    it('passes the caller identity to get_city', async () => {
        // get_city only lists draft-only bodies to a caller who can see
        // drafts, so dropping the identity would silently hide them.
        const { handlers } = advertised(USER);
        await handlers.get_city({ cityId: 'athens' } as never, ctxFor(USER));

        expect(data.mcpGetCity).toHaveBeenCalledWith('athens', USER);
    });
});

describe('creating a highlight and its video in one call', () => {
    // The two-step flow made an agent ask the user to confirm twice for one
    // clip. create_highlight now carries the render options itself, so the
    // second confirmation is only for a re-render — keep the argument reaching
    // the data layer, and keep it optional for a selection saved without video.
    beforeEach(() => jest.clearAllMocks());

    it('defaults the render options when video is passed empty', () => {
        const schema = advertised(USER).meta.create_highlight.inputSchema!;
        expect(schema.parse({
            cityId: 'athens', meetingId: 'm1', name: 'Clip', utteranceIds: ['u1'], video: {},
        })).toMatchObject({
            video: { aspectRatio: 'default', includeCaptions: true, includeSpeakerOverlay: true },
        });
    });

    it('leaves video undefined when it is omitted', () => {
        const schema = advertised(USER).meta.create_highlight.inputSchema!;
        expect(schema.parse({
            cityId: 'athens', meetingId: 'm1', name: 'Clip', utteranceIds: ['u1'],
        })).not.toHaveProperty('video');
    });

    it('rejects an aspect ratio the renderer does not know', () => {
        const schema = advertised(USER).meta.create_highlight.inputSchema!;
        expect(() => schema.parse({
            cityId: 'athens', meetingId: 'm1', name: 'Clip', utteranceIds: ['u1'],
            video: { aspectRatio: 'square' },
        })).toThrow();
    });

    it('forwards the render options to the data layer', async () => {
        const { handlers } = advertised(USER);
        await handlers.create_highlight(
            {
                cityId: 'athens', meetingId: 'm1', name: 'Clip', utteranceIds: ['u1'],
                video: { aspectRatio: 'social-9x16', includeCaptions: false, includeSpeakerOverlay: true },
            } as never,
            ctxFor(USER)
        );

        expect(data.mcpCreateHighlight).toHaveBeenCalledWith(
            USER,
            expect.objectContaining({
                video: { aspectRatio: 'social-9x16', includeCaptions: false, includeSpeakerOverlay: true },
            })
        );
    });
});

describe('paging arguments', () => {
    beforeEach(() => jest.clearAllMocks());

    it('starts every paged tool at page 1', () => {
        const { meta } = advertised(USER);
        expect(meta.list_meetings.inputSchema!.parse({ cityId: 'athens' })).toMatchObject({ page: 1, pageSize: 10 });
        expect(meta.search.inputSchema!.parse({ query: 'πάρκα' })).toMatchObject({ page: 1, pageSize: 10 });
        expect(meta.get_transcript.inputSchema!.parse({ cityId: 'athens', meetingId: 'm1' })).toMatchObject({ page: 1, pageSize: 40 });
    });

    it.each([
        ['search', { query: 'πάρκα' }, 20],
        ['list_meetings', { cityId: 'athens' }, 50],
        ['get_transcript', { cityId: 'athens', meetingId: 'm1' }, 100],
    ])('caps the page size of %s, and refuses a page size of 0 or a page that is not whole', (tool, args, max) => {
        const schema = advertised(USER).meta[tool].inputSchema!;
        expect(schema.parse({ ...args, pageSize: max })).toMatchObject({ pageSize: max });
        expect(() => schema.parse({ ...args, pageSize: max + 1 })).toThrow();
        expect(() => schema.parse({ ...args, pageSize: 0 })).toThrow();
        expect(() => schema.parse({ ...args, page: 1.5 })).toThrow();
    });

    it('forwards the page and the page size of get_transcript to the data layer', async () => {
        const { handlers } = advertised(USER);
        await handlers.get_transcript(
            { cityId: 'athens', meetingId: 'm1', page: 3, pageSize: 7, includeUtteranceIds: false } as never,
            ctxFor(USER)
        );

        expect(data.mcpGetTranscript).toHaveBeenCalledWith(
            'athens', 'm1', expect.objectContaining({ page: 3, pageSize: 7 }), USER
        );
    });

    it('forwards the word filter of get_transcript, and refuses a one-letter word', async () => {
        const { meta, handlers } = advertised(USER);
        const schema = meta.get_transcript.inputSchema!;
        expect(schema.parse({ cityId: 'athens', meetingId: 'm1', query: ' Λιμενικό ' })).toMatchObject({ query: 'Λιμενικό' });
        expect(() => schema.parse({ cityId: 'athens', meetingId: 'm1', query: 'α' })).toThrow();

        await handlers.get_transcript(
            { cityId: 'athens', meetingId: 'm1', page: 1, pageSize: 40, includeUtteranceIds: false, query: 'Λιμενικό' } as never,
            ctxFor(USER)
        );
        expect(data.mcpGetTranscript).toHaveBeenCalledWith(
            'athens', 'm1', expect.objectContaining({ query: 'Λιμενικό' }), USER
        );
    });
});
