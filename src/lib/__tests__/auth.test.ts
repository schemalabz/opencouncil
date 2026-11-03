/**
 * The authorization rules of src/lib/auth.ts for an admin of one
 * administrative body (#828): what the body scope and the meeting scope open,
 * what the city scope keeps closed, and which persons are theirs.
 */
const mockAuth = jest.fn();
const mockUserFindUnique = jest.fn();
const mockMeetingFindUnique = jest.fn();
const mockBodyFindUnique = jest.fn();
const mockPersonFindUnique = jest.fn();
const mockPartyFindUnique = jest.fn();
const mockUtteranceFindMany = jest.fn();
const mockDeleteMany = jest.fn();
const mockTransaction = jest.fn();
const mockCityFindUnique = jest.fn();

jest.mock('@/auth', () => ({ auth: (...args: unknown[]) => mockAuth(...args) }));
jest.mock('@/lib/db/prisma', () => ({
    __esModule: true,
    default: {
        utterance: { findMany: (...args: unknown[]) => mockUtteranceFindMany(...args) },
        $transaction: (...args: unknown[]) => mockTransaction(...args),
        user: { findUnique: (...args: unknown[]) => mockUserFindUnique(...args) },
        councilMeeting: { findUnique: (...args: unknown[]) => mockMeetingFindUnique(...args) },
        administrativeBody: { findUnique: (...args: unknown[]) => mockBodyFindUnique(...args) },
        person: { findUnique: (...args: unknown[]) => mockPersonFindUnique(...args) },
        party: { findUnique: (...args: unknown[]) => mockPartyFindUnique(...args) },
        city: { findUnique: (...args: unknown[]) => mockCityFindUnique(...args) },
    },
}));

import { isUserAuthorizedToEdit, withUserAuthorizedToEdit, getUnreleasedScope, getRoleLimitForCity, getAdminRealms, personIsOwnedByBodyAdmin, rightsFor } from '../auth';
import { deleteUtterances } from '../db/utteranceDeletion';
import { replaceAllInUtterances } from '../db/transcriptFindReplace';
import { RIGHTS, ROLE_RIGHTS } from '@/lib/auth/rights';
import { BadRequestError, ForbiddenError, UnauthorizedError } from '@/lib/api/errors';
import type { GrantRole, Realm } from '@prisma/client';

type Row = { role?: GrantRole; realm?: Realm | null; cityId?: string | null; partyId?: string | null; personId?: string | null; administrativeBodyId?: string | null };

function signIn(user: { isSuperAdmin?: boolean; administers: Row[] } | null) {
    mockAuth.mockResolvedValue(user ? { user: { email: 'u@test' } } : null);
    mockUserFindUnique.mockResolvedValue(user && {
        id: 'u1',
        isSuperAdmin: user.isSuperAdmin ?? false,
        administers: user.administers.map((row, i) => ({
            id: `a${i}`,
            role: row.role ?? 'admin',
            realm: row.realm ?? null,
            cityId: row.cityId ?? null,
            partyId: row.partyId ?? null,
            personId: row.personId ?? null,
            administrativeBodyId: row.administrativeBodyId ?? null,
            city: null,
            party: null,
            person: null,
            administrativeBody: row.administrativeBodyId ? { id: row.administrativeBodyId, cityId: BODIES[row.administrativeBodyId] } : null,
        })),
    });
}

// youth and culture are bodies of athens; argosYouth is a body of argos
const BODIES: Record<string, string> = { youth: 'athens', culture: 'athens', argosYouth: 'argos' };

const MEETINGS: Record<string, string | null> = { ym1: 'youth', ym2: 'youth', cm1: 'culture', council1: null };

beforeEach(() => {
    jest.clearAllMocks();
    mockBodyFindUnique.mockImplementation(({ where }: { where: { id: string } }) =>
        Promise.resolve(where.id in BODIES ? { cityId: BODIES[where.id] } : null));
    mockMeetingFindUnique.mockImplementation(({ where }: { where: { cityId_id: { cityId: string; id: string } } }) => {
        const { cityId, id } = where.cityId_id;
        if (cityId !== 'athens' || !(id in MEETINGS)) return Promise.resolve(null);
        return Promise.resolve({ administrativeBodyId: MEETINGS[id] });
    });
});

describe('a body admin', () => {
    beforeEach(() => signIn({ administers: [{ administrativeBodyId: 'youth' }] }));

    it('never passes the city scope alone', async () => {
        expect(await isUserAuthorizedToEdit({ cityId: 'athens' })).toBe(false);
        expect(await isUserAuthorizedToEdit({})).toBe(false);
    });

    it('passes for a meeting of their body and no other', async () => {
        expect(await isUserAuthorizedToEdit({ cityId: 'athens', councilMeetingId: 'ym1' })).toBe(true);
        expect(await isUserAuthorizedToEdit({ cityId: 'athens', councilMeetingId: 'cm1' })).toBe(false);
        expect(await isUserAuthorizedToEdit({ cityId: 'athens', councilMeetingId: 'council1' })).toBe(false);
    });

    it('answers false, not a throw, for a meeting that does not exist', async () => {
        expect(await isUserAuthorizedToEdit({ cityId: 'athens', councilMeetingId: 'missing' })).toBe(false);
    });

    it('passes for their body and no other', async () => {
        expect(await isUserAuthorizedToEdit({ cityId: 'athens', administrativeBodyId: 'youth' })).toBe(true);
        expect(await isUserAuthorizedToEdit({ cityId: 'athens', administrativeBodyId: 'culture' })).toBe(false);
        // the body is theirs, but it is not a body of the named city
        expect(await isUserAuthorizedToEdit({ cityId: 'argos', administrativeBodyId: 'youth' })).toBe(false);
    });

    it('owns a person whose every role is on their body', async () => {
        mockPersonFindUnique.mockResolvedValue({ cityId: 'athens', roles: [{ administrativeBodyId: 'youth' }, { administrativeBodyId: 'youth' }] });
        expect(await isUserAuthorizedToEdit({ personId: 'p1' })).toBe(true);
    });

    it('does not own a person with no role, or with a role elsewhere', async () => {
        mockPersonFindUnique.mockResolvedValue({ cityId: 'athens', roles: [] });
        expect(await isUserAuthorizedToEdit({ personId: 'p1' })).toBe(false);

        mockPersonFindUnique.mockResolvedValue({ cityId: 'athens', roles: [{ administrativeBodyId: 'youth' }, { administrativeBodyId: null }] });
        expect(await isUserAuthorizedToEdit({ personId: 'p1' })).toBe(false);

        mockPersonFindUnique.mockResolvedValue({ cityId: 'athens', roles: [{ administrativeBodyId: 'youth' }, { administrativeBodyId: 'culture' }] });
        expect(await isUserAuthorizedToEdit({ personId: 'p1' })).toBe(false);
    });

    it('sees the unreleased meetings of their body only', async () => {
        expect(await getUnreleasedScope('athens')).toEqual({ all: false, bodyIds: ['youth'] });
        expect(await getUnreleasedScope('argos')).toEqual({ all: false, bodyIds: [] });
    });

    it('gives roles on their body only', async () => {
        expect(await getRoleLimitForCity('athens')).toEqual(new Set(['youth']));
        expect(await getRoleLimitForCity('argos')).toEqual(new Set());
    });
});

describe('a city admin', () => {
    beforeEach(() => signIn({ administers: [{ cityId: 'athens' }] }));

    it('passes the meeting and body scopes of their city', async () => {
        expect(await isUserAuthorizedToEdit({ cityId: 'athens', councilMeetingId: 'ym1' })).toBe(true);
        expect(await isUserAuthorizedToEdit({ cityId: 'athens', administrativeBodyId: 'culture' })).toBe(true);
    });

    it('does not pass for a body of another city named with their city', async () => {
        expect(await isUserAuthorizedToEdit({ cityId: 'athens', administrativeBodyId: 'argosYouth' })).toBe(false);
    });

    it('sees every unreleased meeting and gives any role', async () => {
        expect(await getUnreleasedScope('athens')).toEqual({ all: true });
        expect(await getRoleLimitForCity('athens')).toBeNull();
    });
});

describe('a reader', () => {
    it('sees no unreleased meeting and gives no role', async () => {
        signIn({ administers: [] });
        expect(await getUnreleasedScope('athens')).toEqual({ all: false, bodyIds: [] });
        expect(await getRoleLimitForCity('athens')).toEqual(new Set());

        signIn(null);
        expect(await getUnreleasedScope('athens')).toEqual({ all: false, bodyIds: [] });
        expect(await isUserAuthorizedToEdit({ cityId: 'athens', councilMeetingId: 'ym1' })).toBe(false);
    });
});

describe('the scope shapes', () => {
    it('rejects a meeting or a body without a city', async () => {
        signIn({ isSuperAdmin: true, administers: [] });
        await expect(isUserAuthorizedToEdit({ councilMeetingId: 'ym1' })).rejects.toThrow();
        await expect(isUserAuthorizedToEdit({ administrativeBodyId: 'youth' })).rejects.toThrow();
        await expect(isUserAuthorizedToEdit({ cityId: 'athens', councilMeetingId: 'ym1', administrativeBodyId: 'youth' })).rejects.toThrow();
    });
});

describe('personIsOwnedByBodyAdmin', () => {
    const held = new Set(['youth']);
    it('needs at least one role, each on a held body', () => {
        expect(personIsOwnedByBodyAdmin([], held)).toBe(false);
        expect(personIsOwnedByBodyAdmin([{ administrativeBodyId: 'youth' }], held)).toBe(true);
        expect(personIsOwnedByBodyAdmin([{ administrativeBodyId: 'youth' }, { administrativeBodyId: undefined }], held)).toBe(false);
    });
});

describe('an anonymous caller', () => {
    beforeEach(() => signIn(null));

    // createPerson ("use server") has no other gate than this limit.
    it('gives no role', async () => {
        expect(await getRoleLimitForCity('athens')).toEqual(new Set());
    });

    it('passes no scope', async () => {
        expect(await isUserAuthorizedToEdit({ cityId: 'athens' })).toBe(false);
        expect(await isUserAuthorizedToEdit({ cityId: 'athens', administrativeBodyId: 'youth' })).toBe(false);
        mockPersonFindUnique.mockResolvedValue({ cityId: 'athens', roles: [{ administrativeBodyId: 'youth' }] });
        expect(await isUserAuthorizedToEdit({ personId: 'p1' })).toBe(false);
    });

    it('is refused with a 401 UnauthorizedError by withUserAuthorizedToEdit', async () => {
        const error = await withUserAuthorizedToEdit({ cityId: 'athens' }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(UnauthorizedError);
        expect((error as UnauthorizedError).statusCode).toBe(401);
    });
});

describe('a body admin and the other shapes', () => {
    beforeEach(() => signIn({ administers: [{ administrativeBodyId: 'youth' }] }));

    it('does not pass a party scope', async () => {
        mockPartyFindUnique.mockResolvedValue({ cityId: 'athens' });
        expect(await isUserAuthorizedToEdit({ partyId: 'democrats' })).toBe(false);
    });

    it('does not own a person of another city whose roles name their body id', async () => {
        mockPersonFindUnique.mockResolvedValue({ cityId: 'argos', roles: [{ administrativeBodyId: 'youth' }] });
        expect(await isUserAuthorizedToEdit({ personId: 'p1' })).toBe(false);
    });

    it('is refused with a 403 ForbiddenError, not a plain Error', async () => {
        const error = await withUserAuthorizedToEdit({ cityId: 'athens' }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ForbiddenError);
        expect((error as ForbiddenError).statusCode).toBe(403);
    });
});

describe('a party admin and a person admin', () => {
    it.each([[{ partyId: 'democrats' }], [{ personId: 'p9' }]])('do not pass the meeting scope of a meeting with no body (%o)', async (row) => {
        signIn({ administers: [row] });
        expect(await isUserAuthorizedToEdit({ cityId: 'athens', councilMeetingId: 'council1' })).toBe(false);
    });
});

describe('a city admin of another city', () => {
    beforeEach(() => signIn({ administers: [{ cityId: 'argos' }] }));

    it('passes nothing in athens', async () => {
        expect(await isUserAuthorizedToEdit({ cityId: 'athens', councilMeetingId: 'ym1' })).toBe(false);
        expect(await isUserAuthorizedToEdit({ cityId: 'athens', administrativeBodyId: 'youth' })).toBe(false);
        expect(await getRoleLimitForCity('athens')).toEqual(new Set());
    });
});

describe('a superadmin', () => {
    it('passes every shape, the bare one included', async () => {
        signIn({ isSuperAdmin: true, administers: [] });
        expect(await isUserAuthorizedToEdit({})).toBe(true);
        expect(await isUserAuthorizedToEdit({ cityId: 'athens', councilMeetingId: 'cm1' })).toBe(true);
        expect(await getRoleLimitForCity('athens')).toBeNull();
        expect(await getAdminRealms()).toBeNull();
    });
});

describe('a realm admin', () => {
    // athens and argos are Greek; lyon is French.
    const REALM_OF: Record<string, Realm> = { athens: 'greece', argos: 'greece', lyon: 'france' };
    beforeEach(() => {
        mockCityFindUnique.mockImplementation(({ where }: { where: { id: string } }) =>
            Promise.resolve(where.id in REALM_OF ? { realm: REALM_OF[where.id] } : null));
    });

    it('passes the realm, and every city, body and meeting of it', async () => {
        signIn({ administers: [{ realm: 'greece' }] });
        expect(await isUserAuthorizedToEdit({ realm: 'greece' })).toBe(true);
        expect(await isUserAuthorizedToEdit({ cityId: 'athens' })).toBe(true);
        expect(await isUserAuthorizedToEdit({ cityId: 'athens', administrativeBodyId: 'youth' })).toBe(true);
        expect(await isUserAuthorizedToEdit({ cityId: 'argos', councilMeetingId: 'council1' })).toBe(true);
        expect(await getUnreleasedScope('athens')).toEqual({ all: true });
        expect(await getRoleLimitForCity('athens')).toBeNull();
        expect(await getAdminRealms()).toEqual(['greece']);
    });

    it('passes nothing outside the realm, the bare scope included', async () => {
        signIn({ administers: [{ realm: 'france' }] });
        expect(await isUserAuthorizedToEdit({})).toBe(false);
        expect(await isUserAuthorizedToEdit({ realm: 'greece' })).toBe(false);
        expect(await isUserAuthorizedToEdit({ cityId: 'athens' })).toBe(false);
        expect(await isUserAuthorizedToEdit({ cityId: 'lyon' })).toBe(true);
        expect(await getUnreleasedScope('athens')).toEqual({ all: false, bodyIds: [] });
    });

    it('is a realm of the admin role only, and the realms are listed once', async () => {
        signIn({ administers: [{ realm: 'greece', role: 'viewer' }, { realm: 'france' }, { realm: 'france' }] });
        expect(await getAdminRealms()).toEqual(['france']);
        expect(await isUserAuthorizedToEdit({ cityId: 'athens' })).toBe(false);
    });

    it('is refused as a realm admin when the grants name no realm', async () => {
        signIn({ administers: [{ cityId: 'athens' }] });
        await expect(getAdminRealms()).rejects.toThrow(ForbiddenError);
        signIn(null);
        await expect(getAdminRealms()).rejects.toThrow(UnauthorizedError);
    });
});


describe('bulk utterance deletion meeting authorization', () => {
    const utterance = (id: string, meetingId: string) => ({
        id, speakerSegmentId: `segment-${id}`, speakerSegment: { cityId: 'athens', meetingId },
    });

    beforeEach(() => {
        signIn({ administers: [{ administrativeBodyId: 'youth' }] });
        mockDeleteMany.mockResolvedValue({ count: 3 });
        mockTransaction.mockImplementation(async (run: (tx: unknown) => Promise<void>) => run({
            utterance: { deleteMany: mockDeleteMany, findMany: jest.fn().mockResolvedValue([]) },
        }));
    });

    it('checks every distinct meeting scope and accepts the body admin before deleting', async () => {
        mockUtteranceFindMany.mockResolvedValue([
            utterance('u1', 'ym1'), utterance('u2', 'ym1'), utterance('u3', 'ym2'),
        ]);
        await deleteUtterances(['u1', 'u2', 'u3']);
        expect(mockMeetingFindUnique.mock.calls.map(([query]) => query.where.cityId_id))
            .toEqual([{ cityId: 'athens', id: 'ym1' }, { cityId: 'athens', id: 'ym2' }]);
        expect(mockTransaction).toHaveBeenCalledTimes(1);
        expect(mockDeleteMany).toHaveBeenCalledWith({ where: { id: { in: ['u1', 'u2', 'u3'] } } });
    });

    it('refuses a mixed authorized and unauthorized meeting batch before any transaction', async () => {
        mockUtteranceFindMany.mockResolvedValue([utterance('u1', 'ym1'), utterance('u2', 'cm1')]);
        await expect(deleteUtterances(['u1', 'u2'])).rejects.toBeInstanceOf(ForbiddenError);
        expect(mockTransaction).not.toHaveBeenCalled();
        expect(mockDeleteMany).not.toHaveBeenCalled();
    });

    it('refuses more than 500 ids before it reads any utterance', async () => {
        const ids = Array.from({ length: 501 }, (_, i) => `u${i}`);
        await expect(deleteUtterances(ids)).rejects.toBeInstanceOf(BadRequestError);
        expect(mockUtteranceFindMany).not.toHaveBeenCalled();
        expect(mockTransaction).not.toHaveBeenCalled();
    });
});

describe('find and replace meeting authorization', () => {
    beforeEach(() => {
        signIn({ administers: [{ administrativeBodyId: 'youth' }] });
        mockUtteranceFindMany.mockResolvedValue([]);
    });

    it('lets a body admin replace within their meeting', async () => {
        await expect(replaceAllInUtterances('athens', 'ym1', 'before', 'after', true))
            .resolves.toEqual({ utteranceCount: 0, occurrenceCount: 0, updated: [] });
        expect(mockUtteranceFindMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ speakerSegment: { cityId: 'athens', meetingId: 'ym1' } }),
        }));
    });

    it('refuses another body meeting before reading or changing utterances', async () => {
        await expect(replaceAllInUtterances('athens', 'cm1', 'before', 'after', true))
            .rejects.toBeInstanceOf(ForbiddenError);
        expect(mockUtteranceFindMany).not.toHaveBeenCalled();
    });
});

describe('rightsFor', () => {
    it('lists the rights of the role on a meeting of the held body and nothing elsewhere', async () => {
        signIn({ administers: [{ role: 'records', administrativeBodyId: 'youth' }] });
        expect(await rightsFor({ cityId: 'athens', councilMeetingId: 'ym1' })).toEqual([...ROLE_RIGHTS.records]);
        expect(await rightsFor({ cityId: 'athens', councilMeetingId: 'cm1' })).toEqual([]);
        expect(await rightsFor({ cityId: 'athens' })).toEqual([]);
    });

    it('lists every right for a superadmin and none for a signed-out viewer', async () => {
        signIn({ isSuperAdmin: true, administers: [] });
        expect(await rightsFor({ cityId: 'argos' })).toEqual([...RIGHTS]);
        signIn(null);
        expect(await rightsFor({ cityId: 'athens', councilMeetingId: 'ym1' })).toEqual([]);
    });

    it('lists nothing for a meeting that does not exist', async () => {
        signIn({ administers: [{ cityId: 'athens' }] });
        expect(await rightsFor({ cityId: 'athens', councilMeetingId: 'nope' })).toEqual([]);
    });
});
