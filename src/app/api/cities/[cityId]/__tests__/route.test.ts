/** @jest-environment node */

jest.mock('next/cache', () => ({ revalidatePath: jest.fn(), revalidateTag: jest.fn() }));
jest.mock('@/lib/auth', () => ({
    isUserAuthorizedToEdit: jest.fn().mockResolvedValue(true),
    getCurrentUser: jest.fn().mockResolvedValue({ isSuperAdmin: true }),
}));
jest.mock('@/lib/db/cities', () => ({
    deleteCity: jest.fn(),
    getCity: jest.fn(),
    updateCityGeometry: jest.fn(),
}));
jest.mock('@/lib/db/cityMessages', () => ({
    upsertCityMessage: jest.fn(),
    deleteCityMessage: jest.fn(),
}));
jest.mock('@/lib/db/citiesAdmin', () => ({
    assertDemoChangeAllowed: jest.fn(),
    editCityDirect: jest.fn(),
}));
jest.mock('@/lib/cityWrites', () => ({ revalidateAfterCityWrite: jest.fn() }));
jest.mock('@/lib/s3', () => ({ uploadFile: jest.fn().mockResolvedValue({ url: 'https://cdn.example.com/logo.png' }) }));
const order: string[] = [];
jest.mock('@/lib/db/voiceprintsDelete', () => ({
    deleteVoiceDataWithoutConsent: jest.fn(async () => { order.push('voice data'); return []; }),
}));

import { DELETE, PUT } from '@/app/api/cities/[cityId]/route';
import { getCurrentUser, isUserAuthorizedToEdit } from '@/lib/auth';
import { deleteCity } from '@/lib/db/cities';
import { assertDemoChangeAllowed, editCityDirect } from '@/lib/db/citiesAdmin';
import { ConflictError } from '@/lib/api/errors';
import { deleteVoiceDataWithoutConsent } from '@/lib/db/voiceprintsDelete';
import { deleteCityMessage, upsertCityMessage } from '@/lib/db/cityMessages';
import { uploadFile } from '@/lib/s3';
import { revalidatePath, revalidateTag } from 'next/cache';
import { revalidateAfterCityWrite } from '@/lib/cityWrites';
import type { City } from '@prisma/client';

const STORED = { status: 'pending', realm: 'greece' } as const;
// What editCityDirect returns: the row after the write, and its status and realm before it.
function written(after: Partial<City> = {}) {
    jest.mocked(editCityDirect).mockResolvedValue({ city: { id: 'athens', ...STORED, ...after } as City, before: STORED });
}

function put(fields: Record<string, string | File>) {
    const formData = new FormData();
    for (const [key, value] of Object.entries(fields)) formData.append(key, value);
    return PUT(
        new Request('http://localhost/api/cities/athens', { method: 'PUT', body: formData }),
        { params: Promise.resolve({ cityId: 'athens' }) },
    );
}

// What CityForm sends for a superadmin with a message (CityForm.tsx).
const MESSAGE = {
    hasMessage: 'true',
    messageEmoji: '📢',
    messageTitle: 'Title',
    messageDescription: 'Description',
    messageCallToActionText: '',
    messageCallToActionUrl: '',
    messageCallToActionExternal: 'false',
    messageIsActive: 'true',
};

describe('PUT /api/cities/[cityId]', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        written();
    });

    it('answers 401 without a session and 403 to a signed-in user without the right', async () => {
        jest.mocked(isUserAuthorizedToEdit).mockResolvedValueOnce(false);
        jest.mocked(getCurrentUser).mockResolvedValueOnce(null);
        expect((await put({ name: 'x' })).status).toBe(401);

        jest.mocked(isUserAuthorizedToEdit).mockResolvedValueOnce(false);
        jest.mocked(getCurrentUser).mockResolvedValueOnce({ isSuperAdmin: false } as Awaited<ReturnType<typeof getCurrentUser>>);
        const refused = await put({ name: 'x' });
        expect(refused.status).toBe(403);
        expect(await refused.json()).toEqual({ error: 'Not authorized' });
        expect(editCityDirect).not.toHaveBeenCalled();
    });

    it('reads the message flags that CityForm sends', async () => {
        const response = await put({ name: 'Αθήνα', ...MESSAGE });
        expect(response.status).toBe(200);
        expect(upsertCityMessage).toHaveBeenCalledWith('athens', {
            emoji: '📢', title: 'Title', description: 'Description',
            callToActionText: null, callToActionUrl: null, callToActionExternal: false, isActive: true,
        });
    });

    it('deletes the message when hasMessage is false, and leaves it when hasMessage is absent', async () => {
        await put({ name: 'Αθήνα', hasMessage: 'false' });
        await put({ name: 'Αθήνα' });
        expect(deleteCityMessage).toHaveBeenCalledTimes(1);
        expect(upsertCityMessage).not.toHaveBeenCalled();
    });

    it('leaves the message as it is when the editor is not a superadmin', async () => {
        jest.mocked(getCurrentUser).mockResolvedValueOnce({ isSuperAdmin: false } as Awaited<ReturnType<typeof getCurrentUser>>);
        jest.mocked(getCurrentUser).mockResolvedValueOnce({ isSuperAdmin: false } as Awaited<ReturnType<typeof getCurrentUser>>);
        const saved = await put({ name: 'Αθήνα' });
        const sent = await put({ name: 'Αθήνα', ...MESSAGE });
        expect(saved.status).toBe(200);
        expect(sent.status).toBe(200);
        expect(editCityDirect).toHaveBeenCalledTimes(2);
        expect(deleteCityMessage).not.toHaveBeenCalled();
        expect(upsertCityMessage).not.toHaveBeenCalled();
    });

    // The kind is set when the city is created (#993): no editor changes it.
    it.each([true, false])('writes no kind of the authority on an update (superadmin: %s)', async (isSuperAdmin) => {
        jest.mocked(getCurrentUser).mockResolvedValueOnce({ isSuperAdmin } as Awaited<ReturnType<typeof getCurrentUser>>);
        const response = await put({ name: 'Θεσσαλία', authorityType: 'region' });
        expect(response.status).toBe(200);
        expect(editCityDirect).toHaveBeenLastCalledWith('athens', { name: 'Θεσσαλία' });
    });

    it.each(['https://example.org/a', 'http://δήμος.ελ/x', '/athens/meetings'])('stores the call-to-action link %s', async (link) => {
        const response = await put({ ...MESSAGE, messageCallToActionUrl: link });
        expect(response.status).toBe(200);
        expect(upsertCityMessage).toHaveBeenCalledWith('athens', expect.objectContaining({ callToActionUrl: link }));
    });

    it.each(['javascript:alert(1)', '//example.org/a', '/\\example.org', 'www.example.org', 'mailto:a@example.org'])('refuses the call-to-action link %s with 400', async (link) => {
        const response = await put({ ...MESSAGE, messageCallToActionUrl: link });
        expect(response.status).toBe(400);
        const body = await response.json();
        expect(body.error).toEqual([expect.objectContaining({
            path: ['messageCallToActionUrl'],
            message: 'Must be an http(s) URL or a path that starts with a single /',
        })]);
        expect(editCityDirect).not.toHaveBeenCalled();
        expect(upsertCityMessage).not.toHaveBeenCalled();
    });

    // What CityForm sends on an edit: every setting, the superadmin fields,
    // the kind and the id, and an empty string for a blank uid.
    const FORM = {
        name: 'Αθήνα',
        name_en: 'Athens',
        name_municipality: 'Δήμος Αθηναίων',
        name_municipality_en: 'Municipality of Athens',
        timezone: 'Europe/Athens',
        id: 'athens',
        authorityType: 'municipality',
        status: 'demo',
        supportsNotifications: 'true',
        consultationsEnabled: 'false',
        highlightCreationPermission: 'EVERYONE',
        diavgeiaUid: '',
        language: 'fr',
        realm: 'cyprus',
    };
    const SETTINGS = {
        name: 'Αθήνα',
        name_en: 'Athens',
        name_municipality: 'Δήμος Αθηναίων',
        name_municipality_en: 'Municipality of Athens',
        timezone: 'Europe/Athens',
        supportsNotifications: true,
        consultationsEnabled: false,
        highlightCreationPermission: 'EVERYONE',
        diavgeiaUid: null,
    };

    it('writes every setting of the form for a city admin, and no superadmin field', async () => {
        jest.mocked(getCurrentUser).mockResolvedValueOnce({ isSuperAdmin: false } as Awaited<ReturnType<typeof getCurrentUser>>);
        expect((await put(FORM)).status).toBe(200);
        expect(editCityDirect).toHaveBeenCalledWith('athens', SETTINGS);
    });

    it('writes every setting of the form and the superadmin fields for a superadmin', async () => {
        expect((await put(FORM)).status).toBe(200);
        expect(editCityDirect).toHaveBeenCalledWith('athens', { ...SETTINGS, status: 'demo', language: 'fr', realm: 'cyprus' });
    });

    it('removes the logo on removeLogoImage=true', async () => {
        await put({ removeLogoImage: 'true' });
        expect(editCityDirect).toHaveBeenCalledWith('athens', { logoImage: null });
        await put({});
        expect(editCityDirect).toHaveBeenLastCalledWith('athens', {});
    });

    it('refuses a flag outside the stringbool lists before it writes', async () => {
        const response = await put({ ...MESSAGE, messageIsActive: 'maybe' });
        expect(response.status).toBe(400);
        expect(editCityDirect).not.toHaveBeenCalled();
    });

    it('refuses a logo of another type with 400 and uploads nothing', async () => {
        const response = await put({ logoImage: new File(['x'], 'logo.gif', { type: 'image/gif' }) });
        expect(response.status).toBe(400);
        expect(JSON.stringify(await response.json())).toContain('Logo must be one of: image/png, image/jpeg');
        expect(uploadFile).not.toHaveBeenCalled();
        expect(editCityDirect).not.toHaveBeenCalled();
    });

    it('uploads a PNG logo', async () => {
        const response = await put({ logoImage: new File(['x'], 'logo.png', { type: 'image/png' }) });
        expect(response.status).toBe(200);
        expect(editCityDirect).toHaveBeenCalledWith('athens', { logoImage: 'https://cdn.example.com/logo.png' });
    });
});

describe('PUT /api/cities/[cityId] demo policy', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        written();
    });

    it('checks the demo rule before the upload, with the fields the form sent', async () => {
        const response = await put({ status: 'demo', realm: 'cyprus' });
        expect(response.status).toBe(200);
        expect(assertDemoChangeAllowed).toHaveBeenCalledWith('athens', { status: 'demo', realm: 'cyprus' });
        expect(editCityDirect).toHaveBeenCalledWith('athens', { status: 'demo', realm: 'cyprus' });
    });

    it('answers 409 with the refusal and uploads nothing, so the form can show it', async () => {
        jest.mocked(assertDemoChangeAllowed).mockRejectedValueOnce(new ConflictError('Cannot publish "athens" as a demo: realm greece already has a supported city (Chania).'));
        const response = await put({ status: 'demo', logoImage: new File(['x'], 'logo.png', { type: 'image/png' }) });
        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({ error: 'Cannot publish "athens" as a demo: realm greece already has a supported city (Chania).' });
        expect(uploadFile).not.toHaveBeenCalled();
        expect(editCityDirect).not.toHaveBeenCalled();
    });

    it('passes a refusal of the write itself through as 409', async () => {
        jest.mocked(editCityDirect).mockRejectedValueOnce(new ConflictError('Cannot publish "athens" as a demo: realm greece already has a supported city (Chania).'));
        const response = await put({ status: 'demo' });
        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({ error: 'Cannot publish "athens" as a demo: realm greece already has a supported city (Chania).' });
    });

    it('ignores the status of a city admin, so it needs no check', async () => {
        jest.mocked(getCurrentUser).mockResolvedValueOnce({ isSuperAdmin: false } as Awaited<ReturnType<typeof getCurrentUser>>);
        expect((await put({ status: 'demo' })).status).toBe(200);
        expect(assertDemoChangeAllowed).not.toHaveBeenCalled();
        expect(editCityDirect).toHaveBeenCalledWith('athens', {});
    });
});

describe('PUT /api/cities/[cityId] cache refresh', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        written();
    });

    const square = JSON.stringify({ type: 'Polygon', coordinates: [[[23.7, 37.9], [23.8, 37.9], [23.8, 38.0], [23.7, 37.9]]] });

    it('refreshes the city and its realm through the shared refresh, with the message and the layout of the city', async () => {
        written({ name: 'Αθήνα' });
        const response = await put({ name: 'Αθήνα' });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ id: 'athens', status: 'pending', realm: 'greece', name: 'Αθήνα' });
        expect(revalidateAfterCityWrite).toHaveBeenCalledTimes(1);
        expect(revalidateAfterCityWrite).toHaveBeenCalledWith(expect.objectContaining({ id: 'athens', realm: 'greece' }), { discoveryChanged: false, blocking: false });
        expect(revalidateTag).toHaveBeenCalledWith('city:athens:message', 'max');
        expect(revalidatePath).toHaveBeenCalledWith('/athens', 'layout');
    });

    it('refreshes the location map of the cities after a boundary paste', async () => {
        expect((await put({ geometry: square })).status).toBe(200);
        expect(revalidateAfterCityWrite).toHaveBeenCalledWith(expect.objectContaining({ id: 'athens' }), { discoveryChanged: true, blocking: false });
    });

    it('refreshes the location map of the cities after a status change', async () => {
        written({ status: 'demo' });
        expect((await put({ status: 'demo' })).status).toBe(200);
        expect(revalidateAfterCityWrite).toHaveBeenCalledWith(expect.objectContaining({ id: 'athens' }), { discoveryChanged: true, blocking: false });
    });

    it('refreshes the realm of the city after the write, and the location map, after a realm change', async () => {
        written({ realm: 'cyprus' });
        expect((await put({ realm: 'cyprus' })).status).toBe(200);
        expect(revalidateAfterCityWrite).toHaveBeenCalledWith(expect.objectContaining({ id: 'athens', realm: 'cyprus' }), { discoveryChanged: true, blocking: false });
    });

    it('leaves the location map when the form sends the stored status and realm', async () => {
        expect((await put({ status: 'pending', realm: 'greece', name: 'Αθήνα' })).status).toBe(200);
        expect(revalidateAfterCityWrite).toHaveBeenCalledWith(expect.objectContaining({ id: 'athens' }), { discoveryChanged: false, blocking: false });
    });

    it('refreshes nothing when the write fails', async () => {
        jest.mocked(editCityDirect).mockRejectedValueOnce(new Error('connection lost'));
        expect((await put({ name: 'Αθήνα' })).status).toBe(500);
        expect(revalidateAfterCityWrite).not.toHaveBeenCalled();
        expect(revalidatePath).not.toHaveBeenCalled();
    });
});

describe('DELETE /api/cities/[cityId]', () => {
    const remove = () => DELETE(new Request('http://localhost/api/cities/athens', { method: 'DELETE' }), { params: Promise.resolve({ cityId: 'athens' }) });

    beforeEach(() => {
        jest.clearAllMocks();
        order.length = 0;
        jest.mocked(deleteCity).mockImplementation(async () => { order.push('city'); });
    });

    it("deletes the city, then the voice data in the city's clip folder", async () => {
        const response = await remove();
        expect(response.status).toBe(200);
        expect(deleteVoiceDataWithoutConsent).toHaveBeenCalledWith({ cityId: 'athens' }, expect.any(String));
        expect(order).toEqual(['city', 'voice data']);
    });

    it('clears the city list at once, so the deleted id is no longer a city', async () => {
        await remove();
        expect(revalidateTag).toHaveBeenCalledWith('cities:all', { expire: 0 });
    });

    it('clears the city list when the voice data delete fails after the city is gone', async () => {
        jest.mocked(deleteVoiceDataWithoutConsent).mockRejectedValueOnce(new Error('Spaces down'));
        await expect(remove()).rejects.toThrow('Spaces down');
        expect(revalidateTag).toHaveBeenCalledWith('cities:all', { expire: 0 });
    });

    it('deletes no voice data and keeps the city list when the city delete fails', async () => {
        jest.mocked(deleteCity).mockRejectedValueOnce(new Error('Failed to delete city'));
        await expect(remove()).rejects.toThrow('Failed to delete city');
        expect(deleteVoiceDataWithoutConsent).not.toHaveBeenCalled();
        expect(revalidateTag).not.toHaveBeenCalled();
    });
});
