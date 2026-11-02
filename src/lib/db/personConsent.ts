import "server-only";
import { Prisma, VoicePrintConsentSource } from "@prisma/client";
import prisma from "@/lib/db/prisma";
import { serializableOnce } from "@/lib/db/serializable";
import { getCurrentUser, hasRight } from "@/lib/auth";
import { activeGrantWhere } from "@/lib/auth/grants.server";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError, UnauthorizedError } from "@/lib/api/errors";
import { openPeriodWhere } from "@/lib/db/voicePrintConsentRule";
import { deleteVoiceDataWithoutConsent } from "@/lib/db/voiceprintsDelete";
import { youthCouncilOnly } from "@/lib/utils/youthCouncil";

const openPeriod = (personId: string) => ({ personId, ...openPeriodWhere });
const openPeriodSelect = { id: true, source: true, givenAt: true } satisfies Prisma.VoicePrintConsentSelect;
type OpenPeriod = Prisma.VoicePrintConsentGetPayload<{ select: typeof openPeriodSelect }>;

/**
 * Both writers go through `serializableOnce`, so a grant and a withdrawal in
 * flight together cannot both commit; the one that commits last is the state
 * recorded. Only a grant creates a row, so a conflict on the open-period
 * index means that a concurrent grant opened the period: a consent is in
 * force, as asked.
 */
const writeConsent = (work: (tx: Prisma.TransactionClient) => Promise<void>) => serializableOnce(work, () => undefined);

/**
 * A superadmin's grant must end with a recorded period, whatever it races
 * with: a conflict means that a concurrent grant opened a period first, so
 * one more run sees that period and replaces it. A second conflict is
 * refused, and the dialog asks for a retry.
 */
const writeRecordedConsent = (work: (tx: Prisma.TransactionClient) => Promise<void>) =>
    serializableOnce(work, () => serializableOnce(work, () => {
        throw new ConflictError("A concurrent consent change won twice; try again");
    }));

/**
 * Close a period, never before it started. The grant and the withdrawal can
 * run on two instances, and the check constraint refuses a withdrawal time
 * before the grant time: a clock that is behind must not block a withdrawal.
 */
const closePeriod = (tx: Prisma.TransactionClient, period: OpenPeriod) =>
    tx.voicePrintConsent.update({
        where: { id: period.id },
        data: { withdrawnAt: new Date(Math.max(Date.now(), period.givenAt.getTime())) },
    });

/**
 * Set a person's voiceprint consent from the profile of an account that
 * administers the person: the person's own account, by a QR claim, or an
 * account a superadmin gave the person to. The consent is the person's, not
 * the account's, so every such account sees and changes the same state.
 *
 * Not `withUserAuthorizedToEdit`: that would let a superadmin, or a city
 * admin, tick the box for a person they were never given. The caller must
 * hold an Administers row for the person.
 *
 * A consent is a period. A tick opens one, under this account, and a tick
 * on an open period keeps it, so the original time stands. A withdrawal
 * closes the open period and deletes no period, so we can still show that
 * consent was in force while a voiceprint was processed; the person's
 * voiceprints and clips are deleted (see deleteVoiceDataWithoutConsent).
 *
 * A period that a superadmin recorded is not the account's to close: the
 * person revokes it by email. A tick on it changes nothing.
 */
export async function setVoicePrintConsent(personId: string, consent: boolean): Promise<void> {
    // A server action has no runtime types: a stale client once sent undefined.
    if (typeof consent !== "boolean") throw new BadRequestError("consent must be a boolean");
    const user = await getCurrentUser();
    if (!user) throw new UnauthorizedError("Not signed in");
    const refused = () => new ForbiddenError("Only an account that administers the person can set its voiceprint consent");
    if (!user.administers.some((a) => a.personId === personId)) throw refused();

    await writeConsent(async (tx) => {
        // Read inside the write: a permission removed meanwhile refuses it.
        const row = await tx.administers.findFirst({ where: { userId: user.id, personId, ...activeGrantWhere }, select: { id: true, claimedAt: true } });
        if (!row) throw refused();

        const open = await tx.voicePrintConsent.findFirst({ where: openPeriod(personId), select: openPeriodSelect });
        if (open?.source === VoicePrintConsentSource.ADMIN) {
            if (consent) return;
            throw new ForbiddenError("A consent that OpenCouncil recorded is withdrawn by email");
        }
        if (consent) {
            if (open) return;
            // A person whose every role is on a youth council consents from the
            // account that claimed their page (#829): a delegate's tick is not theirs.
            if (!row.claimedAt) {
                const person = await tx.person.findUnique({
                    where: { id: personId },
                    select: { roles: { select: { administrativeBody: { select: { type: true } } } } },
                });
                if (person && youthCouncilOnly(person.roles)) {
                    throw new ForbiddenError("A member of a youth council consents from the account that claimed their page");
                }
            }
            await tx.voicePrintConsent.create({ data: { personId, userId: user.id } });
            return;
        }
        if (open) await closePeriod(tx, open);
    });
    if (!consent) await deleteVoiceDataWithoutConsent({ personId }, `consent of person ${personId} withdrawn`);
}

/**
 * Record, as an admin of the person's city, a consent that the person gave
 * on paper, or withdraw the one in force on the person's request. The
 * person does not need an account. A grant replaces a consent given in the
 * app with the recorded one, so the box locks; a recorded one stays as it
 * is, so the original time stands. A withdrawal closes the open period,
 * whoever opened it, and deletes the person's voiceprints and clips.
 */
export async function recordVoicePrintConsent(personId: string, consent: boolean): Promise<void> {
    if (typeof consent !== "boolean") throw new BadRequestError("consent must be a boolean");
    const user = await getCurrentUser();
    if (!user) throw new UnauthorizedError("Not signed in");
    const person = await prisma.person.findUnique({
        where: { id: personId },
        select: { cityId: true, roles: { select: { administrativeBody: { select: { type: true } } } } },
    });
    if (!person) throw new NotFoundError("Person not found");
    if (!(await hasRight("admin", { cityId: person.cityId }))) {
        throw new ForbiddenError("Only an admin of the city can record a voiceprint consent");
    }

    // A person whose every role is on a youth council consents from their own account (#829).
    // A withdrawal on their request stays open to the admin of the city.
    if (consent && youthCouncilOnly(person.roles)) {
        throw new ForbiddenError("This person consents to a voiceprint from their own account only");
    }

    await writeRecordedConsent(async (tx) => {
        const open = await tx.voicePrintConsent.findFirst({ where: openPeriod(personId), select: openPeriodSelect });
        if (consent) {
            if (open?.source === VoicePrintConsentSource.ADMIN) return;
            if (open) await closePeriod(tx, open);
            await tx.voicePrintConsent.create({ data: { personId, userId: user.id, source: VoicePrintConsentSource.ADMIN } });
            return;
        }
        if (open) await closePeriod(tx, open);
    });
    if (!consent) await deleteVoiceDataWithoutConsent({ personId }, `consent of person ${personId} withdrawn`);
}

/**
 * Close the consent that another account gave in the app, if one is open. A
 * claim calls it: the account that is the person now answers the question
 * itself, and the answer of another account must not stand in for it. A
 * consent that the claiming account gave itself, before the claim, is
 * already the person's own answer and stays, as does a consent recorded on
 * paper. Runs inside the claim's transaction, so it deletes no voiceprint
 * itself: the claim does that once it has committed.
 */
export async function closeAppConsent(tx: Prisma.TransactionClient, personId: string, claimingUserId: string): Promise<void> {
    const open = await tx.voicePrintConsent.findFirst({
        where: { ...openPeriod(personId), source: VoicePrintConsentSource.PERSON, OR: [{ userId: null }, { userId: { not: claimingUserId } }] },
        select: openPeriodSelect,
    });
    if (open) await closePeriod(tx, open);
}

/**
 * The consent in force for each of `personIds`: PERSON for a period that an
 * account of the person opened, ADMIN for a period that a superadmin
 * recorded. A person with no open period has no entry.
 */
export async function getVoicePrintConsents(personIds: string[]): Promise<Map<string, VoicePrintConsentSource>> {
    if (personIds.length === 0) return new Map();
    const rows = await prisma.voicePrintConsent.findMany({
        where: { personId: { in: personIds }, ...openPeriodWhere },
        select: { personId: true, source: true },
    });
    return new Map(rows.map((r) => [r.personId, r.source]));
}

const consentStatusSelect = {
    personId: true,
    userId: true,
    source: true,
    givenAt: true,
    user: { select: { name: true, email: true } },
} satisfies Prisma.VoicePrintConsentSelect;

export type VoicePrintConsentStatus = Prisma.VoicePrintConsentGetPayload<{ select: typeof consentStatusSelect }>;

/**
 * The consent in force for each of `personIds`, with the account that gave
 * it, for the superadmin's people page. A person with no open period has no
 * entry.
 */
export async function getVoicePrintConsentStatuses(personIds: string[]): Promise<Map<string, VoicePrintConsentStatus>> {
    if (personIds.length === 0) return new Map();
    const rows = await prisma.voicePrintConsent.findMany({
        where: { personId: { in: personIds }, ...openPeriodWhere },
        select: consentStatusSelect,
    });
    return new Map(rows.map((r) => [r.personId, r]));
}
