/** @jest-environment node */
jest.mock('../data', () => new Proxy({ __esModule: true } as Record<string, unknown>, {
    get: (target, prop: string) => (target[prop] ??= jest.fn()),
}));
jest.mock('../adminData', () => new Proxy({ __esModule: true } as Record<string, unknown>, {
    get: (target, prop: string) => (target[prop] ??= jest.fn()),
}));
jest.mock('../../db/prisma', () => ({ __esModule: true, default: {} }));

import { McpServer } from '@modelcontextprotocol/server';
import { registerOpenCouncilServer } from '../server';
import { mcpGetCity } from '../data';
import { mcpUpdateCity } from '../adminData';
import { connectInMemory } from './inMemoryClient';
import { superadmin } from '@/lib/auth/__tests__/fixtures';
import { mcpRealmStore, requestContext } from '../realm-context';
import { Realm } from '@prisma/client';
import { BadRequestError } from '@/lib/api/errors';
import { McpClient } from '../../../../services/notis/src/lib/mcp-client';

import { cityProfile } from './cityProfileFixture';
import { cityProfileSchema } from '../citySchemas';
import { updateAdministrativeBodyToolInput, updateCityToolInput } from '../adminToolSchemas';

const adminBlock = {
    settings: {
        name: 'Laholm', name_en: 'Laholm', name_municipality: 'Laholms kommun', name_municipality_en: 'Laholm Municipality',
        timezone: 'Europe/Stockholm', supportsNotifications: false, consultationsEnabled: false,
        highlightCreationPermission: 'ADMINS_ONLY', diavgeiaUid: null, regionId: null,
    },
    administrativeBodies: [{
        id: 'council', name: 'Kommunfullmäktige', name_en: 'Municipal Council', type: 'council', tier: 'primary',
        notificationBehavior: 'NOTIFICATIONS_DISABLED', showUnreviewedTranscript: false, youtubeChannelUrl: null,
        diavgeiaUnitIds: [], place: null,
        decisionConventions: {
            version: 1, rollCallLayout: 'present_only', presentListMeaning: 'unknown', attendanceChangeAnchors: [],
            statesPerDecisionAttendance: false, statesPerVoteAbsence: false, usesSubstitutes: false, namedVoters: 'none',
            mayorStatedSeparately: false, provenance: { source: 'manual', confirmedBy: 'u1', confirmedAt: '2026-11-25T10:00:00.000Z' },
        },
    }],
} as const;

async function connect() {
    const server = new McpServer({ name: 'test', version: '1' });
    mcpRealmStore.run(requestContext(Realm.sweden, null, { userId: 'bot' }, {
        adminAccess: superadmin('bot'),
    }), () => registerOpenCouncilServer(server));
    return connectInMemory(server);
}

beforeEach(() => jest.clearAllMocks());

it('advertises the same city profile in read and update output contracts', async () => {
    const mcp = await connect();
    try {
        const tools = await mcp.listTools();
        const read = tools.find(tool => tool.name === 'get_city')!;
        const update = tools.find(tool => tool.name === 'update_city')!;
        expect(JSON.stringify(read.outputSchema)).toContain('timezone');
        expect(JSON.stringify(update.outputSchema)).toContain('timezone');
        expect(JSON.stringify(update.outputSchema)).toContain('changes');
    } finally { await mcp.close(); }
});

it.each(['get_city', 'update_city'])('returns structured data and identical legacy JSON for %s', async name => {
    const payload = name === 'get_city' ? cityProfile : { city: cityProfile, changed: false, changes: {} };
    (mcpGetCity as jest.Mock).mockResolvedValue(cityProfile);
    (mcpUpdateCity as jest.Mock).mockResolvedValue(payload);
    const mcp = await connect();
    try {
        const response = await mcp.request('tools/call', { name, arguments: { cityId: 'laholm', ...(name === 'update_city' ? { status: 'demo' } : {}) } });
        expect(response.error).toBeUndefined();
        expect(response.result?.structuredContent).toEqual(payload);
        expect(JSON.parse((response.result?.content as { text: string }[])[0].text)).toEqual(payload);
    } finally { await mcp.close(); }
});

it('rejects malformed successful output through the SDK', async () => {
    (mcpGetCity as jest.Mock).mockResolvedValue({ ...cityProfile, status: 'invented' });
    const mcp = await connect();
    try {
        const response = await mcp.request('tools/call', { name: 'get_city', arguments: { cityId: 'laholm' } });
        expect(JSON.stringify(response)).toContain('Output validation error');
    } finally { await mcp.close(); }
});

it('keeps actionable tool errors outside the successful output contract', async () => {
    (mcpUpdateCity as jest.Mock).mockRejectedValue(new BadRequestError('Invalid boundary GeoJSON'));
    const mcp = await connect();
    try {
        const result = await mcp.call('update_city', { cityId: 'laholm', geojson: '{' });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toBe('Invalid boundary GeoJSON');
    } finally { await mcp.close(); }
});

it('feeds a validated city result through the actual Notis HTTP consumer', async () => {
    (mcpGetCity as jest.Mock).mockResolvedValue(cityProfile);
    const mcp = await connect();
    const originalFetch = global.fetch;
    global.fetch = jest.fn(async (_input, init) => {
        const request = JSON.parse(init!.body as string);
        if (request.method === 'notifications/initialized') return new Response(null, { status: 202 });
        const response = request.method === 'tools/call'
            ? await mcp.request('tools/call', request.params)
            : { jsonrpc: '2.0', id: request.id, result: { capabilities: {} } };
        return new Response(JSON.stringify(response), { headers: { 'content-type': 'application/json' } });
    });
    try {
        expect(await new McpClient('http://mcp.test').call('get_city', { cityId: 'laholm' })).toEqual(cityProfile);
    } finally {
        global.fetch = originalFetch;
        await mcp.close();
    }
});

it('returns the admin block of an editor through the SDK output contract', async () => {
    const profile = { ...cityProfile, admin: adminBlock };
    (mcpGetCity as jest.Mock).mockResolvedValue(profile);
    const mcp = await connect();
    try {
        const response = await mcp.request('tools/call', { name: 'get_city', arguments: { cityId: 'laholm' } });
        expect(response.error).toBeUndefined();
        expect(response.result?.isError).not.toBe(true);
        expect(response.result?.structuredContent).toEqual(profile);
    } finally { await mcp.close(); }
});

// A caller who may change a field can read it: each field of a write tool is in the admin block of get_city.
it('reads in the admin block every field that update_city and update_administrative_body write', () => {
    const admin = cityProfileSchema.shape.admin.unwrap().shape;
    const written = (shape: object, ids: string[]) => Object.keys(shape).filter(key => !ids.includes(key));
    expect(Object.keys(admin.settings.shape)).toEqual(expect.arrayContaining(written(updateCityToolInput.shape, ['cityId', 'status', 'geojson'])));
    expect(Object.keys(admin.administrativeBodies.element.shape))
        .toEqual(expect.arrayContaining(written(updateAdministrativeBodyToolInput.shape, ['cityId', 'bodyId'])));
});
