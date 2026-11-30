/** @jest-environment node */

/**
 * The transcript and the minutes that a municipality receives, part by part
 * (#1036). The snapshot holds the parts as the two generators wrote them
 * before the document builder. A change to how the documents are built must
 * leave this file and its snapshot as they are.
 *
 * `docProps/core.xml` holds the properties of the file (title, description,
 * creator, last author). No page of the document prints them. It also holds
 * the two times of the render, which `partsOf` masks. The document builder
 * changed that one part: the description is the name of the template, the last
 * author is OpenCouncil in both files, and the subject and the keywords are gone.
 */
const mockGetCouncilMeeting = jest.fn();
const mockGetTranscript = jest.fn();
const mockGetCity = jest.fn();
const mockGetPeopleOfCityForContent = jest.fn();
jest.mock('@/lib/db/meetings', () => ({ getCouncilMeeting: (...a: unknown[]) => mockGetCouncilMeeting(...a) }));
jest.mock('@/lib/db/transcript', () => ({ getTranscript: (...a: unknown[]) => mockGetTranscript(...a) }));
jest.mock('@/lib/db/cities', () => ({ getCity: (...a: unknown[]) => mockGetCity(...a) }));
jest.mock('@/lib/db/people', () => ({ getPeopleOfCityForContent: (...a: unknown[]) => mockGetPeopleOfCityForContent(...a) }));
// No body of these tests has a template of its own: each prints the document of its kind.
jest.mock('@/lib/db/prisma', () => ({ __esModule: true, default: { documentSendSetting: { findFirst: jest.fn().mockResolvedValue(null) } } }));
// The minutes of these tests come from fixtures, not from the database.
jest.mock('@/lib/minutes/getMinutesData', () => ({ getMinutesData: jest.fn() }));
jest.mock('next-intl/server', () => ({
    getTranslations: (o: { locale: string; namespace: string }) =>
        jest.requireActual('../../../../tests/helpers/catalog').getTranslationsFromCatalog(o),
}));

import { generateMeetingDocxBuffer, generateMinutesDocxBuffer } from '@/lib/export/meetings-server';
import type { MinutesData, MinutesMember, MinutesSpeakerEntry, MinutesSubject } from '@/lib/minutes/types';
import { committeeWithSubstitute, councilWithAbsentPresident, youthCouncilWithAbsentMember } from '@/lib/minutes/__tests__/rollCallFixtures';
import { docxParts } from '../../../../tests/helpers/docx';

const LOGO_URL = 'https://data.example/logos/argos.png';

/** The first bytes of a PNG that is 300 pixels wide and 100 high. The title page reads the size and nothing else. */
const WIDE_PNG = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]),
    Buffer.from([0, 0, 1, 44, 0, 0, 0, 100, 8, 6, 0, 0, 0]),
]);

beforeEach(() => {
    jest.spyOn(global, 'fetch').mockImplementation(async input => {
        if (String(input) !== LOGO_URL) throw new Error(`Unexpected fetch of ${String(input)}`);
        return new Response(new Uint8Array(WIDE_PNG));
    });
});

afterEach(() => { jest.restoreAllMocks(); });

/**
 * The parts with one tag on a line, so that a difference shows as a few lines.
 * Two kinds of id change from one render to the next. The library numbers the
 * drawings across every document of a process: the numbers here start again
 * at 1 in each document. It gives each external link a random id: the ids here
 * are «rIdLink1», «rIdLink2» in the order of the parts.
 * The times of the render in `docProps/core.xml` change too: each is «time» here.
 */
async function partsOf(docx: Buffer): Promise<Record<string, string>> {
    const parts = await docxParts(docx);
    const links = new Map<string, string>();
    return Object.fromEntries(Object.entries(parts).sort(([a], [b]) => a.localeCompare(b)).map(([name, xml]) => {
        let drawing = 0;
        const stable = xml
            .replace(/<wp:docPr id="\d+"/g, () => `<wp:docPr id="${++drawing}"`)
            .replace(/rId[a-z0-9_-]{21}/g, id => links.get(id) ?? links.set(id, `rIdLink${links.size + 1}`).get(id)!)
            .replace(/(<dcterms:(?:created|modified)[^>]*>)[^<]*/g, '$1«time»');
        return [name, stable.replace(/></g, '>\n<')];
    }));
}

const member = (personId: string, name: string, party: string | null, isPartyHead = false): MinutesMember =>
    ({ personId, name, party, partyLabel: party && isPartyHead ? `${party}, Επικεφαλής` : party });

const speech = (speakerName: string, text: string, timestamp: number, over: Partial<MinutesSpeakerEntry> = {}): MinutesSpeakerEntry =>
    ({ type: 'speaker', speakerName, party: null, partyLabel: null, role: null, text, timestamp, ...over });

const subject = (over: Partial<MinutesSubject>): MinutesSubject => ({
    subjectId: 'subject',
    agendaItemIndex: null,
    agendaSectionIndex: null,
    nonAgendaReason: null,
    withdrawn: false,
    withdrawnOrNoDecisionSetByOffice: false,
    noDecision: false,
    name: 'Θέμα',
    discussedWith: null,
    discussedElsewhere: null,
    decision: null,
    presidedBy: null,
    attendance: null,
    voteResult: null,
    discussion: { kind: 'none', seconds: 0, start: null },
    preDiscussionEntries: [],
    transcriptEntries: [],
    ...over,
});

const noVoters = { forMembers: [], againstMembers: [], abstainMembers: [], presentMembers: [], didNotVoteMembers: [], absentMembers: [] };

const mayor = member('mayor', 'Ρούσσος Σίμος', 'Χαλάνδρι Ανάσα');
const president = member('p1', 'Καραγιάννη Τάνια', 'Χαλάνδρι Ανάσα');
const head = member('p2', 'Λαμπρόπουλος Παναγιώτης', 'Νέα Πορεία', true);
const independent = member('p3', 'Παπαγιαννάκη Νίκη', null);
const late = member('p4', 'Δημάκης Γιώργος', 'Νέα Πορεία');

/** A council meeting that prints every part of the minutes at least once. */
function fullMinutes(): MinutesData {
    return {
        city: { name: 'Άργος', name_municipality: 'Δήμος Άργους-Μυκηνών', timezone: 'Europe/Athens', logoImage: LOGO_URL, realm: 'greece', authorityType: 'municipality' },
        meeting: { id: 'jul21_2026', cityId: 'argos', name: '12η Τακτική', dateTime: '2026-07-21T15:30:00.000Z' },
        administrativeBody: { name: 'Δημοτικό Συμβούλιο', type: 'council' },
        councilComposition: {
            mayor: { name: mayor.name, personId: mayor.personId, note: null },
            president: { name: president.name, personId: president.personId },
            members: [president, head, independent, late],
            substituteMembers: [],
        },
        absentMembers: [late],
        preambleEntries: [
            speech('Τ. Καραγιάννη', 'Καλησπέρα σας. Αρχίζει η συνεδρίαση.', 4, { party: 'Χαλάνδρι Ανάσα', partyLabel: 'Χαλάνδρι Ανάσα', role: 'Πρόεδρος' }),
        ],
        attendanceChanges: [
            { personId: late.personId, name: late.name, type: 'arrival', atSubject: { id: 'budget', name: 'Έγκριση προϋπολογισμού', agendaItemIndex: 1, nonAgendaReason: null, outOfAgendaIndex: null } },
            { personId: independent.personId, name: independent.name, type: 'departure', anchorLabel: 'στις 19:45', atSubject: { id: 'road', name: 'Ασφαλτόστρωση', agendaItemIndex: 2, nonAgendaReason: null, outOfAgendaIndex: null } },
        ],
        discussionOrderLabel: '2, 1, 3',
        proceduralVotes: [{ subjectId: 'urgent', timestamp: 30 }],
        subjects: [
            subject({
                subjectId: 'question',
                nonAgendaReason: 'beforeAgenda',
                name: 'Ερώτηση για τον φωτισμό',
                transcriptEntries: [speech('Ν. Παπαγιαννάκη', 'Πότε αλλάζουν οι λαμπτήρες;', 40)],
            }),
            subject({
                subjectId: 'urgent',
                nonAgendaReason: 'outOfAgenda',
                name: 'Κατεπείγουσα επισκευή σχολείου',
                decision: { decisionNumber: '201/2026', protocolNumber: null, excerpt: null, references: null, voteResultPhrase: 'Ομόφωνα', unread: false },
                voteResult: { ...noVoters, fromPhraseOnly: true, outcome: 'unanimous', phrase: 'Ομόφωνα' },
            }),
            subject({
                subjectId: 'road',
                agendaItemIndex: 2,
                name: 'Ασφαλτόστρωση',
                discussedWith: { id: 'budget', name: 'Έγκριση προϋπολογισμού', agendaItemIndex: 1, nonAgendaReason: null },
                decision: { decisionNumber: '203/2026', protocolNumber: '9912', excerpt: null, references: null, voteResultPhrase: 'Με τρεις (3) θετικές ψήφους', unread: false },
                voteResult: { ...noVoters, againstMembers: [head], fromPhraseOnly: true, outcome: null, phrase: 'Με τρεις (3) θετικές ψήφους' },
            }),
            subject({
                subjectId: 'budget',
                agendaItemIndex: 1,
                agendaSectionIndex: 1,
                name: 'Έγκριση προϋπολογισμού',
                discussedElsewhere: [
                    { subjectId: 'road', name: 'Ασφαλτόστρωση', agendaItemIndex: 2 },
                    { subjectId: 'urgent', name: 'Κατεπείγουσα επισκευή σχολείου', agendaItemIndex: null },
                ],
                decision: {
                    decisionNumber: '202/2026',
                    protocolNumber: '9911',
                    excerpt: 'Εγκρίνει **κατά πλειοψηφία** τον προϋπολογισμό.\n\n- Έσοδα: 10 εκατ.\n- Έξοδα: 10 εκατ.',
                    references: '- Ν. 3852/2010',
                    voteResultPhrase: 'κατά πλειοψηφία', unread: false,
                },
                voteResult: {
                    forMembers: [president, late],
                    againstMembers: [head],
                    abstainMembers: [independent],
                    presentMembers: [],
                    didNotVoteMembers: [],
                    absentMembers: [],
                    fromPhraseOnly: false,
                    passed: true,
                    isUnanimous: false,
                },
                preDiscussionEntries: [speech('SPEAKER_07', 'Ένα λεπτό, κύριε Πρόεδρε.', 95)],
                transcriptEntries: [
                    speech('Π. Λαμπρόπουλος', 'Ο προϋπολογισμός δεν έχει έργα.', 100, { party: 'Νέα Πορεία', partyLabel: 'Νέα Πορεία, Επικεφαλής' }),
                    { type: 'cross-subject', direction: 'start', subject: { id: 'road', name: 'Ασφαλτόστρωση' } },
                    speech('Σ. Ρούσσος', 'Η ασφαλτόστρωση αρχίζει τον Σεπτέμβριο.', 160, { party: 'Χαλάνδρι Ανάσα', partyLabel: 'Χαλάνδρι Ανάσα', role: 'Δήμαρχος' }),
                    { type: 'cross-subject', direction: 'end', subject: { id: 'budget', name: 'Έγκριση προϋπολογισμού' } },
                    speech('Τ. Καραγιάννη', 'Ψηφίζουμε.', 3725, { role: 'Πρόεδρος' }),
                ],
            }),
            subject({ subjectId: 'parking', agendaItemIndex: 3, name: 'Θέσεις στάθμευσης', withdrawn: true }),
            subject({ subjectId: 'report', agendaItemIndex: 4, name: 'Ενημέρωση για τα έργα' }),
        ],
        epilogueEntries: [speech('Τ. Καραγιάννη', 'Λύεται η συνεδρίαση.', 3800, { role: 'Πρόεδρος' })],
    };
}

/** No logo, no body, no roll call and no subject: the least that the minutes print. */
function emptyMinutes(): MinutesData {
    return {
        ...fullMinutes(),
        city: { ...fullMinutes().city, logoImage: null },
        administrativeBody: null,
        councilComposition: null,
        absentMembers: null,
        preambleEntries: [],
        attendanceChanges: [],
        discussionOrderLabel: null,
        proceduralVotes: [],
        subjects: [],
        epilogueEntries: [],
    };
}

describe('the minutes', () => {
    it('are the same document, every part', async () => {
        expect(await partsOf(await generateMinutesDocxBuffer(fullMinutes()))).toMatchSnapshot();
    });

    it.each([
        ['with nothing but the title page', emptyMinutes],
        ['of a committee the mayor presides', committeeWithSubstitute],
        ['of a council with the president absent', councilWithAbsentPresident],
        ['of a youth council', youthCouncilWithAbsentMember],
    ])('print the same body %s', async (_name, data) => {
        const parts = await partsOf(await generateMinutesDocxBuffer(data()));
        expect(parts['word/document.xml']).toMatchSnapshot();
    });
});

describe('the transcript', () => {
    const councilRole = (over: Record<string, unknown>) => ({
        id: 'role', personId: 'person', cityId: null, partyId: null, party: null,
        administrativeBodyId: 'council', administrativeBody: { type: 'council' },
        isHead: false, name: null, name_en: null, startDate: null, endDate: null, rank: null,
        ...over,
    });
    const party = { id: 'party-1', name: 'Νέα Πορεία', name_short: 'ΝΠ' };

    beforeEach(() => {
        mockGetCouncilMeeting.mockResolvedValue({
            id: 'jul21_2026', cityId: 'argos', name: null, name_en: null, kind: 'ordinary', urgent: false, sessionNumber: 12,
            dateTime: new Date('2026-07-21T15:30:00.000Z'),
        });
        mockGetCity.mockResolvedValue({ id: 'argos', name_municipality: 'Δήμος Άργους-Μυκηνών', timezone: 'Europe/Athens', realm: 'greece', language: 'el' });
        mockGetPeopleOfCityForContent.mockResolvedValue([
            {
                id: 'p1', name: 'Τάνια Καραγιάννη', name_short: 'Τ. Καραγιάννη',
                roles: [councilRole({ id: 'chair', personId: 'p1', isHead: true })],
            },
            {
                id: 'p2', name: 'Παναγιώτης Λαμπρόπουλος', name_short: null,
                roles: [
                    councilRole({ id: 'seat', personId: 'p2' }),
                    councilRole({ id: 'party', personId: 'p2', administrativeBodyId: null, administrativeBody: null, partyId: party.id, party, isHead: true }),
                ],
            },
        ]);
        mockGetTranscript.mockResolvedValue([
            { id: 's1', startTimestamp: 4, speakerTag: { personId: 'p1', label: 'SPEAKER_00' }, utterances: [{ text: 'Καλησπέρα σας.' }, { text: 'Αρχίζει η συνεδρίαση.' }] },
            { id: 's2', startTimestamp: 100, speakerTag: { personId: 'p2', label: 'SPEAKER_01' }, utterances: [{ text: 'Ο προϋπολογισμός δεν έχει έργα.' }] },
            { id: 's3', startTimestamp: 3725, speakerTag: { personId: null, label: 'SPEAKER_07' }, utterances: [{ text: 'Ένα λεπτό, κύριε Πρόεδρε.' }] },
        ]);
    });

    it('is the same document, every part', async () => {
        expect(await partsOf(await generateMeetingDocxBuffer('argos', 'jul21_2026'))).toMatchSnapshot();
    });
});
