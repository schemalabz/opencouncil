/** @jest-environment node */

// The data functions run only inside tool callbacks, and tools/list never
// calls one. A blanket stub keeps Prisma, Elasticsearch and next-intl out.
jest.mock('@/lib/mcp/data', () =>
    new Proxy({ __esModule: true } as Record<string, unknown>, {
        get: (target, prop: string) => (target[prop] ??= jest.fn()),
    })
);
jest.mock('@/lib/mcp/adminData', () =>
    new Proxy({ __esModule: true } as Record<string, unknown>, {
        get: (target, prop: string) => (target[prop] ??= jest.fn()),
    })
);
// auth.ts reaches Prisma, and through it env.mjs, which jest does not transform.
jest.mock('@/lib/db/prisma', () => ({ __esModule: true, default: {} }));

import { Realm } from '@prisma/client';
import { McpServer } from '@modelcontextprotocol/server';
import { registerOpenCouncilServer } from '@/lib/mcp/server';
import { mcpRealmStore, requestContext } from '@/lib/mcp/realm-context';
import type { McpIdentity } from '@/lib/mcp/auth';
import type { McpAdminAccess } from '@/lib/mcp/adminAccess';
import { connectInMemory, type ListedTool } from './inMemoryClient';
import { actorWith, bodyGrant, cityGrant, realmGrant, superadmin } from '@/lib/auth/__tests__/fixtures';

/**
 * tools/list as a client sees it, through the SDK, for every kind of caller
 * that the route tells apart. The SDK converts each input and output schema to
 * JSON Schema while it answers. One schema that has no JSON Schema form (a
 * z.date(), a transform output, a bigint) fails the whole list with -32603,
 * so every connector of that caller loses every tool. The other MCP tests
 * either record the registrations or list a part of the tools, and cannot
 * see this.
 */

const PUBLIC_TOOLS = [
    'search', 'fetch', 'list_cities', 'get_city', 'list_meetings', 'get_meeting', 'get_subject',
    'get_subject_transcript', 'list_hot_subjects', 'list_nearby_subjects', 'list_people', 'get_person',
    'get_party', 'get_transcript',
];
const HIGHLIGHT_TOOLS = ['create_highlight', 'generate_highlight_video', 'list_highlights', 'set_highlight_showcase', 'get_highlight'];
const MEETING_ADMIN_TOOLS = ['create_meeting', 'update_meeting', 'create_upload_url', 'complete_upload', 'list_transcript_edits', 'revert_transcript_edit', 'inspect_media', 'start_task'];
// The city tools: the admin of a realm onboards cities, as a superadmin does.
const REALM_ADMIN_TOOLS = ['list_realms', 'create_topics', 'create_city', 'populate_city', 'update_city'];
// The tools that came after the roles stay with the superadmin: bodies, decisions, contracts.
const SUPERADMIN_TOOLS = ['create_administrative_body', 'update_administrative_body', 'get_meeting_decisions', 'get_decision_reading', 'rederive_meeting', 'reset_decision_reading', 'link_decision', 'unlink_decision', 'dismiss_candidate', 'list_contracts', 'get_contract_usage', 'list_offers', 'create_offer', 'update_offer'];

const USER: McpIdentity = { userId: 'u1' };

const CALLERS: { caller: string; identity: McpIdentity; adminAccess: McpAdminAccess | null; tools: string[] }[] = [
    { caller: 'an anonymous caller', identity: null, adminAccess: null, tools: PUBLIC_TOOLS },
    { caller: 'a signed-in user', identity: USER, adminAccess: null, tools: [...PUBLIC_TOOLS, ...HIGHLIGHT_TOOLS] },
    {
        caller: 'a city administrator',
        identity: USER,
        adminAccess: actorWith([cityGrant('athens')]),
        tools: [...PUBLIC_TOOLS, ...HIGHLIGHT_TOOLS, ...MEETING_ADMIN_TOOLS],
    },
    {
        caller: 'a body administrator',
        identity: USER,
        adminAccess: actorWith([bodyGrant('athens-council', 'athens')]),
        tools: [...PUBLIC_TOOLS, ...HIGHLIGHT_TOOLS, ...MEETING_ADMIN_TOOLS],
    },
    {
        caller: 'a realm administrator',
        identity: USER,
        adminAccess: actorWith([realmGrant(Realm.poland)]),
        tools: [...PUBLIC_TOOLS, ...HIGHLIGHT_TOOLS, ...MEETING_ADMIN_TOOLS, ...REALM_ADMIN_TOOLS],
    },
    {
        caller: 'a superadmin',
        identity: USER,
        adminAccess: superadmin(),
        tools: [...PUBLIC_TOOLS, ...HIGHLIGHT_TOOLS, ...MEETING_ADMIN_TOOLS, ...REALM_ADMIN_TOOLS, ...SUPERADMIN_TOOLS],
    },
];

/** The server that the route builds for this caller: registration reads the request context. */
function serverFor(identity: McpIdentity, adminAccess: McpAdminAccess | null) {
    const server = new McpServer({ name: 'opencouncil', version: '1.0.0' });
    mcpRealmStore.run(
        requestContext(Realm.greece, 'opencouncil.gr', identity, { adminAccess }),
        () => registerOpenCouncilServer(server),
    );
    return server;
}

describe.each(CALLERS)('tools/list for $caller', ({ identity, adminAccess, tools }) => {
    let mcp: Awaited<ReturnType<typeof connectInMemory>>;
    beforeEach(async () => {
        mcp = await connectInMemory(serverFor(identity, adminAccess));
    });
    afterEach(() => mcp.close());

    it('lists every tool of the caller, with an object schema for each input and output', async () => {
        const response = await mcp.request('tools/list', {});
        expect(response.error).toBeUndefined();

        const listed = response.result?.tools as ListedTool[];
        expect(listed.map(tool => tool.name).sort()).toEqual([...tools].sort());
        expect(listed.filter(tool => tool.inputSchema.type !== 'object').map(tool => tool.name)).toEqual([]);
        expect(listed.filter(tool => tool.outputSchema !== undefined && tool.outputSchema.type !== 'object').map(tool => tool.name)).toEqual([]);
    });
});

// Production sends its emails, so it has no mailbox to read (#1222).
describe('the mailbox tools in tools/list', () => {
    const MAILBOX_TOOLS = ['get_held_email', 'list_held_emails'];
    afterEach(() => { delete process.env.DEPLOYMENT_ENV; });

    it.each([
        ['a superadmin on staging', 'staging', superadmin(), MAILBOX_TOOLS],
        ['a superadmin on a preview', 'preview', superadmin(), MAILBOX_TOOLS],
        ['a superadmin on production', 'production', superadmin(), []],
        ['a realm administrator on staging', 'staging', actorWith([realmGrant(Realm.greece)]), []],
        ['a city administrator on staging', 'staging', actorWith([cityGrant('athens')]), []],
    ])('%s', async (_caller, deployment, adminAccess, expected) => {
        process.env.DEPLOYMENT_ENV = deployment;
        const mcp = await connectInMemory(serverFor(USER, adminAccess));
        const held = (await mcp.listTools()).filter(tool => /held_email/.test(tool.name));
        await mcp.close();
        expect(held.map(tool => tool.name).sort()).toEqual(expected);
        // An agent reads the mailbox; only a person sends a test from it
        expect(held.every(tool => (tool as ListedTool & { annotations?: Record<string, boolean> }).annotations?.readOnlyHint)).toBe(true);
    });
});

// update_administrative_body replaces the Diavgeia unit list and clears the
// channel or the hall. A client that asks before a destructive tool must ask.
describe('update_administrative_body in tools/list', () => {
    let mcp: Awaited<ReturnType<typeof connectInMemory>>;
    beforeEach(async () => {
        mcp = await connectInMemory(serverFor(USER, superadmin()));
    });
    afterEach(() => mcp.close());

    it('is marked destructive, and tells the assistant that a new tier keeps the notification setting', async () => {
        const tool = (await mcp.listTools()).find(listed => listed.name === 'update_administrative_body') as
            ListedTool & { annotations?: Record<string, boolean>; description?: string };
        expect(tool.annotations).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
        expect(tool.description).toMatch(/new tier keeps the stored notificationBehavior/);
    });
});

// get_transcript took segmentsPerPage before it took pageSize. A schema that
// strips unknown keys would answer an old client with the default page size.
describe('get_transcript with the old segmentsPerPage argument', () => {
    let mcp: Awaited<ReturnType<typeof connectInMemory>>;
    beforeEach(async () => {
        mcp = await connectInMemory(serverFor(null, null));
    });
    afterEach(() => mcp.close());

    it('rejects the call', async () => {
        const result = await mcp.call('get_transcript', { cityId: 'athens', meetingId: 'm1', segmentsPerPage: 100 });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain('segmentsPerPage');
    });
});
