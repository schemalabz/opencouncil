/** @jest-environment node */

/**
 * Every place the minutes print a subject name must print the verbatim agenda
 * title when the subject has one (#616): the section name, the "discussed with"
 * cross-reference, the "discussed elsewhere" back-reference, and the
 * cross-subject markers inside the transcript.
 */

const mockGetCouncilMeetingDirect = jest.fn();
const mockGetSubjectsForMeeting = jest.fn();
const mockGetCity = jest.fn();
const mockUtteranceFindMany = jest.fn();
const mockGetPeopleOfCityForContent = jest.fn(async (): Promise<unknown[]> => []);
const mockGetMeetingAttendance = jest.fn(async (): Promise<unknown[]> => []);
const mockAttendanceEventFindMany = jest.fn(async (): Promise<unknown[]> => []);
const mockGetDecisionReadings = jest.fn(async (): Promise<Map<string, DecisionReading>> => new Map());
const mockGetBodySecretaryName = jest.fn(async (_bodyId: string): Promise<string | null> => null);

jest.mock('@/lib/db/meetings', () => ({ getCouncilMeetingDirect: (...a: unknown[]) => mockGetCouncilMeetingDirect(...a) }));
jest.mock('@/lib/db/subject', () => ({ getSubjectsForMeeting: (...a: unknown[]) => mockGetSubjectsForMeeting(...a) }));
jest.mock('@/lib/db/cities', () => ({ getCity: (...a: unknown[]) => mockGetCity(...a) }));
jest.mock('@/lib/db/decisions', () => ({
    getExtractedDataForMeeting: jest.fn().mockResolvedValue([]),
    getMeetingAttendance: () => mockGetMeetingAttendance(),
}));
jest.mock('@/lib/db/people', () => ({ getPeopleOfCityForContent: () => mockGetPeopleOfCityForContent() }));
jest.mock('@/lib/db/administrativeBodies', () => ({ getBodySecretaryName: (bodyId: string) => mockGetBodySecretaryName(bodyId) }));
// The subject payload carries no stored reading; the minutes load the readings
// on their own, and each test states the ones it needs.
jest.mock('@/lib/db/decisionFacts', () => ({ getDecisionReadingsForMeeting: () => mockGetDecisionReadings() }));

jest.mock('@/lib/sorting/people', () => ({ ...jest.requireActual('@/lib/sorting/people'), getElectedOrderForBody: () => null }));
jest.mock('@/lib/db/prisma', () => ({
    __esModule: true,
    // getMinutesData reads the stored attendance events to print the changes
    // block; only the mayor suite below states any.
    default: {
        utterance: { findMany: (...a: unknown[]) => mockUtteranceFindMany(...a) },
        attendanceEvent: { findMany: () => mockAttendanceEventFindMany() },
    },
}));

import { getMinutesData } from '@/lib/minutes/getMinutesData';
import { buildRollCall, formatRollCallMemberNote } from '@/lib/minutes/builders';
import { MinutesCrossSubjectEntry } from '@/lib/minutes/types';
import type { DecisionReading } from '@/lib/db/decisionFacts';

// The real catalog of the locale the code asks for.
const mockGetTranslations = jest.fn((o: { locale: string; namespace: string }) =>
    jest.requireActual('../../../../tests/helpers/catalog').getTranslationsFromCatalog(o));
jest.mock('next-intl/server', () => ({
    getTranslations: (o: { locale: string; namespace: string }) => mockGetTranslations(o),
}));

const CITY_ID = 'city-1';
const MEETING_ID = 'meeting-1';

function subjectRow(o: {
    id: string;
    name: string;
    agendaItemTitle: string | null;
    agendaItemIndex: number;
    discussedIn?: { id: string; name: string; agendaItemTitle: string | null; agendaItemIndex: number; nonAgendaReason?: string | null };
}) {
    return {
        id: o.id,
        name: o.name,
        agendaItemTitle: o.agendaItemTitle,
        agendaItemIndex: o.agendaItemIndex,
        nonAgendaReason: null,
        withdrawn: false,
        discussedIn: o.discussedIn ? { nonAgendaReason: null, ...o.discussedIn } : null,
        decision: null,
        highlights: [],
        contributions: [],
        location: null,
        topic: null,
    };
}

function utterance(o: { id: string; start: number; end: number; subjectId: string; status?: string }) {
    return {
        id: o.id,
        text: `text ${o.id}`,
        startTimestamp: o.start,
        endTimestamp: o.end,
        discussionSubjectId: o.subjectId,
        discussionStatus: o.status ?? 'DISCUSSED',
        speakerSegment: { speakerTag: { label: 'Ομιλητής', personId: null } },
    };
}

describe('getMinutesData — subject names carry the agenda title', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockGetCity.mockResolvedValue({
            name: 'Χανιά', name_municipality: 'Δήμος Χανίων', timezone: 'Europe/Athens', logoImage: null, language: 'el', authorityType: 'municipality',
        });
        mockGetCouncilMeetingDirect.mockResolvedValue({
            id: MEETING_ID, cityId: CITY_ID, name: 'Συνεδρίαση', dateTime: new Date('2026-03-04T18:00:00Z'),
            administrativeBody: null,
        });
        // s1 has a title, s2 does not, s3 has a title and is discussed with s1.
        mockGetSubjectsForMeeting.mockResolvedValue([
            subjectRow({ id: 's1', name: 'Περίληψη ενός', agendaItemTitle: 'ΤΙΤΛΟΣ ΕΝΑ', agendaItemIndex: 1 }),
            subjectRow({ id: 's2', name: 'Περίληψη δύο', agendaItemTitle: null, agendaItemIndex: 2 }),
            subjectRow({
                id: 's3', name: 'Περίληψη τρία', agendaItemTitle: 'ΤΙΤΛΟΣ ΤΡΙΑ', agendaItemIndex: 3,
                discussedIn: { id: 's1', name: 'Περίληψη ενός', agendaItemTitle: 'ΤΙΤΛΟΣ ΕΝΑ', agendaItemIndex: 1 },
            }),
        ]);
        // u2 sits inside s1's window but is linked to s3 — a cross-subject utterance.
        mockUtteranceFindMany.mockResolvedValue([
            utterance({ id: 'u1', start: 0, end: 10, subjectId: 's1' }),
            utterance({ id: 'u2', start: 20, end: 25, subjectId: 's3' }),
            utterance({ id: 'u3', start: 30, end: 40, subjectId: 's1' }),
            utterance({ id: 'u4', start: 100, end: 110, subjectId: 's2' }),
        ]);
    });

    it('prints the title as the section name, and the summary name when there is none', async () => {
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        const byId = new Map(data.subjects.map(s => [s.subjectId, s]));

        expect(byId.get('s1')!.name).toBe('ΤΙΤΛΟΣ ΕΝΑ');
        expect(byId.get('s2')!.name).toBe('Περίληψη δύο');
        expect(byId.get('s3')!.name).toBe('ΤΙΤΛΟΣ ΤΡΙΑ');
    });

    it('marks a linked decision that nobody read', async () => {
        const decision = (extractorVersion: string | null) => ({ decisionNumber: '1/2026', protocolNumber: null, excerpt: null, references: null, voteResultPhrase: null, extractorVersion });
        mockGetSubjectsForMeeting.mockResolvedValue([
            { ...subjectRow({ id: 's1', name: 'Θέμα ένα', agendaItemTitle: null, agendaItemIndex: 1 }), decision: decision(null) },
            { ...subjectRow({ id: 's2', name: 'Θέμα δύο', agendaItemTitle: null, agendaItemIndex: 2 }), decision: decision('4') },
        ]);
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        expect(data.subjects.map(s => [s.subjectId, s.decision?.unread])).toEqual([['s1', true], ['s2', false]]);
    });

    it('reads the role titles in the city language', async () => {
        mockGetCity.mockResolvedValue({
            name: 'Rouen', name_municipality: 'Ville de Rouen', timezone: 'Europe/Paris', logoImage: null, language: 'fr', authorityType: 'municipality',
        });
        await getMinutesData(CITY_ID, MEETING_ID);
        expect(mockGetTranslations).toHaveBeenCalledWith({ locale: 'fr', namespace: 'Person' });
    });

    it('prints the title in the discussedWith cross-reference', async () => {
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        const s3 = data.subjects.find(s => s.subjectId === 's3')!;

        expect(s3.discussedWith).toEqual({ id: 's1', name: 'ΤΙΤΛΟΣ ΕΝΑ', agendaItemIndex: 1, nonAgendaReason: null });
    });

    it('prints the title in the discussedElsewhere back-reference', async () => {
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        const s3 = data.subjects.find(s => s.subjectId === 's3')!;

        expect(s3.discussedElsewhere).toEqual([
            { subjectId: 's1', name: 'ΤΙΤΛΟΣ ΕΝΑ', agendaItemIndex: 1 },
        ]);
    });

    it('prints the title on the cross-subject markers inside the transcript', async () => {
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        const s1 = data.subjects.find(s => s.subjectId === 's1')!;

        const crossNames = s1.transcriptEntries
            .filter((e): e is MinutesCrossSubjectEntry => e.type === 'cross-subject')
            .map(e => e.subject.name);

        expect(crossNames.length).toBeGreaterThan(0);
        expect(new Set(crossNames)).toEqual(new Set(['ΤΙΤΛΟΣ ΤΡΙΑ']));
    });
});

describe('getMinutesData — discussion summary and procedural votes', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockGetCouncilMeetingDirect.mockResolvedValue({
            id: MEETING_ID, cityId: CITY_ID, name: 'Συνεδρίαση', dateTime: new Date('2026-06-15T18:00:00Z'), administrativeBody: null,
        });
        mockGetCity.mockResolvedValue({ name: 'Δήμος', name_municipality: 'Δήμος', timezone: 'Europe/Athens', logoImage: null, realm: 'greece', language: 'el', authorityType: 'municipality' });
        mockGetSubjectsForMeeting.mockResolvedValue([
            subjectRow({ id: 's1', name: 'Ένα', agendaItemTitle: null, agendaItemIndex: 1 }),
            subjectRow({ id: 's2', name: 'Δύο', agendaItemTitle: null, agendaItemIndex: 2 }),
            { ...subjectRow({ id: 'oa1', name: 'Κατεπείγον', agendaItemTitle: null, agendaItemIndex: 0 }), agendaItemIndex: null, nonAgendaReason: 'outOfAgenda' },
        ]);
        mockUtteranceFindMany.mockResolvedValue([
            utterance({ id: 'u0', start: 10, end: 20, subjectId: 'oa1', status: 'PROCEDURAL_VOTE' }),
            utterance({ id: 'u1', start: 100, end: 160, subjectId: 's1', status: 'SUBJECT_DISCUSSION' }),
            utterance({ id: 'u2', start: 200, end: 210, subjectId: 's2', status: 'VOTE' }),
            utterance({ id: 'u3', start: 300, end: 330, subjectId: 'oa1', status: 'SUBJECT_DISCUSSION' }),
        ]);
    });

    it('carries the discussion summary of every subject', async () => {
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        const byId = new Map(data.subjects.map(s => [s.subjectId, s.discussion]));
        expect(byId.get('s1')).toEqual({ kind: 'discussed', seconds: 60, start: 100 });
        expect(byId.get('s2')).toEqual({ kind: 'voteOnly', seconds: 0, start: 200 });
        expect(byId.get('oa1')).toEqual({ kind: 'discussed', seconds: 30, start: 300 });
    });

    it('records the out-of-agenda admission vote without moving the subject', async () => {
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        expect(data.proceduralVotes).toEqual([
            { subjectId: 'oa1', timestamp: 10 },
        ]);
        expect(data.subjects.map(s => s.subjectId)).toEqual(['s1', 's2', 'oa1']);
    });
});

describe('getMinutesData — a mayor who is a member of the committee', () => {
    const COMMITTEE = { id: 'committee', name: 'Δημοτική Επιτροπή', type: 'committee' };
    const role = (o: { isHead?: boolean; cityId?: string | null; administrativeBodyId?: string | null }) => ({
        id: `r-${Math.random()}`, name: null, isHead: o.isHead ?? false, cityId: o.cityId ?? null, partyId: null,
        administrativeBodyId: o.administrativeBodyId ?? null, startDate: null, endDate: null, party: null, administrativeBody: null,
    });
    const person = (id: string, name: string, roles: ReturnType<typeof role>[]) => ({ id, name, name_short: name, roles });

    beforeEach(() => {
        jest.clearAllMocks();
        mockGetCouncilMeetingDirect.mockResolvedValue({
            id: MEETING_ID, cityId: CITY_ID, name: 'Συνεδρίαση', dateTime: new Date('2026-07-21T11:00:00Z'), administrativeBody: COMMITTEE,
        });
        mockGetCity.mockResolvedValue({ name: 'Άργος', name_municipality: 'Δήμος Άργους', timezone: 'Europe/Athens', logoImage: null, realm: 'greece', language: 'el', authorityType: 'municipality' });
        mockGetSubjectsForMeeting.mockResolvedValue([
            subjectRow({ id: 's1', name: 'Ένα', agendaItemTitle: null, agendaItemIndex: 1 }),
            subjectRow({ id: 's2', name: 'Δύο', agendaItemTitle: null, agendaItemIndex: 2 }),
        ]);
        mockUtteranceFindMany.mockResolvedValue([]);
        // The mayor sits on the committee; another member presides.
        mockGetPeopleOfCityForContent.mockResolvedValue([
            person('mayor', 'Ιωάννης Μαλτέζος', [role({ isHead: true, cityId: CITY_ID }), role({ administrativeBodyId: COMMITTEE.id })]),
            person('p1', 'Χρήστος Πετσέλης', [role({ isHead: true, administrativeBodyId: COMMITTEE.id })]),
            person('m1', 'Αντώνης Λιόλιος', [role({ administrativeBodyId: COMMITTEE.id })]),
        ]);
        mockGetMeetingAttendance.mockResolvedValue(['mayor', 'p1', 'm1'].map(personId => ({
            personId, status: 'PRESENT', person: { name: personId === 'mayor' ? 'Ιωάννης Μαλτέζος' : personId === 'p1' ? 'Χρήστος Πετσέλης' : 'Αντώνης Λιόλιος' },
        })));
        mockAttendanceEventFindMany.mockResolvedValue([{
            personId: 'mayor', kind: 'DEPARTURE', anchorKind: 'AGENDA_ITEM', anchorAgendaItemIndex: 2, anchorNonAgendaReason: null,
            anchorDecisionNumber: null, anchorSubjectId: null, anchorPhase: null, timing: 'BEFORE', rawText: 'Ο Δήμαρχος αποχώρησε',
        }]);
    });

    afterEach(() => {
        mockGetPeopleOfCityForContent.mockResolvedValue([]);
        mockGetMeetingAttendance.mockResolvedValue([]);
        mockAttendanceEventFindMany.mockResolvedValue([]);
    });

    it('counts the mayor among the members', async () => {
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        expect(data.councilComposition!.members.map(m => m.personId)).toEqual(expect.arrayContaining(['mayor', 'p1', 'm1']));
        expect(data.councilComposition!.members).toHaveLength(3);
    });

    it("lists the departure of a mayor who does not preside once, in the changes list like any member's", async () => {
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        expect(data.attendanceChanges).toEqual([
            expect.objectContaining({ personId: 'mayor', type: 'departure', atSubject: expect.objectContaining({ id: 's2' }) }),
        ]);
        expect(data.councilComposition!.mayor!.note ?? '').not.toContain('αποχώρησε');
    });

    it("prints the departure of a mayor who presides on the president's line, not in the changes list", async () => {
        // «ΠΡΟΕΔΡΟΣ: Μαλτέζος Ιωάννης (ΔΗΜΑΡΧΟΣ)»: the mayor heads the committee.
        mockGetPeopleOfCityForContent.mockResolvedValue([
            person('mayor', 'Ιωάννης Μαλτέζος', [role({ isHead: true, cityId: CITY_ID }), role({ isHead: true, administrativeBodyId: COMMITTEE.id })]),
            person('p1', 'Χρήστος Πετσέλης', [role({ administrativeBodyId: COMMITTEE.id })]),
            person('m1', 'Αντώνης Λιόλιος', [role({ administrativeBodyId: COMMITTEE.id })]),
        ]);
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        expect(data.attendanceChanges).toEqual([]);
        expect(data.councilComposition!.president).toMatchObject({ personId: 'mayor' });
        expect(data.councilComposition!.mayor!.note).toBe('αποχώρησε από το 2ο θέμα');
        const rollCall = buildRollCall(data.councilComposition!, new Set(), data.administrativeBody?.type ?? null);
        expect(rollCall.president).toMatchObject({ isMayor: true, printedNote: 'αποχώρησε από το 2ο θέμα' });
        // Still a member: the counts agree with the tallies.
        expect(rollCall.present.map(e => e.member.personId)).toContain('mayor');
    });

    it('names who presided when the mayor who presides was absent, and lists the mayor\'s arrival once, in the changes list', async () => {
        // «ΠΡΟΕΔΡΟΣ: Πετσέλης Χρήστος (λόγω απουσίας του ΠΡΟΕΔΡΟΥ, ΔΗΜΑΡΧΟΥ Μαλτέζος Ιωάννης)»
        mockGetPeopleOfCityForContent.mockResolvedValue([
            person('mayor', 'Ιωάννης Μαλτέζος', [role({ isHead: true, cityId: CITY_ID }), role({ isHead: true, administrativeBodyId: COMMITTEE.id })]),
            person('p1', 'Χρήστος Πετσέλης', [role({ administrativeBodyId: COMMITTEE.id })]),
            person('m1', 'Αντώνης Λιόλιος', [role({ administrativeBodyId: COMMITTEE.id })]),
        ]);
        mockGetMeetingAttendance.mockResolvedValue(['mayor', 'p1', 'm1'].map(personId => ({
            personId, status: personId === 'mayor' ? 'ABSENT' : 'PRESENT',
            person: { name: personId === 'mayor' ? 'Ιωάννης Μαλτέζος' : personId === 'p1' ? 'Χρήστος Πετσέλης' : 'Αντώνης Λιόλιος' },
        })));
        mockAttendanceEventFindMany.mockResolvedValue([{
            personId: 'mayor', kind: 'ARRIVAL', anchorKind: 'AGENDA_ITEM', anchorAgendaItemIndex: 2, anchorNonAgendaReason: null,
            anchorDecisionNumber: null, anchorSubjectId: null, anchorPhase: null, timing: 'BEFORE', rawText: 'Ο Δήμαρχος προσήλθε',
        }]);
        const presidedBy = { name: 'ΠΕΤΣΕΛΗΣ ΧΡΗΣΤΟΣ', personId: 'p1', rawText: 'προήδρευσε ο Αντιπρόεδρος' };
        mockGetSubjectsForMeeting.mockResolvedValue([
            { ...subjectRow({ id: 's1', name: 'Ένα', agendaItemTitle: null, agendaItemIndex: 1 }), decision: { extractorVersion: '4' } },
            subjectRow({ id: 's2', name: 'Δύο', agendaItemTitle: null, agendaItemIndex: 2 }),
        ]);
        mockGetDecisionReadings.mockResolvedValueOnce(new Map([['s1', { extraction: { presidedBy }, extractorVersion: '4' }]]));
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        expect(data.councilComposition!.presidedBy).toEqual({ name: 'Πετσέλης Χρήστος', personId: 'p1' });
        expect(data.attendanceChanges).toEqual([
            expect.objectContaining({ personId: 'mayor', type: 'arrival', atSubject: expect.objectContaining({ id: 's2' }) }),
        ]);
        const rollCall = buildRollCall(data.councilComposition!, new Set(data.absentMembers!.map(m => m.personId)), data.administrativeBody?.type ?? null);
        expect(rollCall.president).toMatchObject({
            personId: 'mayor', isMayor: true, printedName: 'Πετσέλης Χρήστος',
            printedNote: 'λόγω απουσίας του ΠΡΟΕΔΡΟΥ, ΔΗΜΑΡΧΟΥ Μαλτέζος Ιωάννης',
        });
        expect(rollCall.absent).toEqual([expect.objectContaining({ member: expect.objectContaining({ personId: 'mayor' }), office: { isMayor: true, feminine: false } })]);
    });

    it("names on each subject's roll call who its own document says presided, else who presided at the meeting", async () => {
        mockGetPeopleOfCityForContent.mockResolvedValue([
            person('mayor', 'Ιωάννης Μαλτέζος', [role({ isHead: true, cityId: CITY_ID }), role({ isHead: true, administrativeBodyId: COMMITTEE.id })]),
            person('p1', 'Χρήστος Πετσέλης', [role({ administrativeBodyId: COMMITTEE.id })]),
            person('m1', 'Αντώνης Λιόλιος', [role({ administrativeBodyId: COMMITTEE.id })]),
        ]);
        mockGetMeetingAttendance.mockResolvedValue(['mayor', 'p1', 'm1'].map(personId => ({
            personId, status: personId === 'mayor' ? 'ABSENT' : 'PRESENT',
            person: { name: personId === 'mayor' ? 'Ιωάννης Μαλτέζος' : personId === 'p1' ? 'Χρήστος Πετσέλης' : 'Αντώνης Λιόλιος' },
        })));
        mockAttendanceEventFindMany.mockResolvedValue([]);
        const readings = new Map<string, DecisionReading>();
        const withPage = (row: ReturnType<typeof subjectRow>, extraction: object) => {
            readings.set(row.id, { extraction, extractorVersion: '4' });
            return { ...row, decision: { extractorVersion: '4' } };
        };
        mockGetSubjectsForMeeting.mockResolvedValue([
            withPage(subjectRow({ id: 's1', name: 'Ένα', agendaItemTitle: null, agendaItemIndex: 1 }), { presidedBy: { name: 'ΠΕΤΣΕΛΗΣ ΧΡΗΣΤΟΣ', personId: 'p1' } }),
            withPage(subjectRow({ id: 's2', name: 'Δύο', agendaItemTitle: null, agendaItemIndex: 2 }), {}),
            withPage(subjectRow({ id: 's3', name: 'Τρία', agendaItemTitle: null, agendaItemIndex: 3 }), { presidedBy: { name: 'ΛΙΟΛΙΟΣ ΑΝΤΩΝΗΣ', personId: 'm1' } }),
            subjectRow({ id: 's4', name: 'Τέσσερα', agendaItemTitle: null, agendaItemIndex: 4 }),
        ]);
        mockGetDecisionReadings.mockResolvedValueOnce(readings);
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        const composition = data.councilComposition!;
        const absentIds = new Set(data.absentMembers!.map(m => m.personId));
        const printedNameAt = (subjectId: string) => buildRollCall(
            composition, absentIds, 'committee', data.subjects.find(s => s.subjectId === subjectId)!.presidedBy,
        ).president!.printedName;

        // The meeting's own line names who the first document says presided.
        expect(composition.presidedBy).toEqual({ name: 'Πετσέλης Χρήστος', personId: 'p1' });
        expect(buildRollCall(composition, absentIds, 'committee').president!.printedName).toBe('Πετσέλης Χρήστος');
        expect(printedNameAt('s1')).toBe('Πετσέλης Χρήστος');
        expect(printedNameAt('s3')).toBe('Λιόλιος Αντώνης');
        // A page that names no one, and a subject with no page, fall back to the meeting's.
        expect(printedNameAt('s2')).toBe('Πετσέλης Χρήστος');
        expect(printedNameAt('s4')).toBe('Πετσέλης Χρήστος');
    });
});

describe('getMinutesData — the labels of a member in the minutes of a committee (#1153)', () => {
    const COMMITTEE = { id: 'committee', name: 'Δημοτική Επιτροπή', type: 'committee' };
    const COUNCIL = { id: 'council', name: 'Δημοτικό Συμβούλιο', type: 'council' };
    const PARTY = { id: 'party', name: 'Νέα Πορεία', name_short: 'ΝΠ' };
    const role = (o: { name?: string; isHead?: boolean; cityId?: string; party?: boolean; body?: typeof COMMITTEE }) => ({
        id: `r-${Math.random()}`, name: o.name ?? null, isHead: o.isHead ?? false, cityId: o.cityId ?? null,
        partyId: o.party ? PARTY.id : null, party: o.party ? PARTY : null,
        administrativeBodyId: o.body?.id ?? null, administrativeBody: o.body ? { type: o.body.type, tier: 'primary' } : null,
        startDate: null, endDate: null,
    });
    const PEOPLE = [
        { id: 'leader', name: 'Άννα Αλφα', roles: [role({ body: COUNCIL }), role({ body: COMMITTEE }), role({ party: true, isHead: true })] },
        { id: 'viceLeader', name: 'Βασίλης Βήτας', roles: [role({ body: COMMITTEE, name: 'Αντιπρόεδρος' }), role({ party: true, isHead: true })] },
        { id: 'vice', name: 'Γιώργος Γάμας', roles: [role({ body: COMMITTEE, name: 'Αντιπρόεδρος' }), role({ party: true })] },
        { id: 'deputyMayor', name: 'Δήμητρα Δέλτα', roles: [role({ body: COMMITTEE, name: 'Αντιπρόεδρος' }), role({ cityId: CITY_ID, name: 'Αντιδήμαρχος Οικονομικών' }), role({ party: true })] },
        { id: 'substituteLeader', name: 'Ελένη Έψιλον', roles: [role({ body: COMMITTEE, name: 'Αναπληρωματικό Μέλος' }), role({ party: true, isHead: true })] },
        { id: 'substituteSmall', name: 'Ζωή Ζήτα', roles: [role({ body: COMMITTEE, name: 'Αναπληρωματικό μέλος' }), role({ party: true })] },
    ].map(p => ({ ...p, name_short: p.name }));
    const meetingOf = (administrativeBody: typeof COMMITTEE) =>
        ({ id: MEETING_ID, cityId: CITY_ID, name: 'Συνεδρίαση', dateTime: new Date('2026-07-21T11:00:00Z'), administrativeBody });

    beforeEach(() => {
        jest.clearAllMocks();
        mockGetCouncilMeetingDirect.mockResolvedValue(meetingOf(COMMITTEE));
        mockGetCity.mockResolvedValue({ name: 'Άργος', name_municipality: 'Δήμος Άργους', timezone: 'Europe/Athens', logoImage: null, realm: 'greece', language: 'el', authorityType: 'municipality' });
        mockGetSubjectsForMeeting.mockResolvedValue([subjectRow({ id: 's1', name: 'Ένα', agendaItemTitle: null, agendaItemIndex: 1 })]);
        // One speech of each person, in the order of PEOPLE.
        mockUtteranceFindMany.mockResolvedValue(PEOPLE.map((p, i) => ({
            ...utterance({ id: `u${i}`, start: i * 10, end: i * 10 + 5, subjectId: 's1' }),
            speakerSegment: { speakerTag: { label: 'Ομιλητής', personId: p.id } },
        })));
        mockGetPeopleOfCityForContent.mockResolvedValue(PEOPLE);
        mockGetMeetingAttendance.mockResolvedValue(PEOPLE.map(p => ({
            personId: p.id, status: p.id === 'vice' ? 'ABSENT' : 'PRESENT', person: { name: p.name },
        })));
    });

    afterEach(() => {
        mockGetPeopleOfCityForContent.mockResolvedValue([]);
        mockGetMeetingAttendance.mockResolvedValue([]);
    });

    /** What the minutes print before each speech: the party label, then the office. */
    const speechLabels = (data: Awaited<ReturnType<typeof getMinutesData>>) => Object.fromEntries(
        data.subjects[0].transcriptEntries.flatMap(e => e.type === 'speaker' ? [[e.speakerName, [e.partyLabel, e.role]]] : []));

    it('prints the party name only, the title «Αντιπρόεδρος» after it, and the city office before the title of the committee', async () => {
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        expect(speechLabels(data)).toEqual({
            'Άννα Αλφα': ['ΝΠ', null],
            'Βασίλης Βήτας': ['ΝΠ', 'Αντιπρόεδρος'],
            'Γιώργος Γάμας': ['ΝΠ', 'Αντιπρόεδρος'],
            'Δήμητρα Δέλτα': ['ΝΠ', 'Αντιδήμαρχος'],
            'Ελένη Έψιλον': ['ΝΠ', null],
            'Ζωή Ζήτα': ['ΝΠ', null],
        });
    });

    it('prints «Επικεφαλής» next to no member, in the speeches and in the attendance', async () => {
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        const rollCall = buildRollCall(data.councilComposition!, new Set(data.absentMembers!.map(m => m.personId)), COMMITTEE.type);
        const attendance = [...rollCall.present, ...rollCall.absent];
        expect(new Set(attendance.map(e => e.member.partyLabel))).toEqual(new Set(['ΝΠ']));
        expect(attendance.map(formatRollCallMemberNote)).toContain('αναπλ. μέλος');
        expect(JSON.stringify(data)).not.toContain('Επικεφαλής');
    });

    it('counts a seat as the seat of a substitute whatever the capital letters of its title', async () => {
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        expect(data.councilComposition!.substituteMembers.map(m => m.personId).sort()).toEqual(['substituteLeader', 'substituteSmall']);
    });

    it('keeps «Επικεφαλής», and prints no title of a committee, in the minutes of a council', async () => {
        mockGetCouncilMeetingDirect.mockResolvedValue(meetingOf(COUNCIL));
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        expect(speechLabels(data)).toMatchObject({
            'Άννα Αλφα': ['ΝΠ, Επικεφαλής', null],
            'Βασίλης Βήτας': ['ΝΠ, Επικεφαλής', null],
            'Γιώργος Γάμας': ['ΝΠ', null],
            'Δήμητρα Δέλτα': ['ΝΠ', 'Αντιδήμαρχος'],
            'Ελένη Έψιλον': ['ΝΠ, Επικεφαλής', null],
        });
        expect(data.councilComposition!.members.find(m => m.personId === 'leader')!.partyLabel).toBe('ΝΠ, Επικεφαλής');
    });
});

describe('getMinutesData — the fixed sentences (#1036)', () => {
    const COMMITTEE = { id: 'committee', name: 'Δημοτική Επιτροπή', type: 'committee', place: 'Αίθουσα Δημοτικής Επιτροπής' };
    const role = (o: { isHead?: boolean; administrativeBodyId?: string | null; name?: string; startDate?: Date; endDate?: Date }) => ({
        id: `r-${Math.random()}`, name: o.name ?? null, isHead: o.isHead ?? false, cityId: null, partyId: null,
        administrativeBodyId: o.administrativeBodyId ?? null, startDate: o.startDate ?? null, endDate: o.endDate ?? null, party: null, administrativeBody: null,
    });
    const person = (id: string, name: string, isHead = false) =>
        ({ id, name, name_short: name, roles: [role({ isHead, administrativeBodyId: COMMITTEE.id })] });
    /** A member who holds the office of the secretary of a body between two dates. */
    const secretary = (id: string, name: string, o: { administrativeBodyId?: string; startDate?: Date; endDate?: Date } = {}) =>
        ({ id, name, name_short: name, roles: [role({ administrativeBodyId: COMMITTEE.id }), role({ name: 'Γραμματέας', administrativeBodyId: COMMITTEE.id, ...o })] });
    const meetingRow = (o: object = {}) => ({
        id: MEETING_ID, cityId: CITY_ID, name: 'Συνεδρίαση', dateTime: new Date('2026-07-21T11:00:00Z'), administrativeBody: COMMITTEE,
        kind: 'ordinary', urgent: false, sessionNumber: 14, format: 'inPerson', place: null, ...o,
    });

    beforeEach(() => {
        jest.clearAllMocks();
        mockGetCouncilMeetingDirect.mockResolvedValue(meetingRow());
        mockGetCity.mockResolvedValue({ name: 'Άργος', name_municipality: 'Δήμος Άργους', timezone: 'Europe/Athens', logoImage: null, realm: 'greece', language: 'el', authorityType: 'municipality' });
        mockGetSubjectsForMeeting.mockResolvedValue([subjectRow({ id: 's1', name: 'Ένα', agendaItemTitle: null, agendaItemIndex: 1 })]);
        mockUtteranceFindMany.mockResolvedValue([]);
        mockGetPeopleOfCityForContent.mockResolvedValue([
            person('p1', 'Τίνα Καφατσάκη', true),
            person('m1', 'Χρήστος Πετσέλης'),
        ]);
        mockGetMeetingAttendance.mockResolvedValue([
            { personId: 'p1', status: 'PRESENT', person: { name: 'Τίνα Καφατσάκη' } },
            { personId: 'm1', status: 'PRESENT', person: { name: 'Χρήστος Πετσέλης' } },
        ]);
    });

    afterEach(() => {
        mockGetPeopleOfCityForContent.mockResolvedValue([]);
        mockGetMeetingAttendance.mockResolvedValue([]);
        mockGetBodySecretaryName.mockResolvedValue(null);
    });

    // G12: the app holds no protocol number of an invitation yet, so each meeting is this case.
    it('prints the values of the meeting, and names the protocol number of the invitation as missing', async () => {
        const { fixedSentences } = await getMinutesData(CITY_ID, MEETING_ID);

        expect(fixedSentences).toEqual({
            invitation: {
                text: 'Κατόπιν της πρόσκλησης της Προέδρου της Δημοτικής Επιτροπής κ. Τίνας Καφατσάκη, συνήλθε, σε τακτική συνεδρίαση, '
                    + 'η Δημοτική Επιτροπή του Δήμου Άργους, την 21η Ιουλίου 2026, ημέρα Τρίτη και ώρα 14:00, δια ζώσης, στον χώρο «Αίθουσα Δημοτικής Επιτροπής».',
                missing: ['invitationProtocol'],
            },
            quorumStart: PRESIDENT_STARTS,
        });
    });

    it('prints the place of the meeting before the hall of the body, and names each value that the meeting does not hold', async () => {
        mockGetCouncilMeetingDirect.mockResolvedValue(meetingRow({ kind: null, sessionNumber: null, format: null, place: 'Πολιτιστικό Κέντρο' }));
        const { fixedSentences } = await getMinutesData(CITY_ID, MEETING_ID);

        expect(fixedSentences!.invitation.text).toMatch(/κ\. Τίνας Καφατσάκη, συνήλθε η Δημοτική Επιτροπή του Δήμου Άργους, .* ώρα 14:00, στον χώρο «Πολιτιστικό Κέντρο»\.$/);
        expect(fixedSentences!.invitation.missing).toEqual(['invitationProtocol', 'meetingKind', 'meetingFormat']);
        expect(fixedSentences!.quorumStart.text).toMatch(/κήρυξε την έναρξη της συνεδρίασης\.$/);
        expect(fixedSentences!.quorumStart.missing).toEqual(['sessionNumber']);
    });

    const STAND_IN_STARTS = {
        text: 'Αφού διαπιστώθηκε η απαρτία, ο Προεδρεύων κ. Χρήστος Πετσέλης κήρυξε την έναρξη της 14ης συνεδρίασης.',
        missing: [],
    };
    const PRESIDENT_STARTS = {
        text: 'Αφού διαπιστώθηκε η απαρτία, η Πρόεδρος της Δημοτικής Επιτροπής κ. Τίνα Καφατσάκη κήρυξε την έναρξη της 14ης συνεδρίασης.',
        missing: [],
    };
    const presidentIsAbsent = () => mockGetMeetingAttendance.mockResolvedValue([
        { personId: 'p1', status: 'ABSENT', person: { name: 'Τίνα Καφατσάκη' } },
        { personId: 'm1', status: 'PRESENT', person: { name: 'Χρήστος Πετσέλης' } },
    ]);
    const documentNamesPresider = (presidedBy: { name: string; personId: string | null }) => {
        mockGetSubjectsForMeeting.mockResolvedValue([
            { ...subjectRow({ id: 's1', name: 'Ένα', agendaItemTitle: null, agendaItemIndex: 1 }), decision: { extractorVersion: '4' } },
        ]);
        mockGetDecisionReadings.mockResolvedValueOnce(new Map([['s1', { extraction: { presidedBy }, extractorVersion: '4' }]]));
    };

    // G13: the president is absent at the roll call, and a document names who presided.
    it('names the president in the invitation, and the person who presided in the start sentence', async () => {
        presidentIsAbsent();
        documentNamesPresider({ name: 'ΠΕΤΣΕΛΗΣ ΧΡΗΣΤΟΣ', personId: 'm1' });
        const { fixedSentences } = await getMinutesData(CITY_ID, MEETING_ID);

        expect(fixedSentences!.invitation.text).toContain('πρόσκλησης της Προέδρου της Δημοτικής Επιτροπής κ. Τίνας Καφατσάκη, συνήλθε');
        expect(fixedSentences!.quorumStart).toEqual(STAND_IN_STARTS);
    });

    // G13 has no condition on the roll call: a president can attend and not preside.
    it('names the person who presided also when the roll call has the president as present', async () => {
        documentNamesPresider({ name: 'ΠΕΤΣΕΛΗΣ ΧΡΗΣΤΟΣ', personId: 'm1' });
        const { fixedSentences } = await getMinutesData(CITY_ID, MEETING_ID);

        expect(fixedSentences!.invitation.text).toContain('πρόσκλησης της Προέδρου της Δημοτικής Επιτροπής κ. Τίνας Καφατσάκη, συνήλθε');
        expect(fixedSentences!.quorumStart).toEqual(STAND_IN_STARTS);
    });

    it('names the person who presided for a meeting with no roll call, and for a body with no president', async () => {
        mockGetMeetingAttendance.mockResolvedValue([]);
        documentNamesPresider({ name: 'ΠΕΤΣΕΛΗΣ ΧΡΗΣΤΟΣ', personId: 'm1' });
        expect((await getMinutesData(CITY_ID, MEETING_ID)).fixedSentences!.quorumStart).toEqual(STAND_IN_STARTS);

        mockGetPeopleOfCityForContent.mockResolvedValue([person('p1', 'Τίνα Καφατσάκη'), person('m1', 'Χρήστος Πετσέλης')]);
        documentNamesPresider({ name: 'ΠΕΤΣΕΛΗΣ ΧΡΗΣΤΟΣ', personId: 'm1' });
        expect((await getMinutesData(CITY_ID, MEETING_ID)).fixedSentences!.quorumStart).toEqual(STAND_IN_STARTS);
    });

    it('names the president when the documents say that the president presided', async () => {
        documentNamesPresider({ name: 'ΚΑΦΑΤΣΑΚΗ ΤΙΝΑ', personId: 'p1' });
        const { fixedSentences } = await getMinutesData(CITY_ID, MEETING_ID);

        expect(fixedSentences!.quorumStart).toEqual(PRESIDENT_STARTS);
    });

    // A name with no person can be the president with a different spelling.
    it('names the president when the president attended and the name in the documents is not on the roster', async () => {
        documentNamesPresider({ name: 'ΑΓΝΩΣΤΟΣ ΝΙΚΟΣ', personId: null });
        const { fixedSentences } = await getMinutesData(CITY_ID, MEETING_ID);

        expect(fixedSentences!.quorumStart).toEqual(PRESIDENT_STARTS);
    });

    it('names no person in the start sentence when the person who presided is not on the roster', async () => {
        presidentIsAbsent();
        documentNamesPresider({ name: 'ΑΓΝΩΣΤΟΣ ΝΙΚΟΣ', personId: null });
        const { fixedSentences } = await getMinutesData(CITY_ID, MEETING_ID);

        expect(fixedSentences!.quorumStart).toEqual({
            text: 'Αφού διαπιστώθηκε η απαρτία, κηρύχθηκε η έναρξη της 14ης συνεδρίασης.',
            missing: ['presidingPerson'],
        });
    });

    it('names no person in the start sentence when the president is absent and no document names who presided', async () => {
        presidentIsAbsent();
        const { fixedSentences } = await getMinutesData(CITY_ID, MEETING_ID);

        expect(fixedSentences!.invitation.text).toContain('κ. Τίνας Καφατσάκη, συνήλθε');
        expect(fixedSentences!.quorumStart).toEqual({
            text: 'Αφού διαπιστώθηκε η απαρτία, κηρύχθηκε η έναρξη της 14ης συνεδρίασης.',
            missing: ['presidingPerson'],
        });
    });

    it('names the president as missing for a meeting with no body', async () => {
        mockGetCouncilMeetingDirect.mockResolvedValue(meetingRow({ administrativeBody: null }));
        const { fixedSentences } = await getMinutesData(CITY_ID, MEETING_ID);

        expect(fixedSentences!.invitation.missing).toEqual(expect.arrayContaining(['bodyName', 'presidentName']));
        expect(fixedSentences!.quorumStart.missing).toEqual(['presidentName']);
    });

    describe('the signers (#1050)', () => {
        const PRESIDENT = { title: 'Η Πρόεδρος', name: 'Τίνα Καφατσάκη' };
        const members = [person('p1', 'Τίνα Καφατσάκη', true), person('m1', 'Χρήστος Πετσέλης')];

        // G1: the secretary and the president are the persons with these roles on the date of the meeting.
        it('names the member who holds the office of the secretary on the date of the meeting, and the president', async () => {
            mockGetPeopleOfCityForContent.mockResolvedValue([
                ...members,
                // The secretary of another body and the secretary of the past are first in the list: the order must not decide.
                secretary('s2', 'Άλλος Γραμματέας', { administrativeBodyId: 'another-body' }),
                secretary('s0', 'Παλιός Γραμματέας', { endDate: new Date('2026-06-30T00:00:00Z') }),
                secretary('s1', 'Ελένη Γραμματέως', { startDate: new Date('2026-07-01T00:00:00Z') }),
            ]);
            mockGetBodySecretaryName.mockResolvedValue('Υπάλληλος Δήμου');
            const { signers } = await getMinutesData(CITY_ID, MEETING_ID);

            expect(signers).toEqual({ presiding: PRESIDENT, secretary: { title: 'Γραμματέας', name: 'Ελένη Γραμματέως' }, missing: [] });
            // The office of the roster has priority, so the stored name is not read.
            expect(mockGetBodySecretaryName).not.toHaveBeenCalled();
        });

        // The roster gives the people in no fixed order, so the order of the list must not decide.
        it.each([[['a', 'b']], [['b', 'a']]])('names the member whose office started last when two hold it (list order %j)', async (order) => {
            const holders = {
                a: secretary('a', 'Άννα Πρώτη', { startDate: new Date('2026-01-01T00:00:00Z') }),
                b: secretary('b', 'Βασίλης Δεύτερος', { startDate: new Date('2026-07-01T00:00:00Z') }),
            };
            mockGetPeopleOfCityForContent.mockResolvedValue([...members, ...order.map(id => holders[id as 'a' | 'b'])]);

            expect((await getMinutesData(CITY_ID, MEETING_ID)).signers!.secretary).toEqual({ title: 'Γραμματέας', name: 'Βασίλης Δεύτερος' });
        });

        // G2: a body with no member in the office prints the stored name.
        it('names the stored secretary of a body with no member in the office', async () => {
            mockGetBodySecretaryName.mockResolvedValue('  Γιώργος Υπαλλήλου ');
            const { signers } = await getMinutesData(CITY_ID, MEETING_ID);

            expect(mockGetBodySecretaryName).toHaveBeenCalledWith(COMMITTEE.id);
            expect(signers).toEqual({ presiding: PRESIDENT, secretary: { title: 'Γραμματέας', name: 'Γιώργος Υπαλλήλου' }, missing: [] });
        });

        // G3: no office and no stored name.
        it('names the president only, and the secretary as missing, for a body with no secretary', async () => {
            const { signers } = await getMinutesData(CITY_ID, MEETING_ID);

            expect(signers).toEqual({ presiding: PRESIDENT, secretary: null, missing: ['secretary'] });
        });

        // G4: the decisions name a different person who presided.
        it('names the person who presided, with the title of a stand-in, in place of the president', async () => {
            presidentIsAbsent();
            documentNamesPresider({ name: 'ΠΕΤΣΕΛΗΣ ΧΡΗΣΤΟΣ', personId: 'm1' });
            const { signers } = await getMinutesData(CITY_ID, MEETING_ID);

            expect(signers!.presiding).toEqual({ title: 'Ο Προεδρεύων', name: 'Χρήστος Πετσέλης' });
        });

        it('gives a woman who presided the title «Η Προεδρεύουσα»', async () => {
            mockGetPeopleOfCityForContent.mockResolvedValue([person('p1', 'Χρήστος Πετσέλης', true), person('m1', 'Τίνα Καφατσάκη')]);
            documentNamesPresider({ name: 'ΚΑΦΑΤΣΑΚΗ ΤΙΝΑ', personId: 'm1' });
            const { signers } = await getMinutesData(CITY_ID, MEETING_ID);

            expect(signers!.presiding).toEqual({ title: 'Η Προεδρεύουσα', name: 'Τίνα Καφατσάκη' });
        });

        // The same person as the start sentence: a president who presided signs as the president.
        it('names the president when the documents say that the president presided', async () => {
            documentNamesPresider({ name: 'ΚΑΦΑΤΣΑΚΗ ΤΙΝΑ', personId: 'p1' });

            expect((await getMinutesData(CITY_ID, MEETING_ID)).signers!.presiding).toEqual(PRESIDENT);
        });

        // The roll call is at the start of the meeting. A president who came later presided, and signs.
        it('names the president when the roll call marks the president absent and the documents name the president', async () => {
            presidentIsAbsent();
            documentNamesPresider({ name: 'ΚΑΦΑΤΣΑΚΗ ΤΙΝΑ', personId: 'p1' });
            const { signers } = await getMinutesData(CITY_ID, MEETING_ID);

            expect(signers).toEqual({ presiding: PRESIDENT, secretary: null, missing: ['secretary'] });
        });

        it('names no person who presided when the president is absent and no roster person presided', async () => {
            presidentIsAbsent();
            documentNamesPresider({ name: 'ΑΓΝΩΣΤΟΣ ΝΙΚΟΣ', personId: null });
            const { signers } = await getMinutesData(CITY_ID, MEETING_ID);

            expect(signers).toEqual({ presiding: null, secretary: null, missing: ['secretary', 'presidingPerson'] });
        });

        it('names no signer for a meeting with no body', async () => {
            mockGetCouncilMeetingDirect.mockResolvedValue(meetingRow({ administrativeBody: null }));
            const { signers } = await getMinutesData(CITY_ID, MEETING_ID);

            expect(signers).toEqual({ presiding: null, secretary: null, missing: ['secretary', 'presidentName'] });
            expect(mockGetBodySecretaryName).not.toHaveBeenCalled();
        });
    });
});

describe('getMinutesData — a youth council', () => {
    const YOUTH = { id: 'youth', name: 'Δημοτικό Συμβούλιο Νέων', type: 'youthCouncil' };
    const role = (o: { isHead?: boolean; cityId?: string | null; administrativeBodyId?: string | null }) => ({
        id: `r-${Math.random()}`, name: null, isHead: o.isHead ?? false, cityId: o.cityId ?? null, partyId: null,
        administrativeBodyId: o.administrativeBodyId ?? null, startDate: null, endDate: null, party: null, administrativeBody: null,
    });
    const person = (id: string, name: string, roles: ReturnType<typeof role>[]) => ({ id, name, name_short: name, roles });

    beforeEach(() => {
        jest.clearAllMocks();
        mockGetCouncilMeetingDirect.mockResolvedValue({
            id: MEETING_ID, cityId: CITY_ID, name: 'Συνεδρίαση', dateTime: new Date('2026-07-21T11:00:00Z'), administrativeBody: YOUTH,
        });
        mockGetCity.mockResolvedValue({ name: 'Άργος', name_municipality: 'Δήμος Άργους', timezone: 'Europe/Athens', logoImage: null, realm: 'greece', language: 'el', authorityType: 'municipality' });
        mockGetSubjectsForMeeting.mockResolvedValue([
            subjectRow({ id: 's1', name: 'Ένα', agendaItemTitle: null, agendaItemIndex: 1 }),
            subjectRow({ id: 's2', name: 'Δύο', agendaItemTitle: null, agendaItemIndex: 2 }),
        ]);
        mockUtteranceFindMany.mockResolvedValue([]);
        // The mayor of the city visits the youth council; its president is a member.
        mockGetPeopleOfCityForContent.mockResolvedValue([
            person('mayor', 'Ιωάννης Μαλτέζος', [role({ isHead: true, cityId: CITY_ID })]),
            person('y1', 'Μαρία Νεανίδη', [role({ isHead: true, administrativeBodyId: YOUTH.id })]),
            person('y2', 'Γιώργος Νεαρός', [role({ administrativeBodyId: YOUTH.id })]),
        ]);
        mockGetMeetingAttendance.mockResolvedValue(['mayor', 'y1', 'y2'].map(personId => ({
            personId, status: 'PRESENT', person: { name: personId === 'mayor' ? 'Ιωάννης Μαλτέζος' : personId === 'y1' ? 'Μαρία Νεανίδη' : 'Γιώργος Νεαρός' },
        })));
        mockAttendanceEventFindMany.mockResolvedValue([{
            personId: 'mayor', kind: 'DEPARTURE', anchorKind: 'AGENDA_ITEM', anchorAgendaItemIndex: 2, anchorNonAgendaReason: null,
            anchorDecisionNumber: null, anchorSubjectId: null, anchorPhase: null, timing: 'BEFORE', rawText: 'Ο Δήμαρχος αποχώρησε',
        }]);
    });

    afterEach(() => {
        mockGetPeopleOfCityForContent.mockResolvedValue([]);
        mockGetMeetingAttendance.mockResolvedValue([]);
        mockAttendanceEventFindMany.mockResolvedValue([]);
    });

    it('gives the mayor no line and no note: a guest, tracked like anyone the documents name', async () => {
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        expect(data.councilComposition!.mayor).toBeNull();
        expect(data.councilComposition!.president).toMatchObject({ personId: 'y1' });
        // The departure stays in the changes list, as a member's would.
        expect(data.attendanceChanges).toEqual([
            expect.objectContaining({ personId: 'mayor', type: 'departure', atSubject: expect.objectContaining({ id: 's2' }) }),
        ]);
        const rollCall = buildRollCall(data.councilComposition!, new Set(), data.administrativeBody?.type ?? null);
        expect(rollCall.mayor).toBeNull();
        expect(rollCall.compositionHeading).toBe('ΜΕΛΗ');
        expect(rollCall.president).toMatchObject({ isMayor: false, printedName: 'Νεανίδη Μαρία' });
    });

    it('keeps a visiting mayor out of the members, though the saved attendance names them', async () => {
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        expect(data.councilComposition!.members.map(m => m.personId)).toEqual(['y1', 'y2']);
        const rollCall = buildRollCall(data.councilComposition!, new Set(), data.administrativeBody?.type ?? null);
        expect([...rollCall.present, ...rollCall.absent].map(m => m.member.personId)).not.toContain('mayor');
    });
});

describe('getMinutesData — the full composition of a committee (#1152)', () => {
    const COMMITTEE = { id: 'committee', name: 'Δημοτική Επιτροπή', type: 'committee' };
    type Dates = { startDate?: Date | null; endDate?: Date | null };
    const role = (o: {
        name?: string | null; isHead?: boolean; cityId?: string | null; administrativeBodyId?: string | null; electedOrder?: number | null;
    } & Dates) => ({
        id: `r-${Math.random()}`, name: o.name ?? null, isHead: o.isHead ?? false, cityId: o.cityId ?? null, partyId: null,
        administrativeBodyId: o.administrativeBodyId ?? null, electedOrder: o.electedOrder ?? null,
        startDate: o.startDate ?? null, endDate: o.endDate ?? null, party: null, administrativeBody: null,
    });
    const regular = (electedOrder: number | null, dates: Dates = {}) => role({ administrativeBodyId: COMMITTEE.id, electedOrder, ...dates });
    const substitute = (electedOrder: number | null, dates: Dates = {}) => role({ name: 'Αναπληρωματικό Μέλος', administrativeBodyId: COMMITTEE.id, electedOrder, ...dates });
    const person = (id: string, name: string, roles: ReturnType<typeof role>[]) => ({ id, name, name_short: name, roles });

    const president = person('p', 'Σταύρος Προεδρίδης', [
        role({ name: 'Πρόεδρος', isHead: true, administrativeBodyId: COMMITTEE.id }),
        role({ name: 'Αντιδήμαρχος Τεχνικών Υπηρεσιών', cityId: CITY_ID }),
    ]);
    // Not in the order of the lines: the composition sorts by elected order.
    const members = [
        person('s2', 'Αντωνία Δελτά', [substitute(4)]),
        person('m2', 'Θωμάς Βητάς', [regular(2)]),
        person('s1', 'Ευσταθία Γαμμά', [substitute(3)]),
        person('m1', 'Ιωάννα Αλφαίου', [regular(1)]),
    ];
    const attendanceOf = (rows: Array<[string, string, 'PRESENT' | 'ABSENT']>) =>
        rows.map(([personId, name, status]) => ({ personId, status, person: { name } }));
    const WHOLE = {
        president: { personId: 'p', name: 'Προεδρίδης Σταύρος', office: 'Αντιδήμαρχος Τεχνικών Υπηρεσιών' },
        regularMembers: [{ personId: 'm1', name: 'Αλφαίου Ιωάννα' }, { personId: 'm2', name: 'Βητάς Θωμάς' }],
        substituteMembers: [{ personId: 's1', name: 'Γαμμά Ευσταθία' }, { personId: 's2', name: 'Δελτά Αντωνία' }],
    };

    const meetingOn = (dateTime: string, administrativeBody: object | null = COMMITTEE) => mockGetCouncilMeetingDirect.mockResolvedValue({
        id: MEETING_ID, cityId: CITY_ID, name: 'Συνεδρίαση', dateTime: new Date(dateTime), administrativeBody,
    });

    beforeEach(() => {
        jest.clearAllMocks();
        meetingOn('2026-12-16T18:00:00Z');
        mockGetCity.mockResolvedValue({ name: 'Ζωγράφου', name_municipality: 'Δήμος Ζωγράφου', timezone: 'Europe/Athens', logoImage: null, realm: 'greece', language: 'el', authorityType: 'municipality' });
        mockGetSubjectsForMeeting.mockResolvedValue([]);
        mockUtteranceFindMany.mockResolvedValue([]);
        mockGetPeopleOfCityForContent.mockResolvedValue([...members, president]);
    });

    afterEach(() => {
        mockGetPeopleOfCityForContent.mockResolvedValue([]);
        mockGetMeetingAttendance.mockResolvedValue([]);
    });

    // G2, first case
    it('lists a substitute who is not in the attendance, and a regular member who was absent', async () => {
        mockGetMeetingAttendance.mockResolvedValue(attendanceOf([
            ['p', 'Σταύρος Προεδρίδης', 'PRESENT'], ['m1', 'Ιωάννα Αλφαίου', 'PRESENT'], ['m2', 'Θωμάς Βητάς', 'ABSENT'],
        ]));
        const data = await getMinutesData(CITY_ID, MEETING_ID);

        // The roll call knows only the persons of the attendance.
        expect(data.councilComposition!.substituteMembers).toEqual([]);
        expect(data.committeeComposition).toEqual(WHOLE);
    });

    // G2, second case
    it('lists every member of a meeting with no attendance', async () => {
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        expect(data.committeeComposition).toEqual(WHOLE);
    });

    // G3
    it('lists the members on the date of the meeting', async () => {
        mockGetPeopleOfCityForContent.mockResolvedValue([
            ...members, president,
            person('later', 'Νίκος Ύστερος', [regular(5, { startDate: new Date('2027-01-01T00:00:00Z') })]),
            person('earlier', 'Μαρία Πρώην', [substitute(6, { endDate: new Date('2026-07-01T00:00:00Z') })]),
        ]);

        expect((await getMinutesData(CITY_ID, MEETING_ID)).committeeComposition).toEqual(WHOLE);

        meetingOn('2027-01-13T18:00:00Z');
        expect((await getMinutesData(CITY_ID, MEETING_ID)).committeeComposition!.regularMembers.map(m => m.personId))
            .toEqual(['m1', 'm2', 'later']);
    });

    it('lists a person with no elected order after the others, by name', async () => {
        mockGetPeopleOfCityForContent.mockResolvedValue([
            person('n2', 'Ζωή Ωμέγα', [regular(null)]), person('n1', 'Άννα Ψιλού', [regular(null)]), ...members, president,
        ]);
        const data = await getMinutesData(CITY_ID, MEETING_ID);
        expect(data.committeeComposition!.regularMembers.map(m => m.personId)).toEqual(['m1', 'm2', 'n1', 'n2']);
    });

    it('does not list a person with a role on another body only', async () => {
        mockGetPeopleOfCityForContent.mockResolvedValue([
            ...members, president, person('c1', 'Πέτρος Σύμβουλος', [role({ administrativeBodyId: 'council', electedOrder: 1 })]),
        ]);
        expect((await getMinutesData(CITY_ID, MEETING_ID)).committeeComposition).toEqual(WHOLE);
    });

    // G4, from the roles to the data
    it.each([
        ['the full title of a deputy mayor', role({ name: 'Αντιδήμαρχος Τεχνικών Υπηρεσιών', cityId: CITY_ID }), 'Αντιδήμαρχος Τεχνικών Υπηρεσιών'],
        ['the title of the mayor', role({ isHead: true, cityId: CITY_ID }), 'Δήμαρχος'],
    ])('gives the president %s as the office', async (_case, office, title) => {
        mockGetPeopleOfCityForContent.mockResolvedValue([
            ...members, person('p', 'Σταύρος Προεδρίδης', [role({ isHead: true, administrativeBodyId: COMMITTEE.id }), office]),
        ]);
        expect((await getMinutesData(CITY_ID, MEETING_ID)).committeeComposition!.president).toEqual({ personId: 'p', name: 'Προεδρίδης Σταύρος', office: title });
    });

    it('gives no office to a president who holds none in the city, or whose office ended before the meeting', async () => {
        const head = role({ isHead: true, administrativeBodyId: COMMITTEE.id });
        mockGetPeopleOfCityForContent.mockResolvedValue([...members, person('p', 'Σταύρος Προεδρίδης', [head])]);
        expect((await getMinutesData(CITY_ID, MEETING_ID)).committeeComposition!.president!.office).toBeNull();

        const ended = role({ name: 'Αντιδήμαρχος Παιδείας', cityId: CITY_ID, endDate: new Date('2026-02-27T00:00:00Z') });
        mockGetPeopleOfCityForContent.mockResolvedValue([...members, person('p', 'Σταύρος Προεδρίδης', [head, ended])]);
        expect((await getMinutesData(CITY_ID, MEETING_ID)).committeeComposition!.president!.office).toBeNull();
    });

    it('has no president when no role heads the committee on the date', async () => {
        mockGetPeopleOfCityForContent.mockResolvedValue(members);
        expect((await getMinutesData(CITY_ID, MEETING_ID)).committeeComposition).toEqual({ ...WHOLE, president: null });
    });

    it('is null for a body that is not a committee', async () => {
        meetingOn('2026-12-16T18:00:00Z', { id: COMMITTEE.id, name: 'Δημοτικό Συμβούλιο', type: 'council' });
        expect((await getMinutesData(CITY_ID, MEETING_ID)).committeeComposition).toBeNull();

        meetingOn('2026-12-16T18:00:00Z', null);
        expect((await getMinutesData(CITY_ID, MEETING_ID)).committeeComposition).toBeNull();
    });
});
