/**
 * Confirming a body's decision conventions is the write that turns a profile
 * into a human statement: derivation stops flagging the body only because
 * provenance says a person said so, so the stamp is what this asserts.
 */
const mockFindUniqueOrThrow = jest.fn();
const mockUpdate = jest.fn();
const mockFindMany = jest.fn();
const mockMeetingFindUnique = jest.fn();
const mockCount = jest.fn();
const mockWithUserAuthorizedToEdit = jest.fn();
const mockWithRight = jest.fn();
const mockGetCurrentUser = jest.fn();
const mockSettingFindMany = jest.fn();
const mockSettingUpsert = jest.fn();
const mockTransaction = jest.fn();
const mockDelete = jest.fn();

jest.mock('@/lib/db/prisma', () => {
    const client = {
        administrativeBody: {
            findUniqueOrThrow: (...a: unknown[]) => mockFindUniqueOrThrow(...a),
            findUnique: (...a: unknown[]) => mockFindUniqueOrThrow(...a),
            update: (...a: unknown[]) => mockUpdate(...a),
            create: (...a: unknown[]) => mockUpdate(...a),
            findMany: (...a: unknown[]) => mockFindMany(...a),
            delete: (...a: unknown[]) => mockDelete(...a),
            count: (...a: unknown[]) => mockCount(...a),
        },
        councilMeeting: {
            findUnique: (...a: unknown[]) => mockMeetingFindUnique(...a),
        },
        // The kind of the authority, for the body types it may have.
        city: { findUnique: async () => ({ authorityType: 'municipality' }) },
        documentSendSetting: {
            findMany: (...a: unknown[]) => mockSettingFindMany(...a),
            upsert: (...a: unknown[]) => mockSettingUpsert(...a),
        },
        // The interactive form: the callback gets the client as its transaction
        $transaction: (run: (tx: unknown) => Promise<unknown>) => { mockTransaction(); return run(client); },
    };
    return { __esModule: true, default: client };
});
jest.mock('@/lib/auth', () => ({
    withUserAuthorizedToEdit: (...a: unknown[]) => mockWithUserAuthorizedToEdit(...a),
    withRight: (...a: unknown[]) => mockWithRight(...a),
    getCurrentUser: () => mockGetCurrentUser(),
}));

import { confirmDecisionConventions } from '@/lib/db/administrativeBodiesInternal';
import { ConflictError, NotFoundError, UnauthorizedError } from '@/lib/api/errors';
import {
    countBodyDirectory,
    createAdministrativeBody,
    deleteAdministrativeBody,
    editAdministrativeBody,
    editAdministrativeBodyContacts,
    editAdministrativeBodyDirect,
    getAdministrativeBodiesForCity,
    getAdministrativeBodiesWithPublicMeetings,
    getMeetingBodySettings,
    getBodyDirectory,
    getBodySecretaryName,
    getPublicAdministrativeBodiesForCity,
} from '@/lib/db/administrativeBodies';
import {
    ADMINISTRATIVE_BODY_CONTACT_KEYS, ADMINISTRATIVE_BODY_EDIT_KEYS, ADMINISTRATIVE_BODY_WRITE_KEYS, administrativeBodyEditSelect,
    editableAdministrativeBodySelect, publicAdministrativeBodySelect, storedAdministrativeBodySelect, type StoredAdministrativeBody,
} from '@/lib/db/types';
import { PUBLIC_CITY_WHERE } from '@/lib/cityStatus';
import { getActiveRoleCondition } from '@/lib/utils/roles';
import type { DecisionConventions } from '@/lib/decisionConventions';

const PROFILED: DecisionConventions = {
    version: 1,
    rollCallLayout: 'present_and_absent',
    presentListMeaning: 'opening',
    attendanceChangeAnchors: ['agenda_item'],
    statesPerDecisionAttendance: false,
    statesPerVoteAbsence: false,
    usesSubstitutes: false,
    namedVoters: 'dissenters_only',
    mayorStatedSeparately: true,
    provenance: { source: 'profile', profiledAt: '2026-09-13', documentsSampled: 40 },
};

describe('confirmDecisionConventions', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockFindUniqueOrThrow.mockResolvedValue({ cityId: 'zografou' });
        mockUpdate.mockImplementation(async ({ data }: { data: unknown }) => ({ id: 'body-1', ...(data as object) }));
        mockWithRight.mockResolvedValue(true);
        mockGetCurrentUser.mockResolvedValue({ id: 'user-1' });
    });

    it('stamps the confirmation onto the conventions it writes', async () => {
        await confirmDecisionConventions('body-1', PROFILED);

        expect(mockUpdate).toHaveBeenCalledTimes(1);
        const written = mockUpdate.mock.calls[0][0].data.decisionConventions as DecisionConventions;
        expect(written.provenance.source).toBe('manual');
        // The session's user, never an argument: the caller cannot name another author.
        expect(written.provenance.confirmedBy).toBe('user-1');
        expect(Date.parse(written.provenance.confirmedAt!)).not.toBeNaN();
        // The profile's own trail survives; the person's edits are what is stored.
        expect(written.provenance.profiledAt).toBe('2026-09-13');
        expect(written.rollCallLayout).toBe('present_and_absent');
    });

    it('writes the edited values, not the ones the profile held', async () => {
        const edited: DecisionConventions = { ...PROFILED, presentListMeaning: 'cumulative', statesPerDecisionAttendance: true, notes: 'ΑΠΟΧΩΡΗΣΑΝΤΕΣ at the end' };
        await confirmDecisionConventions('body-1', edited);

        const written = mockUpdate.mock.calls[0][0].data.decisionConventions as DecisionConventions;
        expect(written.presentListMeaning).toBe('cumulative');
        expect(written.statesPerDecisionAttendance).toBe(true);
        expect(written.notes).toBe('ΑΠΟΧΩΡΗΣΑΝΤΕΣ at the end');
    });

    it('authorizes records.edit on the body before writing', async () => {
        await confirmDecisionConventions('body-1', PROFILED);
        expect(mockWithRight).toHaveBeenCalledWith('records.edit', { cityId: 'zografou', administrativeBodyId: 'body-1' });
    });

    it('does not write when the caller may not edit the records of the body', async () => {
        mockWithRight.mockRejectedValue(new Error('Not authorized'));
        await expect(confirmDecisionConventions('body-1', PROFILED)).rejects.toThrow('Not authorized');
        expect(mockUpdate).not.toHaveBeenCalled();
    });

    it('throws a NotFoundError for a body that does not exist', async () => {
        mockFindUniqueOrThrow.mockResolvedValue(null);
        await expect(confirmDecisionConventions('missing', PROFILED)).rejects.toBeInstanceOf(NotFoundError);
        expect(mockUpdate).not.toHaveBeenCalled();
    });

    it('throws an UnauthorizedError without a session', async () => {
        mockGetCurrentUser.mockResolvedValue(null);
        await expect(confirmDecisionConventions('body-1', PROFILED)).rejects.toBeInstanceOf(UnauthorizedError);
        expect(mockUpdate).not.toHaveBeenCalled();
    });
});

/**
 * The two writers take the payload that the API route passes on, whatever
 * their parameter types say. The conventions column has its own
 * writers, which parse the record and stamp its author, so these two must not
 * write it at all.
 */
describe('the body writers never write the conventions column', () => {
    const smuggled = { provenance: { source: 'manual', confirmedBy: 'someone-else' } };
    beforeEach(() => {
        jest.clearAllMocks();
        mockFindUniqueOrThrow.mockResolvedValue({ cityId: 'zografou' });
        mockUpdate.mockImplementation(async ({ data }: { data: unknown }) => ({ id: 'body-1', ...(data as object) }));
        mockWithUserAuthorizedToEdit.mockResolvedValue(true);
    });
    it('edit drops a decisionConventions it is sent', async () => {
        await editAdministrativeBody('body-1', { name: 'Δημοτικό Συμβούλιο', decisionConventions: smuggled } as unknown as Parameters<typeof editAdministrativeBody>[1]);
        expect(mockUpdate.mock.calls[0][0].data).toEqual({ name: 'Δημοτικό Συμβούλιο' });
    });
    it('create drops a decisionConventions it is sent', async () => {
        await createAdministrativeBody({ name: 'Δημοτικό Συμβούλιο', cityId: 'zografou', decisionConventions: smuggled } as unknown as Parameters<typeof createAdministrativeBody>[0]);
        expect(mockUpdate.mock.calls[0][0].data).not.toHaveProperty('decisionConventions');
    });

    it('writes only the fields it names, whatever the caller sends', async () => {
        const sent = { name: 'Νέο όνομα', cityId: 'other-city', decisionConventions: { x: 1 } } as unknown as Parameters<typeof editAdministrativeBody>[1];
        await editAdministrativeBody('b1', sent);
        const data = (mockUpdate as jest.Mock).mock.calls.at(-1)[0].data;
        expect(data).toEqual({ name: 'Νέο όνομα' });
    });
});

/**
 * The editable keys of a body are one list: a key in the list reaches the row,
 * and a key outside it never does, whatever the caller sends.
 */
describe('editAdministrativeBodyDirect writes every editable key and nothing else', () => {
    const STORED: StoredAdministrativeBody = {
        cityId: 'zografou', name: 'Δημοτικό Συμβούλιο', name_en: 'Municipal Council', type: 'council', tier: 'primary',
        notificationBehavior: 'NOTIFICATIONS_APPROVAL', showUnreviewedTranscript: true, youtubeChannelUrl: null, diavgeiaUnitIds: [], place: null,
    };
    // A value of the right type for each key; a key without one here gets a string, which the mock writes as it is.
    const VALUES: Record<string, unknown> = {
        name: 'Νέο όνομα', name_en: 'New name', type: 'council', tier: 'secondary', notificationBehavior: 'NOTIFICATIONS_AUTO',
        showUnreviewedTranscript: false, youtubeChannelUrl: 'https://www.youtube.com/@zografou', diavgeiaUnitIds: ['81689'], place: 'Αίθουσα',
    };
    beforeEach(() => {
        jest.clearAllMocks();
        mockUpdate.mockImplementation(async ({ data }: { data: unknown }) => ({ id: 'b1', decisionConventions: null, ...(data as object) }));
    });

    it('writes each key of the list that the edit sends, and no cityId, conventions or settings', async () => {
        const editable = Object.fromEntries(ADMINISTRATIVE_BODY_WRITE_KEYS.map(key => [key, VALUES[key] ?? `edited ${key}`]));
        const sent = {
            ...editable,
            cityId: 'other-city',
            decisionConventions: { provenance: { source: 'manual' } },
            confirmConventions: true,
            documentSendSettings: [{ kind: 'minutes', enabled: true, recipientEmails: ['a@example.com'] }],
        } as unknown as Parameters<typeof editAdministrativeBodyDirect>[1];

        await editAdministrativeBodyDirect('b1', sent, undefined, STORED);

        expect(mockUpdate).toHaveBeenCalledTimes(1);
        const { data } = mockUpdate.mock.calls[0][0];
        expect(data).toStrictEqual(editable);
        expect(data).not.toHaveProperty('cityId');
        expect(mockSettingUpsert).not.toHaveBeenCalled();
    });

    it('leaves out each key that the edit leaves out, so the stored value stays', async () => {
        await editAdministrativeBodyDirect('b1', { place: 'Αίθουσα' }, undefined, STORED);
        expect(mockUpdate.mock.calls[0][0].data).toEqual({ place: 'Αίθουσα' });
    });

    // #1050, G2: the name of the secretary who signs the minutes.
    it('writes the name of the secretary, and clears it with null', async () => {
        await editAdministrativeBodyDirect('b1', { secretaryName: 'Μαρία Υπαλλήλου' }, undefined, STORED);
        expect(mockUpdate.mock.calls[0][0].data).toEqual({ secretaryName: 'Μαρία Υπαλλήλου' });

        await editAdministrativeBodyDirect('b1', { secretaryName: null }, undefined, STORED);
        expect(mockUpdate.mock.calls[1][0].data).toEqual({ secretaryName: null });
    });
});

/**
 * #1050, G5: the stored name of the secretary is personal data of a person
 * outside the public record. The edit accepts it, and no shared select names
 * it: not the public one, not the list that the MCP server reads the settings
 * of a body with. Only the minutes read it, through a select of its own.
 */
describe('the stored name of the secretary of a body', () => {
    it('is a field that the edit writes and that no shared select reads', () => {
        expect(ADMINISTRATIVE_BODY_WRITE_KEYS).toContain('secretaryName');
        expect([...ADMINISTRATIVE_BODY_WRITE_KEYS].filter(key => key !== 'secretaryName')).toEqual([...ADMINISTRATIVE_BODY_EDIT_KEYS]);
        for (const select of [publicAdministrativeBodySelect, administrativeBodyEditSelect, editableAdministrativeBodySelect, storedAdministrativeBodySelect]) {
            expect(Object.keys(select)).not.toContain('secretaryName');
        }
        expect(ADMINISTRATIVE_BODY_CONTACT_KEYS).not.toContain('secretaryName');
    });

    // G2: the path from the row to the minutes.
    it('reaches the minutes through a read of that one column', async () => {
        mockFindUniqueOrThrow.mockResolvedValueOnce({ secretaryName: 'Μαρία Υπαλλήλου' });
        expect(await getBodySecretaryName('b1')).toBe('Μαρία Υπαλλήλου');
        expect(mockFindUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 'b1' }, select: { secretaryName: true } });

        mockFindUniqueOrThrow.mockResolvedValueOnce({ secretaryName: null });
        expect(await getBodySecretaryName('b1')).toBeNull();
        mockFindUniqueOrThrow.mockResolvedValueOnce(null);
        expect(await getBodySecretaryName('no-such-body')).toBeNull();
    });
});

/**
 * The public reads reach a browser: the bodies route for a reader who cannot
 * edit the city, the search filters' Server Action, the meetings tab. The key
 * set of the select is the whole privacy surface, so it is pinned here.
 */
describe('the public body reads select only the public fields', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockFindMany.mockResolvedValue([]);
    });

    it('the public select names the identity of a body and nothing of its settings', () => {
        expect(Object.keys(publicAdministrativeBodySelect).sort()).toEqual(['cityId', 'id', 'name', 'name_en', 'place', 'tier', 'type', 'youtubeChannelUrl']);
    });

    it.each([
        ['getPublicAdministrativeBodiesForCity', getPublicAdministrativeBodiesForCity],
        ['getAdministrativeBodiesWithPublicMeetings', getAdministrativeBodiesWithPublicMeetings],
    ])('%s queries with the public select', async (_name, read) => {
        await read('zografou');
        expect(mockFindMany).toHaveBeenCalledTimes(1);
        expect(mockFindMany.mock.calls[0][0]).toMatchObject({
            where: { cityId: 'zografou' },
            select: publicAdministrativeBodySelect,
        });
    });

    it('the bodies with a public meeting carry whether they send updates, which the signup reads, and not the setting (#829)', async () => {
        mockFindMany.mockResolvedValueOnce([
            { id: 'youth', type: 'youthCouncil', tier: 'secondary', notificationBehavior: 'NOTIFICATIONS_AUTO' },
            { id: 'council', type: 'council', tier: 'primary', notificationBehavior: 'NOTIFICATIONS_DISABLED' },
        ]);
        await expect(getAdministrativeBodiesWithPublicMeetings('zografou')).resolves.toEqual([
            { id: 'youth', type: 'youthCouncil', tier: 'secondary', sendsUpdates: true },
            { id: 'council', type: 'council', tier: 'primary', sendsUpdates: false },
        ]);
        expect(mockFindMany.mock.calls[0][0].select).toEqual({ ...publicAdministrativeBodySelect, notificationBehavior: true });
        await getPublicAdministrativeBodiesForCity('zografou');
        expect(mockFindMany.mock.calls[1][0].select).toEqual(publicAdministrativeBodySelect);
    });
});

/**
 * The meeting's admin page and decisions page read the settings of the body
 * apart from the public meeting. The read is the gate: it refuses a session
 * without drafts.read on the meeting before it touches the row.
 */
describe('getMeetingBodySettings', () => {
    beforeEach(() => jest.clearAllMocks());

    it('reads nothing for a session without drafts.read on the meeting', async () => {
        mockWithRight.mockRejectedValue(new Error('Unauthorized'));

        await expect(getMeetingBodySettings('zografou', 'm1')).rejects.toThrow('Unauthorized');
        expect(mockMeetingFindUnique).not.toHaveBeenCalled();
    });

    it("gives a holder of drafts.read the settings of the meeting's body", async () => {
        mockWithRight.mockResolvedValue(undefined);
        const settings = { id: 'b1', notificationBehavior: 'NOTIFICATIONS_AUTO', diavgeiaUnitIds: ['81689'], decisionConventions: null };
        mockMeetingFindUnique.mockResolvedValue({ administrativeBody: settings });

        await expect(getMeetingBodySettings('zografou', 'm1')).resolves.toEqual(settings);
        expect(mockWithRight).toHaveBeenCalledWith('drafts.read', { cityId: 'zografou', councilMeetingId: 'm1' });
        expect(mockMeetingFindUnique.mock.calls[0][0]).toMatchObject({ where: { cityId_id: { cityId: 'zografou', id: 'm1' } } });
    });

    it('answers stored conventions with the current anchor names', async () => {
        mockWithRight.mockResolvedValue(undefined);
        const legacy = { ...PROFILED, attendanceChangeAnchors: ['session_phase', 'this_document', 'clock_time'] };
        mockMeetingFindUnique.mockResolvedValue({ administrativeBody: { id: 'b1', decisionConventions: legacy } });

        const settings = await getMeetingBodySettings('zografou', 'm1');
        expect(settings?.decisionConventions?.attendanceChangeAnchors).toEqual(['phase', 'subject']);
    });
});

/** The full rows carry the settings, so the reader itself is the gate. */
describe('getAdministrativeBodiesForCity', () => {
    beforeEach(() => jest.clearAllMocks());

    it('reads nothing for a session that does not edit the city', async () => {
        mockWithUserAuthorizedToEdit.mockRejectedValue(new Error('Unauthorized'));

        await expect(getAdministrativeBodiesForCity('zografou')).rejects.toThrow('Unauthorized');
        expect(mockFindMany).not.toHaveBeenCalled();
    });

    it('gives an editor the full rows', async () => {
        mockWithUserAuthorizedToEdit.mockResolvedValue(undefined);
        mockFindMany.mockResolvedValue([{ id: 'b1', diavgeiaUnitIds: ['81689'] }]);

        await expect(getAdministrativeBodiesForCity('zografou')).resolves.toEqual([{ id: 'b1', diavgeiaUnitIds: ['81689'], decisionConventions: null }]);
        expect(mockWithUserAuthorizedToEdit).toHaveBeenCalledWith({ cityId: 'zografou' });
    });

    it('answers stored conventions with the current anchor names', async () => {
        mockWithUserAuthorizedToEdit.mockResolvedValue(undefined);
        const legacy = { ...PROFILED, attendanceChangeAnchors: ['session_phase', 'this_document', 'clock_time'] };
        mockFindMany.mockResolvedValue([{ id: 'b1', decisionConventions: legacy }]);

        const [body] = await getAdministrativeBodiesForCity('zografou');
        expect(body.decisionConventions?.attendanceChangeAnchors).toEqual(['phase', 'subject']);
    });
});

/** An admin of the body reads the answer of the contacts write as the city admin reads the body. */
describe('editAdministrativeBodyContacts', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockFindUniqueOrThrow.mockResolvedValue({ cityId: 'zografou' });
        mockWithUserAuthorizedToEdit.mockResolvedValue(undefined);
    });

    it('answers stored conventions with the current anchor names', async () => {
        const legacy = { ...PROFILED, attendanceChangeAnchors: ['session_phase', 'this_document', 'clock_time'] };
        mockUpdate.mockResolvedValue({ id: 'b1', youtubeChannelUrl: 'https://www.youtube.com/@council', decisionConventions: legacy });

        const body = await editAdministrativeBodyContacts('b1', { youtubeChannelUrl: 'https://www.youtube.com/@council' });

        expect(body.decisionConventions?.attendanceChangeAnchors).toEqual(['phase', 'subject']);
        expect(mockWithUserAuthorizedToEdit).toHaveBeenCalledWith({ cityId: 'zografou', administrativeBodyId: 'b1' });
        expect(mockUpdate.mock.calls[0][0].data).toEqual({ youtubeChannelUrl: 'https://www.youtube.com/@council' });
    });
});

/**
 * The body form saves the body and its "Αποστολή Εγγράφων" settings as one
 * write. A document switched on now gets enabledAt = now, so the switch never
 * emails the archive.
 */
describe('the body writers save the document send settings with the body', () => {
    const settings = [
        { kind: 'transcript' as const, enabled: true, recipientEmails: ['t@example.org'] },
        { kind: 'minutes' as const, enabled: true, recipientEmails: ['m@example.org', 'cc@example.org'] },
    ];
    const switchedOnAt = new Date('2026-01-01T00:00:00Z');

    beforeEach(() => {
        jest.clearAllMocks();
        mockFindUniqueOrThrow.mockResolvedValue({ cityId: 'zografou' });
        mockUpdate.mockImplementation(async ({ data }: { data: unknown }) => ({ id: 'body-1', ...(data as object) }));
        mockWithUserAuthorizedToEdit.mockResolvedValue(true);
        mockSettingFindMany.mockResolvedValue([]);
        mockSettingUpsert.mockResolvedValue({});
    });

    it('edit writes the body and its settings in one transaction, after the body', async () => {
        await editAdministrativeBody('body-1', { name: 'Δημοτικό Συμβούλιο' }, settings);
        expect(mockTransaction).toHaveBeenCalledTimes(1);
        expect(mockSettingUpsert).toHaveBeenCalledTimes(2);
        expect(mockSettingUpsert.mock.invocationCallOrder[0]).toBeGreaterThan(mockUpdate.mock.invocationCallOrder[0]);
        expect(mockSettingUpsert.mock.calls[1][0]).toMatchObject({
            where: { administrativeBodyId_kind: { administrativeBodyId: 'body-1', kind: 'minutes' } },
            create: { administrativeBodyId: 'body-1', kind: 'minutes', enabled: true, recipientEmails: ['m@example.org', 'cc@example.org'], enabledAt: expect.any(Date) },
        });
    });

    it('create writes the settings of the new body in the same transaction', async () => {
        mockUpdate.mockResolvedValue({ id: 'new-body', decisionConventions: null });
        await createAdministrativeBody({ name: 'Επιτροπή', cityId: 'zografou' } as Parameters<typeof createAdministrativeBody>[0], settings);
        expect(mockTransaction).toHaveBeenCalledTimes(1);
        expect(mockSettingUpsert.mock.calls.map(([args]) => args.where.administrativeBodyId_kind.administrativeBodyId)).toEqual(['new-body', 'new-body']);
    });

    it('leaves the settings alone when the request carries none', async () => {
        await editAdministrativeBody('body-1', { name: 'Δημοτικό Συμβούλιο' });
        expect(mockSettingFindMany).not.toHaveBeenCalled();
        expect(mockSettingUpsert).not.toHaveBeenCalled();
    });

    it('stamps enabledAt only on a document switched on now, and keeps it on one that stays on or goes off', async () => {
        mockSettingFindMany.mockResolvedValue([{ kind: 'transcript', enabled: true }, { kind: 'minutes', enabled: false }]);
        await editAdministrativeBody('body-1', { name: 'x' }, [
            { kind: 'transcript', enabled: true, recipientEmails: ['t@example.org'] },
            { kind: 'minutes', enabled: true, recipientEmails: ['m@example.org'] },
        ]);
        const updates = mockSettingUpsert.mock.calls.map(([args]) => args.update);
        expect(updates[0]).toEqual({ enabled: true, recipientEmails: ['t@example.org'] });
        expect(updates[1]).toEqual({ enabled: true, recipientEmails: ['m@example.org'], enabledAt: expect.any(Date) });
        expect(updates[1].enabledAt.getTime()).toBeGreaterThan(switchedOnAt.getTime());

        jest.clearAllMocks();
        mockSettingFindMany.mockResolvedValue([{ kind: 'minutes', enabled: true }]);
        await editAdministrativeBody('body-1', { name: 'x' }, [{ kind: 'minutes', enabled: false, recipientEmails: [] }]);
        expect(mockSettingUpsert.mock.calls[0][0].update).toEqual({ enabled: false, recipientEmails: [] });
    });

    it('fails the edit when the settings cannot be written', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        mockSettingUpsert.mockRejectedValue(new Error('constraint'));
        await expect(editAdministrativeBody('body-1', { name: 'x' }, settings)).rejects.toThrow('Failed to edit administrative body');
    });
});

/**
 * The template of a document and the days that its minutes wait are for a
 * superadmin only (#1036, G5). The three writers ask for a superadmin when a
 * setting names one of them, whatever its value, and for nobody more when no
 * setting does.
 */
describe('the template and the wait of a document are for a superadmin', () => {
    const plain = [{ kind: 'minutes' as const, enabled: false, recipientEmails: [] }];
    const superadminFields = [
        ['a template', { templateId: 'tpl-1' }],
        ['no template', { templateId: null }],
        ['a wait', { maxWaitDays: 10 }],
        ['the default wait', { maxWaitDays: null }],
    ] as const;
    const asksForSuperadmin = () => mockWithUserAuthorizedToEdit.mock.calls.some(([scope]) => Object.keys(scope).length === 0);

    beforeEach(() => {
        jest.clearAllMocks();
        mockFindUniqueOrThrow.mockResolvedValue({ cityId: 'zografou', type: 'council', tier: 'primary' });
        mockUpdate.mockImplementation(async ({ data }: { data: unknown }) => ({ id: 'body-1', ...(data as object) }));
        mockSettingFindMany.mockResolvedValue([]);
        mockSettingUpsert.mockResolvedValue({});
        // A city admin and a body admin pass their own check, and no superadmin check.
        mockWithUserAuthorizedToEdit.mockImplementation(async (scope: object) => {
            if (Object.keys(scope).length === 0) throw new Error('Not authorized');
        });
    });

    it.each(superadminFields)('refuses %s from a city admin and from a body admin, and writes nothing', async (_name, field) => {
        const settings = [{ ...plain[0], ...field }];
        await expect(editAdministrativeBody('body-1', { name: 'x' }, settings)).rejects.toThrow('Not authorized');
        await expect(editAdministrativeBodyContacts('body-1', {}, settings)).rejects.toThrow('Not authorized');
        expect(mockUpdate).not.toHaveBeenCalled();
        expect(mockSettingUpsert).not.toHaveBeenCalled();
    });

    it('asks for no superadmin when the settings name neither, and leaves the stored values', async () => {
        await editAdministrativeBody('body-1', { name: 'x' }, plain);
        await editAdministrativeBodyContacts('body-1', {}, plain);
        expect(asksForSuperadmin()).toBe(false);
        // Prisma leaves a column whose value is undefined as it is
        expect(mockSettingUpsert.mock.calls[0][0].update).toEqual({ enabled: false, recipientEmails: [] });
        expect(mockSettingUpsert.mock.calls[0][0].update.templateId).toBeUndefined();
    });

    it('writes the template and the wait of a superadmin, and clears them with null', async () => {
        mockWithUserAuthorizedToEdit.mockResolvedValue(true);
        await editAdministrativeBody('body-1', { name: 'x' }, [{ ...plain[0], templateId: 'tpl-1', maxWaitDays: 10 }]);
        expect(asksForSuperadmin()).toBe(true);
        expect(mockSettingUpsert.mock.calls[0][0].update).toMatchObject({ templateId: 'tpl-1', maxWaitDays: 10 });
        expect(mockSettingUpsert.mock.calls[0][0].create).toMatchObject({ templateId: 'tpl-1', maxWaitDays: 10 });

        await editAdministrativeBodyContacts('body-1', {}, [{ ...plain[0], templateId: null, maxWaitDays: null }]);
        expect(mockSettingUpsert.mock.calls[1][0].update).toMatchObject({ templateId: null, maxWaitDays: null });
    });
});

/** A route answers a NotFoundError with 404, where a plain Error was a 500. */
describe('a write to a body that does not exist', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockFindUniqueOrThrow.mockResolvedValue(null);
    });

    it('edit throws a NotFoundError', async () => {
        await expect(editAdministrativeBody('missing', { name: 'x' })).rejects.toBeInstanceOf(NotFoundError);
        expect(mockUpdate).not.toHaveBeenCalled();
    });

    it('delete throws a NotFoundError', async () => {
        await expect(deleteAdministrativeBody('missing', 'zografou')).rejects.toBeInstanceOf(NotFoundError);
    });
});

/**
 * The schema leaves the meetings of a deleted body without a body and
 * deletes its roles. The visibility rules read both as primary, so a
 * deleted youth council would show its meetings and its members in every
 * default list. The delete refuses a body that is not empty.
 */
describe('deleteAdministrativeBody of a body that is not empty', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockWithUserAuthorizedToEdit.mockResolvedValue(true);
    });

    it.each([
        ['meetings', { meetings: 2, roles: 0 }],
        ['member roles', { meetings: 0, roles: 3 }],
    ])('throws a ConflictError for a body with %s, and deletes nothing', async (_label, counts) => {
        mockFindUniqueOrThrow.mockResolvedValue({ cityId: 'zografou', _count: counts });

        const refusal = deleteAdministrativeBody('body-1', 'zografou');

        await expect(refusal).rejects.toBeInstanceOf(ConflictError);
        await expect(refusal).rejects.toThrow(`${counts.meetings} meeting(s) and ${counts.roles} member role(s)`);
        // A role cannot be moved, and a person whose last role goes is read as
        // primary: the step is to delete the people, as for the whole body.
        await expect(refusal).rejects.toThrow('Delete its meetings and its members (the people) first.');
        await expect(refusal).rejects.not.toThrow(/move/i);
        expect(mockDelete).not.toHaveBeenCalled();
    });

    it('deletes a body with no meetings and no roles', async () => {
        mockFindUniqueOrThrow.mockResolvedValue({ cityId: 'zografou', _count: { meetings: 0, roles: 0 } });

        await deleteAdministrativeBody('body-1', 'zografou');

        expect(mockFindUniqueOrThrow).toHaveBeenCalledWith(expect.objectContaining({
            select: expect.objectContaining({ _count: { select: { meetings: true, roles: true } } }),
        }));
        expect(mockDelete).toHaveBeenCalledWith({ where: { id: 'body-1' } });
    });
});


/**
 * The directory of a body type (#829) is a public page: it lists the bodies
 * of the type that released a meeting, in the public cities of the realm,
 * public by status or through a secondary body.
 */
describe('the directory of a body type', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockFindMany.mockResolvedValue([]);
        mockCount.mockResolvedValue(0);
    });

    it('lists released bodies of the type in the public cities of the realm, by city then by name', async () => {
        await getBodyDirectory('greece', 'youthCouncil');
        expect(mockFindMany).toHaveBeenCalledTimes(1);
        const query = mockFindMany.mock.calls[0][0];
        expect(query.where).toEqual({
            type: 'youthCouncil',
            meetings: { some: { released: true } },
            city: { realm: 'greece', ...PUBLIC_CITY_WHERE },
        });
        expect(query.orderBy).toEqual([{ city: { name: 'asc' } }, { name: 'asc' }]);
        // The public fields, the city, the counts and the last released meeting: nothing of the settings.
        expect(Object.keys(query.select).sort()).toEqual(['_count', 'city', 'cityId', 'id', 'meetings', 'name', 'name_en', 'place', 'roles', 'tier', 'type', 'youtubeChannelUrl']);
        // The latest meeting held, not a published next one.
        expect(query.select.meetings).toMatchObject({ where: { released: true, dateTime: { lte: expect.any(Date) } }, orderBy: { dateTime: 'desc' }, take: 1 });
    });

    it('counts the people with an active role, not the roles: one person can hold two', async () => {
        mockFindMany.mockResolvedValue([{ id: 'youth', roles: [{ personId: 'a' }, { personId: 'a' }, { personId: 'b' }] }]);
        const [body] = await getBodyDirectory('greece', 'youthCouncil');
        expect(body).toEqual({ id: 'youth', memberCount: 2 });
        expect(mockFindMany.mock.calls[0][0].select.roles).toEqual({ where: { OR: getActiveRoleCondition(expect.any(Date)) }, select: { personId: true } });
    });

    it('counts the same rows for the sitemap', async () => {
        mockCount.mockResolvedValue(2);
        await expect(countBodyDirectory('greece', 'youthCouncil')).resolves.toBe(2);
        await getBodyDirectory('greece', 'youthCouncil');
        expect(mockCount.mock.calls[0][0].where).toEqual(mockFindMany.mock.calls[0][0].where);
    });
});

/**
 * The updates switch of the contacts write (#829) belongs to a secondary
 * body. A primary body's notification behaviour stays with the city admin.
 */
describe('the contacts write and the updates switch', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockWithUserAuthorizedToEdit.mockResolvedValue(true);
        mockUpdate.mockImplementation(async (args: { data: unknown }) => ({ id: 'body', ...(args.data as object) }));
    });

    it('writes the switch of a secondary body, gated on the body', async () => {
        mockFindUniqueOrThrow.mockResolvedValue({ cityId: 'chania', tier: 'secondary' });
        await editAdministrativeBodyContacts('youth', { youtubeChannelUrl: null, notificationBehavior: 'NOTIFICATIONS_AUTO' });
        expect(mockWithUserAuthorizedToEdit).toHaveBeenCalledWith({ cityId: 'chania', administrativeBodyId: 'youth' });
        expect(mockUpdate.mock.calls[0][0].data).toEqual({ youtubeChannelUrl: null, notificationBehavior: 'NOTIFICATIONS_AUTO' });
    });

    it('refuses the switch on a primary body, and leaves the contacts write of that body as it was', async () => {
        mockFindUniqueOrThrow.mockResolvedValue({ cityId: 'chania', tier: 'primary' });
        await expect(editAdministrativeBodyContacts('committee', { notificationBehavior: 'NOTIFICATIONS_AUTO' })).rejects.toMatchObject({ statusCode: 400 });
        expect(mockUpdate).not.toHaveBeenCalled();
        await editAdministrativeBodyContacts('committee', { youtubeChannelUrl: null });
        expect(mockUpdate).toHaveBeenCalledTimes(1);
    });

    it('writes each contact key that the request sends, and no other field of the body', async () => {
        mockFindUniqueOrThrow.mockResolvedValue({ cityId: 'chania', tier: 'secondary' });
        const VALUES: Record<string, unknown> = { youtubeChannelUrl: 'https://www.youtube.com/@chania', notificationBehavior: 'NOTIFICATIONS_AUTO' };
        const contacts = Object.fromEntries(ADMINISTRATIVE_BODY_CONTACT_KEYS.map(key => [key, VALUES[key] ?? `edited ${key}`]));
        const sent = { ...contacts, name: 'Άλλο όνομα', tier: 'primary', cityId: 'other-city', decisionConventions: {} } as unknown as Parameters<typeof editAdministrativeBodyContacts>[1];

        await editAdministrativeBodyContacts('youth', sent);

        expect(mockUpdate.mock.calls[0][0].data).toStrictEqual(contacts);
    });
});
