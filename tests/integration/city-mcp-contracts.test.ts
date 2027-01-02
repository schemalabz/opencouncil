/** @jest-environment node */
// Next's request cache lifecycle is absent in Jest. Database effects and
// normalized reads stay real; handler tests separately verify invalidation.
jest.mock('@/lib/cache/afterResponse', () => ({ revalidateAfterResponse: jest.fn() }));
import prisma from '@/lib/db/prisma';
import { applyCityUpdateDirect, getCityBoundarySummary } from '@/lib/db/citiesAdmin';
import { mcpGetCity } from '@/lib/mcp/data';
import { mcpUpdateCity } from '@/lib/mcp/adminData';
import { cityProfileSchema, updateCityResultSchema } from '@/lib/mcp/citySchemas';
import { parseBoundaryInput } from '@/lib/utils/geojson';
import { Realm } from '@prisma/client';
import { mcpRealmStore, requestContext } from '@/lib/mcp/realm-context';
import { resolveAdminAccess } from '@/lib/mcp/adminAccess';
import { citySettingsSelect } from '@/lib/db/types/city';
import { superadmin } from '@/lib/auth/__tests__/fixtures';
import { resetDatabase } from '../helpers/test-db';
import { createAdministrativeBody, createCity, createGrant, createMeeting, createUser } from '../helpers/factories';

const polygon: GeoJSON.Polygon = { type: 'Polygon', coordinates: [[[23, 38], [24, 38], [24, 39], [23, 38]]] };
const reversed: GeoJSON.Polygon = { type: 'Polygon', coordinates: [[[23, 38], [24, 39], [24, 38], [23, 38]]] };
let identity: { userId: string };
const asRequest = <T>(fn: () => Promise<T>) => mcpRealmStore.run(requestContext(Realm.greece, 'opencouncil.gr', identity, {
    adminAccess: superadmin(identity.userId),
}), fn);
// A read with the access that the route resolves for the caller.
const readCity = async (cityId: string, caller: { userId: string }) => mcpRealmStore.run(
    requestContext(Realm.greece, 'opencouncil.gr', caller, { adminAccess: await resolveAdminAccess(caller) }),
    () => mcpGetCity(cityId, caller),
);
const bodyIds = (bodies: { id: string }[] | undefined) => bodies?.map(body => body.id);

beforeEach(async () => {
    await resetDatabase(prisma);
    identity = { userId: (await createUser('admin@test.example', { isSuperAdmin: true })).id };
    await createCity({ id: 'contract-city', status: 'pending' });
});

it('reads metadata using the same schema returned by updates', async () => {
    const before = await asRequest(() => mcpGetCity('contract-city', identity));
    expect(cityProfileSchema.parse(before)).toMatchObject({ status: 'pending', language: 'el', timezone: 'Europe/Athens', boundary: null });
    const result = updateCityResultSchema.parse(await asRequest(() => mcpUpdateCity(identity, { cityId: 'contract-city', status: 'demo' })));
    expect(result).toMatchObject({ changed: true, changes: { status: { before: 'pending', after: 'demo' } }, city: { status: 'demo' } });
    expect(result.city).toEqual(await asRequest(() => mcpGetCity('contract-city', identity)));
});

it('does not write or report a change for repeated demo publication', async () => {
    await asRequest(() => mcpUpdateCity(identity, { cityId: 'contract-city', status: 'demo' }));
    const before = await prisma.city.findUniqueOrThrow({ where: { id: 'contract-city' } });
    const result = await asRequest(() => mcpUpdateCity(identity, { cityId: 'contract-city', status: 'demo' }));
    expect(result).toMatchObject({ changed: false, changes: {} });
    expect((await prisma.city.findUniqueOrThrow({ where: { id: 'contract-city' } })).updatedAt).toEqual(before.updatedAt);
});

it('compares equivalent outlines in PostGIS, without changing updatedAt on retries', async () => {
    const first = await asRequest(() => mcpUpdateCity(identity, { cityId: 'contract-city', geojson: JSON.stringify(polygon) }));
    expect(first).toMatchObject({ changed: true, changes: { boundary: { before: null, after: { geometryType: 'Polygon', polygonCount: 1 } } } });
    const before = await prisma.city.findUniqueOrThrow({ where: { id: 'contract-city' } });
    const second = await asRequest(() => mcpUpdateCity(identity, { cityId: 'contract-city', geojson: JSON.stringify({ type: 'Feature', properties: {}, geometry: reversed }) }));
    expect(second).toMatchObject({ changed: false, changes: {}, city: { status: 'pending', boundary: { geometryType: 'Polygon', polygonCount: 1 } } });
    expect((await prisma.city.findUniqueOrThrow({ where: { id: 'contract-city' } })).updatedAt).toEqual(before.updatedAt);
    expect(await getCityBoundarySummary('contract-city')).toEqual({ geometryType: 'Polygon', polygonCount: 1 });
});

it('reports a boundary replacement even when the summaries have the same polygon count', async () => {
    await applyCityUpdateDirect('contract-city', { geometry: polygon });
    const replacement: GeoJSON.Polygon = { type: 'Polygon', coordinates: [[[20, 38], [21, 38], [21, 39], [20, 38]]] };
    const changed = await applyCityUpdateDirect('contract-city', { geometry: replacement });
    expect(changed.changed).toBe(true);
    expect(changed.before.boundary).toEqual(changed.after.boundary);
});

it('reports every polygon in the stored multipolygon without returning coordinates', async () => {
    const geometry: GeoJSON.MultiPolygon = { type: 'MultiPolygon', coordinates: [polygon.coordinates, [[[25, 38], [26, 38], [26, 39], [25, 38]]]] };
    const result = await asRequest(() => mcpUpdateCity(identity, { cityId: 'contract-city', geojson: JSON.stringify(geometry) }));
    expect(result.city.boundary).toEqual({ geometryType: 'MultiPolygon', polygonCount: 2 });
    expect(result.changes.boundary?.after).toEqual(result.city.boundary);
    expect(cityProfileSchema.parse(result.city)).toEqual(result.city);
});

it('serializes concurrent attempts so only one reports a new publication', async () => {
    const outcomes = await Promise.all([applyCityUpdateDirect('contract-city', { status: 'demo' }), applyCityUpdateDirect('contract-city', { status: 'demo' })]);
    expect(outcomes.map(outcome => outcome.changed).sort()).toEqual([false, true]);
});

it('serializes concurrent equivalent boundaries', async () => {
    const outcomes = await Promise.all([applyCityUpdateDirect('contract-city', { geometry: polygon }), applyCityUpdateDirect('contract-city', { geometry: reversed })]);
    expect(outcomes.map(outcome => outcome.changed).sort()).toEqual([false, true]);
});

it('preserves supported cities and reports missing cities', async () => {
    await prisma.city.update({ where: { id: 'contract-city' }, data: { status: 'supported' } });
    await expect(asRequest(() => mcpUpdateCity(identity, { cityId: 'contract-city', status: 'demo' }))).rejects.toThrow('Only a pending or demo city');
    expect((await prisma.city.findUniqueOrThrow({ where: { id: 'contract-city' } })).status).toBe('supported');
    await expect(applyCityUpdateDirect('missing', { status: 'demo' })).rejects.toThrow('City not found');
});

it('normalizes an open ring before comparison and refuses invalid input without saving it', async () => {
    const parsed = parseBoundaryInput(JSON.stringify({ ...polygon, coordinates: [polygon.coordinates[0].slice(0, -1)] }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error('fixture must normalize');
    await applyCityUpdateDirect('contract-city', { geometry: parsed.geometry });
    expect((await applyCityUpdateDirect('contract-city', { geometry: polygon })).changed).toBe(false);
    await expect(asRequest(() => mcpUpdateCity(identity, { cityId: 'contract-city', geojson: '{' }))).rejects.toThrow('Invalid boundary GeoJSON');
    expect(await getCityBoundarySummary('contract-city')).toEqual({ geometryType: 'Polygon', polygonCount: 1 });
});

it('saves settings with a boundary, reports each change, and writes nothing on a retry', async () => {
    const edit = { cityId: 'contract-city', geojson: JSON.stringify(polygon), name_en: 'Contract City', diavgeiaUid: '6314', supportsNotifications: true };
    const first = updateCityResultSchema.parse(await asRequest(() => mcpUpdateCity(identity, edit)));
    expect(first.changes).toMatchObject({
        boundary: { before: null },
        diavgeiaUid: { before: null, after: '6314' },
        supportsNotifications: { before: false, after: true },
    });
    expect(first.city).toMatchObject({ status: 'pending', name_en: 'Contract City', admin: { settings: { diavgeiaUid: '6314', supportsNotifications: true } } });
    const before = await prisma.city.findUniqueOrThrow({ where: { id: 'contract-city' } });
    const retry = await asRequest(() => mcpUpdateCity(identity, edit));
    expect(retry).toMatchObject({ changed: false, changes: {} });
    expect((await prisma.city.findUniqueOrThrow({ where: { id: 'contract-city' } })).updatedAt).toEqual(before.updatedAt);
    const cleared = await asRequest(() => mcpUpdateCity(identity, { cityId: 'contract-city', diavgeiaUid: null }));
    expect(cleared.changes).toEqual({ diavgeiaUid: { before: '6314', after: null } });
});

it('saves every setting that update_city takes', async () => {
    await createCity({ id: 'contract-region', authorityType: 'region' });
    const settings = {
        name: 'Πόλη', name_en: 'Contract Town', name_municipality: 'Δήμος Πόλης', name_municipality_en: 'Municipality of Contract Town',
        timezone: 'Europe/Paris', supportsNotifications: true, consultationsEnabled: true, highlightCreationPermission: 'EVERYONE', diavgeiaUid: '6314',
        regionId: 'contract-region',
    } as const;
    const result = updateCityResultSchema.parse(await asRequest(() => mcpUpdateCity(identity, { cityId: 'contract-city', ...settings })));
    expect(Object.keys(result.changes).sort()).toEqual(Object.keys(settings).sort());
    expect(result.city.admin?.settings).toEqual(settings);
    expect(await prisma.city.findUniqueOrThrow({ where: { id: 'contract-city' }, select: citySettingsSelect })).toEqual(settings);
});

it('links a municipality to its region, clears the link, and refuses a target that is not a region (#994)', async () => {
    await createCity({ id: 'contract-region', authorityType: 'region' });
    await createCity({ id: 'contract-neighbour' });
    await createCity({ id: 'contract-abroad', authorityType: 'region', realm: 'cyprus' });
    const update = (cityId: string, regionId: string | null) => asRequest(() => mcpUpdateCity(identity, { cityId, regionId }));

    expect((await update('contract-city', 'contract-region')).changes).toEqual({ regionId: { before: null, after: 'contract-region' } });
    expect((await update('contract-city', 'contract-region')).changed).toBe(false);

    await expect(update('contract-city', 'contract-neighbour')).rejects.toThrow('"contract-neighbour" is a municipality');
    await expect(update('contract-city', 'no-such-city')).rejects.toThrow('No city has the id "no-such-city"');
    await expect(update('contract-city', 'contract-abroad')).rejects.toThrow('is in the realm cyprus');
    await expect(update('contract-region', 'contract-region')).rejects.toThrow('A region cannot be part of a region');
    expect((await prisma.city.findUniqueOrThrow({ where: { id: 'contract-city' } })).regionId).toBe('contract-region');

    expect((await update('contract-city', null)).changes).toEqual({ regionId: { before: 'contract-region', after: null } });
});

it('shows the admin block to an editor of the city only', async () => {
    await prisma.administrativeBody.create({ data: { id: 'contract-council', cityId: 'contract-city', name: 'Δημοτικό Συμβούλιο', name_en: 'Council', type: 'council', tier: 'primary', diavgeiaUnitIds: ['12345'] } });
    const editor = await asRequest(() => mcpGetCity('contract-city', identity));
    expect(cityProfileSchema.parse(editor).admin).toMatchObject({
        settings: { diavgeiaUid: null, timezone: 'Europe/Athens' },
        administrativeBodies: [{ id: 'contract-council', diavgeiaUnitIds: ['12345'] }],
    });
    const reader = { userId: (await createUser('reader@test.example')).id };
    expect(await asRequest(() => mcpGetCity('contract-city', reader))).not.toHaveProperty('admin');
    expect(await asRequest(() => mcpGetCity('contract-city', null))).not.toHaveProperty('admin');
});

it('gives the admin block to the editors of the city, with the bodies of that city only', async () => {
    await createCity({ id: 'other-city', status: 'pending' });
    await createAdministrativeBody('contract-city', { id: 'contract-council', type: 'council' });
    await createAdministrativeBody('contract-city', { id: 'contract-committee', type: 'committee' });
    await createAdministrativeBody('other-city', { id: 'other-council', type: 'council' });
    await createMeeting('contract-city', { id: 'contract-meeting', administrativeBodyId: 'contract-council', released: true });
    await createMeeting('other-city', { id: 'other-meeting', administrativeBodyId: 'other-council', released: true });
    const cityAdmin = { userId: (await createUser('city-admin@test.example')).id };
    await createGrant(cityAdmin.userId, { cityId: 'contract-city' });
    const bodyAdmin = { userId: (await createUser('body-admin@test.example')).id };
    await createGrant(bodyAdmin.userId, { administrativeBodyId: 'contract-council' });
    // A viewer sees the drafts of the city, and none of its settings.
    const viewer = { userId: (await createUser('viewer@test.example')).id };
    await createGrant(viewer.userId, { cityId: 'contract-city' }, { role: 'viewer' });

    for (const editor of [identity, cityAdmin]) {
        const profile = cityProfileSchema.parse(await readCity('contract-city', editor));
        expect(bodyIds(profile.admin?.administrativeBodies)).toEqual(['contract-council', 'contract-committee']);
        expect(bodyIds(profile.administrativeBodies)).toEqual(['contract-council', 'contract-committee']);
    }

    // The admin of one body edits that body, not the city. Without the block,
    // the bodies are the ones with a released meeting.
    const ofBodyAdmin = await readCity('contract-city', bodyAdmin);
    expect(ofBodyAdmin).not.toHaveProperty('admin');
    expect(bodyIds(ofBodyAdmin.administrativeBodies)).toEqual(['contract-council']);

    const ofViewer = await readCity('contract-city', viewer);
    expect(ofViewer).not.toHaveProperty('admin');
    expect(bodyIds(ofViewer.administrativeBodies)).toEqual(['contract-council', 'contract-committee']);

    const ofOtherCity = await readCity('other-city', cityAdmin);
    expect(ofOtherCity).not.toHaveProperty('admin');
    expect(bodyIds(ofOtherCity.administrativeBodies)).toEqual(['other-council']);
});
