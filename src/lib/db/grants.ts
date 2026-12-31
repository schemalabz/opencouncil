import "server-only";
import { Prisma, type GrantRole, type Realm } from "@prisma/client";
import prisma from "./prisma";
import { getCurrentUser } from "@/lib/auth";
import { BadRequestError, ForbiddenError, NotFoundError, notAuthorizedError } from "@/lib/api/errors";
import { sendInviteEmail } from "@/lib/auth/invite";
import { isMachineAccountAddress } from "@/lib/auth/machineAccounts";
import { activeGrantWhere } from "@/lib/auth/grants.server";
import { acceptedAtFor, countedGrantWhere, lockAccountGrants } from "@/lib/db/grantLifecycle";
import { namedScope, scopeLabel } from "@/lib/auth/grantScope";
import { actorOf, adminRealms, canGrant, GRANT_ROLE_SCOPE_ERROR, grantStatus, reachOf, resolve, roleWorksOnPartyOrPerson, type Actor, type GrantStatus, type Target } from "@/lib/auth/rights";
import { normalizeEmail } from "@/lib/personJoin/email";
import { ALL_REALMS } from "@/lib/realm";
import { peopleOnly } from "@/lib/db/types";
import { lockKey } from "@/lib/db/advisoryLock";
import type { GrantErrorCode } from "@/lib/zod-schemas/user";

/**
 * The grants of a realm, a city and what hangs off it (#875): who holds a
 * role where, who may give one, and who may take one back. The rules of the
 * body admins (#828) hold at every scope: a cap per scope, no machine
 * address, and the last admin of a scope goes only by the hand of an admin
 * above it. A revoke keeps the row (grantStatus reads it as revoked).
 *
 * Every function checks the viewer itself: the route gates only the list of
 * whole realms. src/lib/auth/rights.ts answers who may give a grant at a
 * target.
 */

export type GrantScope =
    | { realm: Realm }
    | { cityId: string }
    | { administrativeBodyId: string }
    | { partyId: string }
    | { personId: string };

export const grantRowSelect = {
    id: true,
    role: true,
    realm: true,
    cityId: true,
    partyId: true,
    personId: true,
    administrativeBodyId: true,
    claimedAt: true,
    acceptedAt: true,
    revokedAt: true,
    createdAt: true,
    user: { select: { id: true, email: true, name: true, isMachine: true } },
    grantedBy: { select: { id: true, name: true, email: true } },
    revokedBy: { select: { id: true, name: true } },
    city: { select: { id: true, name: true } },
    administrativeBody: { select: { id: true, name: true, cityId: true, city: { select: { name: true } } } },
    party: { select: { id: true, name: true, cityId: true, city: { select: { name: true } } } },
    person: { select: { id: true, name: true, cityId: true, city: { select: { name: true } } } },
} satisfies Prisma.AdministersSelect;

type GrantRowData = Prisma.AdministersGetPayload<{ select: typeof grantRowSelect }>;

export type GrantRow = GrantRowData & { status: GrantStatus };
/** `inviteEmailSent` says whether the invite (a pending row) or the notice (an active row) went out. */
export type InvitedGrant = GrantRow & { inviteEmailSent: boolean };

/**
 * The scopes a viewer may invite on. The admin page lists the realms, and
 * the cities and bodies of those realms; the Team tab of a city lists that
 * city (when the viewer administers it), its bodies and its parties.
 */
export type GrantScopes = {
    realms: Realm[];
    cities: { id: string; name: string; realm: Realm }[];
    bodies: { id: string; name: string; cityId: string }[];
    parties: { id: string; name: string; cityId: string }[];
};

/**
 * How many people may hold a grant on one scope. Each invite of an unknown
 * email creates an account and sends an email, so an admin cannot fan that
 * out.
 */
export const MAX_GRANTS_PER_SCOPE = 20;

const refuse = (code: GrantErrorCode): BadRequestError => new BadRequestError(code);

const withStatus = (row: GrantRowData): GrantRow => ({ ...row, status: grantStatus(row) });

type Viewer = NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>;

async function requireViewer(): Promise<{ viewer: Viewer; actor: Actor }> {
    const viewer = await getCurrentUser();
    if (!viewer) throw notAuthorizedError(false);
    return { viewer, actor: actorOf(viewer) };
}

/** The one scope of a row, as the columns name it. */
function scopeOfRow(row: Pick<GrantRowData, 'realm' | 'cityId' | 'partyId' | 'personId' | 'administrativeBodyId'>): GrantScope {
    if (row.realm) return { realm: row.realm };
    if (row.cityId) return { cityId: row.cityId };
    if (row.administrativeBodyId) return { administrativeBodyId: row.administrativeBodyId };
    if (row.partyId) return { partyId: row.partyId };
    if (row.personId) return { personId: row.personId };
    throw new Error('A grant row names no scope');
}

const lockOf = (scope: GrantScope): string => `grant:${Object.entries(scope).map(([key, value]) => `${key}:${value}`).join(':')}`;

/**
 * The scope as a target, with the realm of its city: a realm admin resolves
 * against it. Throws when the entity does not exist.
 */
async function targetOf(scope: GrantScope): Promise<Target> {
    if ('realm' in scope) return { level: 'realm', realm: scope.realm };
    if ('cityId' in scope) {
        const city = await prisma.city.findUnique({ where: { id: scope.cityId }, select: { realm: true } });
        if (!city) throw new NotFoundError('City not found');
        return { level: 'city', realm: city.realm, cityId: scope.cityId };
    }
    const cityWithRealm = { select: { cityId: true, city: { select: { realm: true } } } } as const;
    if ('administrativeBodyId' in scope) {
        const body = await prisma.administrativeBody.findUnique({ where: { id: scope.administrativeBodyId }, ...cityWithRealm });
        if (!body) throw new NotFoundError('Administrative body not found');
        return { level: 'body', realm: body.city.realm, cityId: body.cityId, bodyId: scope.administrativeBodyId };
    }
    if ('partyId' in scope) {
        const party = await prisma.party.findUnique({ where: { id: scope.partyId }, ...cityWithRealm });
        if (!party) throw new NotFoundError('Party not found');
        return { level: 'party', realm: party.city.realm, cityId: party.cityId, partyId: scope.partyId };
    }
    const person = await prisma.person.findUnique({
        where: { id: scope.personId },
        select: { cityId: true, city: { select: { realm: true } }, roles: { select: { administrativeBodyId: true } } },
    });
    if (!person) throw new NotFoundError('Person not found');
    return {
        level: 'person',
        realm: person.city.realm,
        cityId: person.cityId,
        personId: scope.personId,
        roleBodyIds: person.roles.map((role) => role.administrativeBodyId),
    };
}

/** The scope above the target: the city of a body, a party or a person; the realm of a city; the global scope of a realm. */
function parentOf(target: Target): Target {
    switch (target.level) {
        case 'global':
        case 'realm':
            return { level: 'global' };
        case 'city':
            return target.realm ? { level: 'realm', realm: target.realm } : { level: 'global' };
        default:
            return { level: 'city', realm: target.realm, cityId: target.cityId };
    }
}

/** Whether the viewer may read the grants on every realm of the filter. */
function mayListRealms(actor: Actor, realms: Realm[] | null): boolean {
    if (actor.isSuperAdmin) return true;
    if (realms === null) return false;
    const held = new Set(adminRealms(actor));
    return realms.length > 0 && realms.every((realm) => held.has(realm));
}

/** The rows whose scope is in the realms: the realm itself, its cities, and what hangs off them. */
function inRealms(realms: Realm[]): Prisma.AdministersWhereInput {
    const city = { realm: { in: realms } };
    return {
        OR: [
            { realm: { in: realms } },
            { city },
            { administrativeBody: { city } },
            { party: { city } },
            { person: { city } },
        ],
    };
}

/** The rows whose scope is the city, or a body, a party or a person of it. */
function inCity(cityId: string): Prisma.AdministersWhereInput {
    return {
        OR: [
            { cityId },
            { administrativeBody: { cityId } },
            { party: { cityId } },
            { person: { cityId } },
        ],
    };
}

/**
 * The grants in the viewer's reach: everything for a superadmin (`realms`
 * null), else the realms named, each of which the viewer must administer.
 * `cityId` narrows to one city, and opens the list to an admin of that city
 * or of one of its bodies; a body admin sees the rows of the bodies held.
 * Active rows first, then the revoked ones when asked, newest first. People
 * only: a machine account's grants change on the machine accounts page.
 */
export async function listGrants(filter: { realms: Realm[] | null; cityId?: string; includeRevoked?: boolean }): Promise<GrantRow[]> {
    const { actor } = await requireViewer();
    const { realms, cityId, includeRevoked = false } = filter;

    let scopeWhere: Prisma.AdministersWhereInput = {};
    if (cityId) {
        scopeWhere = await cityGrantsWhere(actor, cityId);
    } else if (!mayListRealms(actor, realms)) {
        throw new ForbiddenError();
    }

    const rows = await prisma.administers.findMany({
        where: {
            AND: [
                { user: peopleOnly },
                includeRevoked ? {} : { revokedAt: null },
                realms === null ? {} : inRealms(realms),
                scopeWhere,
            ],
        },
        select: grantRowSelect,
        orderBy: { createdAt: 'desc' },
    });
    const live = rows.filter((row) => !row.revokedAt);
    const revoked = rows.filter((row) => row.revokedAt);
    return [...live, ...revoked].map(withStatus);
}

/**
 * What the viewer sees of a city's grants: the whole city for its admin,
 * the bodies held for a body admin. Throws for anyone else.
 */
async function cityGrantsWhere(actor: Actor, cityId: string): Promise<Prisma.AdministersWhereInput> {
    if (resolve(actor, 'admin', await targetOf({ cityId }))) return inCity(cityId);
    const bodyIds = heldBodyIdsIn(actor, cityId);
    if (bodyIds.length === 0) throw new ForbiddenError();
    return { administrativeBodyId: { in: bodyIds } };
}

/** The bodies of the city whose admin right the viewer holds directly. */
function heldBodyIdsIn(actor: Actor, cityId: string): string[] {
    const { bodies } = reachOf(actor, 'admin');
    return [...bodies].filter(([, bodyCityId]) => bodyCityId === cityId).map(([bodyId]) => bodyId);
}

/** The scopes the viewer may pick in the invite dialog of the admin page. */
export async function listGrantScopes(realms: Realm[] | null): Promise<GrantScopes> {
    const { actor } = await requireViewer();
    if (!mayListRealms(actor, realms)) throw new ForbiddenError();

    const cityWhere = realms === null ? {} : { realm: { in: realms } };
    const byName = { name: 'asc' } as const;
    const [cities, bodies] = await Promise.all([
        prisma.city.findMany({ where: cityWhere, select: { id: true, name: true, realm: true }, orderBy: byName }),
        prisma.administrativeBody.findMany({ where: { city: cityWhere }, select: { id: true, name: true, cityId: true }, orderBy: byName }),
    ]);
    return { realms: realms ?? ALL_REALMS, cities, bodies, parties: [] };
}

/**
 * The scopes the viewer may pick on the Team tab of a city: the city, its
 * bodies and its parties for a city admin; the bodies held for a body admin.
 * No people: a grant on a person is a superadmin's to give (see canGrant).
 */
export async function listCityGrantScopes(cityId: string): Promise<GrantScopes> {
    const { actor } = await requireViewer();
    const byName = { name: 'asc' } as const;
    const city = await prisma.city.findUnique({ where: { id: cityId }, select: { id: true, name: true, realm: true } });
    if (!city) throw new NotFoundError('City not found');

    if (!resolve(actor, 'admin', { level: 'city', realm: city.realm, cityId })) {
        const bodyIds = heldBodyIdsIn(actor, cityId);
        if (bodyIds.length === 0) throw new ForbiddenError();
        const bodies = await prisma.administrativeBody.findMany({ where: { id: { in: bodyIds } }, select: { id: true, name: true, cityId: true }, orderBy: byName });
        return { realms: [], cities: [], bodies, parties: [] };
    }
    const [bodies, parties] = await Promise.all([
        prisma.administrativeBody.findMany({ where: { cityId }, select: { id: true, name: true, cityId: true }, orderBy: byName }),
        prisma.party.findMany({ where: { cityId }, select: { id: true, name: true, cityId: true }, orderBy: byName }),
    ]);
    return { realms: [], cities: [city], bodies, parties };
}

/**
 * Whether the account may take a place on the scope, under the lock of the
 * scope. The cap counts people, not rows: a second role of a holder is
 * free. An open invite holds its place; an expired one does not, so its
 * resend needs a free place like a new invite.
 */
async function hasPlaceFor(tx: Prisma.TransactionClient, scope: GrantScope, userId: string | null, now: Date): Promise<boolean> {
    const holders = await tx.administers.findMany({
        where: { ...scope, ...countedGrantWhere(now), user: peopleOnly },
        select: { userId: true },
        distinct: ['userId'],
    });
    return holders.some((holder) => holder.userId === userId) || holders.length < MAX_GRANTS_PER_SCOPE;
}

/**
 * Give an account a role on a scope. An account that signed in before holds
 * the row at once and gets a notice; any other (a new email, or an account
 * that never signed in) gets a pending row and an invite, and the row takes
 * effect when the person signs in (acceptPendingGrants). A pending or
 * expired row on the same role and scope is renewed in place, with a fresh
 * clock: that is what a resend does, and it leaves no withdrawal in the
 * history.
 */
type InviteGrantInput = {
    email: string;
    name?: string | null;
    role: GrantRole;
    scope: GrantScope;
    /** Internal only. A resend may renew a legacy role on a party or person. */
    allowLegacyResend?: boolean;
    /** Internal only. Prevents a concurrent revoke from turning a resend into a new grant. */
    expectedGrantId?: string;
};

export async function inviteGrant(input: InviteGrantInput): Promise<InvitedGrant> {
    const { viewer, actor } = await requireViewer();
    const { role, scope } = input;
    const target = await targetOf(scope);
    if (!canGrant(actor, target)) throw new ForbiddenError();
    if (('partyId' in scope || 'personId' in scope) && !roleWorksOnPartyOrPerson(role) && !input.allowLegacyResend) {
        throw new BadRequestError(GRANT_ROLE_SCOPE_ERROR);
    }

    const email = normalizeEmail(input.email);
    if (!email) throw new BadRequestError('Email cannot be empty');
    // Only a superadmin gives a machine account rights.
    if (isMachineAccountAddress(email)) throw refuse('machine-address');
    const name = input.name?.trim() || null;

    // One transaction per invite, holding a lock on the scope: the count, the
    // account and the row are read and written under the same lock, so
    // concurrent invites to one scope run one after the other and the cap
    // holds. An advisory lock, not a row lock: a realm has no row to lock.
    const grant = () => prisma.$transaction(async (tx) => {
        await lockKey(tx, lockOf(scope));
        const now = new Date();
        const existing = await tx.user.findUnique({ where: { email }, select: { id: true } });
        // A sign-in that takes the pending rows up must not fall between the
        // read of the account (acceptedAtFor) and the write of the row.
        if (existing) await lockAccountGrants(tx, existing.id);
        const open = existing
            ? await tx.administers.findFirst({ where: { userId: existing.id, role, ...scope, revokedAt: null }, select: { id: true, acceptedAt: true } })
            : null;
        if (input.expectedGrantId && open?.id !== input.expectedGrantId) throw new NotFoundError('Grant not found');
        if (open?.acceptedAt) throw refuse('duplicate');
        if (!await hasPlaceFor(tx, scope, existing?.id ?? null, now)) throw refuse('cap');
        const acceptedAt = existing ? await acceptedAtFor(tx, existing.id, now) : null;
        if (open) {
            // An account that signed in after an invite expired takes the role now.
            return tx.administers.update({
                where: { id: open.id },
                data: { createdAt: now, grantedById: viewer.id, acceptedAt },
                select: grantRowSelect,
            });
        }
        const user = existing ?? await tx.user.create({ data: { email, name }, select: { id: true } });
        return tx.administers.create({
            data: { role, ...scope, userId: user.id, grantedById: viewer.id, acceptedAt },
            select: grantRowSelect,
        });
    });

    // The lock serializes invites to one scope only. The same new email invited
    // to two scopes at once fails one account create on the unique email,
    // which aborts that transaction; run it again, and it finds the account.
    const row = await grant().catch((error: unknown) => {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
        return grant();
    });

    const named = namedScope(row);
    const inviteEmailSent = await sendInviteEmail({
        email,
        name: row.user.name,
        realm: target.level === 'global' ? null : target.realm ?? null,
        invitedBy: viewer.name || viewer.email,
        grant: { role, scopeName: scopeLabel(named), path: named.path },
        pending: row.acceptedAt === null,
    });

    return { ...withStatus(row), inviteEmailSent };
}

/** Renew one visible, unclaimed invite without changing its legacy role. */
export async function resendGrant(grantId: string): Promise<InvitedGrant> {
    const row = await prisma.administers.findUnique({
        where: { id: grantId },
        select: {
            id: true, role: true, realm: true, cityId: true, partyId: true, personId: true, administrativeBodyId: true,
            claimedAt: true, acceptedAt: true, revokedAt: true,
            user: { select: { email: true, name: true, isMachine: true } },
        },
    });
    if (!row || row.revokedAt || row.claimedAt || row.acceptedAt || row.user.isMachine) throw new NotFoundError('Grant not found');

    const scope = scopeOfRow(row);
    return inviteGrant({
        email: row.user.email,
        name: row.user.name,
        role: row.role,
        scope,
        allowLegacyResend: true,
        expectedGrantId: row.id,
    });
}

/**
 * The resend of the users page: open every pending invite of the account
 * again, for another PENDING_GRANT_DAYS, as inviteGrant renews one. An
 * expired invite gave its place up, so it opens again only where its scope
 * has a free place; the others stay expired. Superadmin only. Returns how
 * many rows wait for a first sign-in, and how many the account took at once
 * because it signed in before.
 */
export async function renewInvites(userId: string): Promise<{ waiting: number; accepted: number }> {
    const { viewer } = await requireViewer();
    if (!viewer.isSuperAdmin) throw new ForbiddenError();

    return prisma.$transaction(async (tx) => {
        const rows = await tx.administers.findMany({
            where: { userId, acceptedAt: null, revokedAt: null },
            select: { id: true, realm: true, cityId: true, partyId: true, personId: true, administrativeBodyId: true },
        });
        // The locks of the scopes in one fixed order, then the lock of the
        // account, as inviteGrant takes them: no two transactions wait on
        // each other.
        const scopeKeys = [...new Set(rows.map((row) => lockOf(scopeOfRow(row))))].sort();
        for (const key of scopeKeys) await lockKey(tx, key);
        await lockAccountGrants(tx, userId);

        const now = new Date();
        // An account that signed in after an invite expired takes the role
        // now, as in inviteGrant: no later sign-in of a live session does it.
        const acceptedAt = await acceptedAtFor(tx, userId, now);
        let renewed = 0;
        for (const row of rows) {
            if (!await hasPlaceFor(tx, scopeOfRow(row), userId, now)) continue;
            // The rows were read before the locks: one revoked meanwhile stays revoked.
            const { count } = await tx.administers.updateMany({
                where: { id: row.id, acceptedAt: null, revokedAt: null },
                data: { createdAt: now, grantedById: viewer.id, acceptedAt },
            });
            renewed += count;
        }
        return acceptedAt ? { waiting: 0, accepted: renewed } : { waiting: renewed, accepted: 0 };
    });
}

/**
 * Take a grant back. The row stays, marked revoked, and the account keeps
 * whatever else it holds. A claimed row (the person's own account, see
 * claimPerson) is a superadmin's to remove, on the users page. The last
 * active admin of a scope goes only by an admin of the scope above: a body
 * admin cannot lock the body's own door.
 */
export async function revokeGrant(grantId: string): Promise<void> {
    const { viewer, actor } = await requireViewer();
    const row = await prisma.administers.findUnique({
        where: { id: grantId },
        select: {
            id: true, role: true, realm: true, cityId: true, partyId: true, personId: true, administrativeBodyId: true,
            claimedAt: true, revokedAt: true, userId: true, user: { select: { isMachine: true } },
        },
    });
    if (!row || row.revokedAt || row.user.isMachine) throw new NotFoundError('Grant not found');

    const scope = scopeOfRow(row);
    const target = await targetOf(scope);
    if (!canGrant(actor, target)) throw new ForbiddenError();
    if (row.claimedAt) throw refuse('claimed');
    const fromAbove = resolve(actor, 'admin', parentOf(target));

    await prisma.$transaction(async (tx) => {
        // The same lock as the invite: two admins who revoke each other at
        // once must not both count two admins and leave none.
        await lockKey(tx, lockOf(scope));
        // The sign-in of the holder takes the lock of the account only. Read
        // the acceptance under both locks: an invite taken up a moment ago is
        // an active admin, and can be the last one.
        await lockAccountGrants(tx, row.userId);
        const current = await tx.administers.findUnique({
            where: { id: row.id },
            select: { createdAt: true, acceptedAt: true, revokedAt: true },
        });
        if (current && row.role === 'admin' && grantStatus(current) === 'active' && !fromAbove) {
            const others = await tx.administers.count({
                where: { ...scope, ...activeGrantWhere, role: 'admin', id: { not: row.id }, user: peopleOnly },
            });
            if (others === 0) throw refuse('last-admin');
        }
        // The row was read before the lock: a second revoke of the same row
        // finds it revoked here. claimPerson does not take this lock, so a
        // claim of the row meanwhile shows up here too.
        const { count } = await tx.administers.updateMany({
            where: { id: row.id, revokedAt: null, claimedAt: null },
            data: { revokedAt: new Date(), revokedById: viewer.id },
        });
        if (count === 0) {
            const now = await tx.administers.findUnique({ where: { id: row.id }, select: { claimedAt: true, revokedAt: true } });
            if (now?.claimedAt && !now.revokedAt) throw refuse('claimed');
            throw new NotFoundError('Grant not found');
        }
    });
}
