import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { MeetingDecisionsPage } from '../MeetingDecisionsPage';
import { TranscriptOptionsProvider } from '../../options/OptionsContext';
import { getPollingHistoryForMeeting, requestPollDecisions } from '@/lib/actions/decisions';
import type { DecisionConventions } from '@/lib/decisionConventions';
import { readAdaLookup } from '@/lib/actions/adaLookups';
import admin from '../../../../../messages/el/admin.json';
import decisionsTable from '../../../../../messages/el/decisionsTable.json';
import el from '../../../../../messages/el.json';
import type { MinutesData, MinutesJson, MinutesMember } from '@/lib/minutes/types';
import type { DerivationOutput, Issue } from '@/lib/derivation/types';
import type { DocumentState } from '@/lib/documents/status';
import type { AuthorityType } from '@prisma/client';
import { committeeWithSubstitute, councilWithAbsentPresident } from '@/lib/minutes/__tests__/rollCallFixtures';

/**
 * The page's own state, driven through the real table and the real card.
 *
 * Everything below the page is the production component; only the two module
 * boundaries the page cannot reach in jsdom are replaced — the meeting data
 * context (a Prisma-shaped payload the page only reads) and the poll server
 * actions (which open a Prisma client). The decisions route answers from a
 * small in-memory store, so a write and the refetch that follows it tell the
 * page the same story a real server would.
 */

const CITY_ID = 'chania';
const MEETING_ID = 'm-2026-07-23';

interface StoreCandidate {
    id: string;
    ada: string;
    decisionNumber: string | null;
    title: string;
    pdfUrl: string;
    subjectId: string | null;
    confidence: number | null;
    reasoning: string | null;
    readStatus: string;
    conflict: { subjectId: string; subjectName: string } | null;
    publishDate: string | null;
    meetingDate: string | null;
}

const candidate = (over: Partial<StoreCandidate> = {}): StoreCandidate => ({
    id: 'cand-1',
    ada: 'ΨΞΚ1ΩΗΔ-Α1Β',
    decisionNumber: '637/2026',
    title: 'Παροχή εντολής σε δικηγόρο',
    pdfUrl: 'https://diavgeia.gov.gr/doc/ΨΞΚ1ΩΗΔ-Α1Β',
    subjectId: 's2',
    confidence: 0.9,
    reasoning: null,
    readStatus: 'ok',
    conflict: null,
    publishDate: '2026-07-24',
    meetingDate: '2026-07-23T00:00:00.000Z',
    ...over,
});

const linkedDecision = (subjectId: string, number: string) => ({
    id: `dec-${subjectId}`,
    subjectId,
    ada: `ΑΔΑ-${subjectId}`,
    decisionNumber: number,
    protocolNumber: null,
    title: `Απόφαση ${number}`,
    pdfUrl: `https://diavgeia.gov.gr/doc/ΑΔΑ-${subjectId}`,
    excerpt: null,
    references: null,
    extractorVersion: '4' as string | null,
    candidateBacked: true,
    createdBy: null as { name: string; email: string } | null,
});

/** One subject's extracted attendance and votes, as the route sends them. */
interface StoreExtracted {
    subjectId: string;
    attendance: { personId: string; personName: string; status: string }[];
    votes: { personId: string; personName: string; voteType: string }[];
}

/** The decisions route's state for one test, and the calls made against it. */
interface Store {
    decisions: ReturnType<typeof linkedDecision>[];
    extractedData: StoreExtracted[];
    candidates: StoreCandidate[];
    dismissed: Set<string>;
    posts: { action: string; candidateId?: string; subjectId?: string }[];
    /** When set, every write answers with this instead of succeeding. */
    failWrite: { status: number; body: unknown } | null;
    /** What the minutes route answers; null answers 404, as when the minutes do not load. */
    minutes: MinutesData | MinutesJson | null;
    /** What the derivation says about the meeting, as the route sends it to a superadmin. */
    derivation?: DerivationOutput;
}

let store: Store;

const mockMeetingData = {
    meeting: {
        id: MEETING_ID,
        cityId: CITY_ID,
        name: 'Τακτική συνεδρίαση',
        dateTime: '2026-07-23T17:00:00.000Z',
        scheduleStatus: 'scheduled',
        administrativeBodyId: null,
        administrativeBody: null,
    },
    city: { id: CITY_ID, diavgeiaUid: '50026', timezone: 'Europe/Athens', authorityType: 'municipality' as AuthorityType },
    people: [],
    parties: [],
    getPerson: (_id: string): { name: string } | undefined => undefined,
    subjects: [
        { id: 's1', name: 'Έγκριση απολογισμού', agendaItemIndex: 1, agendaItemTitle: null, nonAgendaReason: null, withdrawn: false, description: null },
        { id: 's2', name: 'Παροχή εντολής σε δικηγόρο', agendaItemIndex: 2, agendaItemTitle: null, nonAgendaReason: null, withdrawn: false, description: null },
    ],
};

// react-markdown ships ESM only and jest's transform skips node_modules.
// The page never asserts on rendered markdown, so the text is enough.
jest.mock('react-markdown', () => ({
    __esModule: true,
    default: ({ children }: { children: string }) => <span>{children}</span>,
}));

// The page raises a toast for a failure with no place of its own, and no
// Toaster is mounted here — the call itself is what the test can read.
const mockToast = jest.fn();
const mockGetMeetingEntry = jest.fn();
jest.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mockToast }) }));

jest.mock('@/components/meetings/CouncilMeetingDataContext', () => ({
    useCouncilMeetingData: () => mockMeetingData,
}));

/** The poll the status watch reports as running; a test sets it to play another poll. */
let mockPendingTaskId: string | null = null;

jest.mock('@/lib/actions/decisions', () => ({
    getPollingHistoryForMeeting: jest.fn(async () => ({
        totalPolls: 0,
        firstPollAt: null,
        lastPollAt: null,
        currentTier: null,
        currentTierLabel: null,
        nextPollEligible: null,
        pendingTaskId: mockPendingTaskId,
    })),
    requestPollDecisions: jest.fn(async () => ({ status: 'started', taskId: 't1' })),
    resolveCandidateConflict: jest.fn(async () => 'noop'),
}));

jest.mock('@/lib/actions/adaLookups', () => ({ readAdaLookup: jest.fn() }));
// The entry's Server Actions load next/cache, which jsdom cannot; the entry mode has its own tests.
const mockSetNoOutOfAgendaItems = jest.fn();
const mockSaveAttendance = jest.fn();
const mockAddOutOfAgendaItem = jest.fn();
const mockRemoveOutOfAgendaItem = jest.fn();
const mockSaveItemTitle = jest.fn();
jest.mock('@/lib/actions/meetingEntry', () => ({
    getMeetingEntry: (...a: unknown[]) => mockGetMeetingEntry(...a),
    setNoOutOfAgendaItems: (...a: unknown[]) => mockSetNoOutOfAgendaItems(...a),
    addOutOfAgendaItem: (...a: unknown[]) => mockAddOutOfAgendaItem(...a), saveItemEntry: jest.fn(), clearItemEntry: jest.fn(),
    saveItemTitle: (...a: unknown[]) => mockSaveItemTitle(...a),
    saveAttendance: (...a: unknown[]) => mockSaveAttendance(...a), removeOutOfAgendaItem: (...a: unknown[]) => mockRemoveOutOfAgendaItem(...a), setDecisionsTableProtocolNumber: jest.fn(),
}));
// The send button of the minutes line refreshes the router after a send
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
// The minutes line's send button reaches the server action; the page tests never send
const mockGetDocumentState = jest.fn(async (..._args: unknown[]): Promise<DocumentState | null> => null);
jest.mock('@/lib/actions/documentSends', () => ({ previewDocumentSend: jest.fn(), sendDocumentNow: jest.fn(), getDocumentState: (...a: unknown[]) => mockGetDocumentState(...a) }));

// LinkOrDrop uploads through the network; here it is a plain URL field.
jest.mock('@/components/ui/link-or-drop', () => ({
    LinkOrDrop: ({ value, onChange, id }: { value: string; onChange: (e: { target: { value: string } }) => void; id?: string }) =>
        <input id={id} value={value} onChange={e => onChange({ target: { value: e.target.value } })} />,
}));

const mockRequestPoll = requestPollDecisions as jest.MockedFunction<typeof requestPollDecisions>;
const mockReadAdaLookup = readAdaLookup as jest.MockedFunction<typeof readAdaLookup>;

const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

const fetchMock = jest.fn();
const originalFetch = global.fetch;

beforeEach(() => {
    // The production state: the entry always loads, and here the office entered nothing.
    mockGetMeetingEntry.mockReset();
    mockGetMeetingEntry.mockResolvedValue({ protocolNumber: null, noOutOfAgendaItems: false, summarized: false, rollCall: [], changes: [], discussionOrder: [], discussionOrderKnown: false, orderByNumbers: false, picks: {} });
    mockSetNoOutOfAgendaItems.mockReset();
    mockSaveAttendance.mockReset();
    mockAddOutOfAgendaItem.mockReset();
    mockRemoveOutOfAgendaItem.mockReset();
    mockSaveItemTitle.mockReset();
    mockPendingTaskId = null;
    store = { decisions: [], extractedData: [], candidates: [], dismissed: new Set(), posts: [], failWrite: null, minutes: null };
    mockToast.mockClear();
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
        if (url.includes('/minutes')) return store.minutes ? json(store.minutes) : { ok: false, status: 404, json: async () => ({}) };
        const method = init?.method ?? 'GET';
        if (method === 'GET') {
            return json({
                decisions: store.decisions,
                extractedData: store.extractedData,
                candidates: store.candidates.filter(c => !store.dismissed.has(c.id)),
                derivation: store.derivation,
            });
        }
        const body = JSON.parse(init?.body ?? '{}') as { action: string; candidateId?: string; subjectId?: string };
        store.posts.push(body);
        if (store.failWrite) {
            const { status, body: payload } = store.failWrite;
            return { ok: false, status, json: async () => payload };
        }
        if (body.action === 'dismissCandidate' && body.candidateId) store.dismissed.add(body.candidateId);
        if (body.action === 'undismissCandidate' && body.candidateId) store.dismissed.delete(body.candidateId);
        if (body.action === 'assignCandidate' && body.candidateId && body.subjectId) {
            const picked = store.candidates.find(c => c.id === body.candidateId);
            store.candidates = store.candidates.filter(c => c.id !== body.candidateId);
            store.decisions = [...store.decisions, linkedDecision(body.subjectId, picked?.decisionNumber ?? '—')];
        }
        return json({ ok: true });
    });
    global.fetch = fetchMock;
});

afterAll(() => { global.fetch = originalFetch; });

/** A records keeper's page, or a superadmin's with `cityAdmin`: the superadmin may also send the documents. */
const renderPage = async (cityAdmin = false, minutesSend: DocumentState | null = null) => {
    render(
        <NextIntlClientProvider locale="el" messages={{ admin, decisionsTable, Subject: el.Subject, Common: el.Common }}>
            <TranscriptOptionsProvider rights={['records.read', 'records.edit', 'minutes.export']} canCreateHighlights={false}>
                <MeetingDecisionsPage cityAdmin={cityAdmin} isSuperAdmin={cityAdmin} bodySettings={null} minutesSend={minutesSend} />
            </TranscriptOptionsProvider>
        </NextIntlClientProvider>,
    );
    await screen.findByRole('table', { name: 'Πίνακας αποφάσεων' });
};

const postsOf = (action: string) => store.posts.filter(p => p.action === action);

describe('MeetingDecisionsPage — the minutes of a region (#993)', () => {
    afterEach(() => { mockMeetingData.city.authorityType = 'municipality'; });

    it('offers the document of a municipality', async () => {
        await renderPage();

        expect(screen.getByRole('button', { name: admin.decisionsPage.previewMinutes })).toBeInTheDocument();
        expect(screen.queryByText(admin.decisionsPage.rail.regionMinutes)).not.toBeInTheDocument();
    });

    it('offers no document of a region, and says so', async () => {
        mockMeetingData.city.authorityType = 'region';
        await renderPage();

        expect(screen.getByText(admin.decisionsPage.rail.regionMinutes)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: admin.decisionsPage.previewMinutes })).not.toBeInTheDocument();
    });
});

describe('MeetingDecisionsPage — a viewer', () => {
    it('reads the table, asks for no minutes, and answers nothing', async () => {
        store.candidates = [candidate()];
        render(
            <NextIntlClientProvider locale="el" messages={{ admin, decisionsTable, Subject: el.Subject, Common: el.Common }}>
                <TranscriptOptionsProvider rights={['records.read']} canCreateHighlights={false}>
                    <MeetingDecisionsPage cityAdmin={false} isSuperAdmin={false} bodySettings={null} minutesSend={null} />
                </TranscriptOptionsProvider>
            </NextIntlClientProvider>,
        );
        await screen.findByRole('table', { name: 'Πίνακας αποφάσεων' });
        await screen.findByText(/637\/2026/);

        expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/minutes'))).toBe(false);
        expect(screen.queryByText('Προεπισκόπηση')).not.toBeInTheDocument();
        for (const name of ['Συμπλήρωση αριθμού', 'Όχι', 'Ναι, είναι αυτή', 'Έλεγχος τώρα']) {
            expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
        }
    });
});

describe('MeetingDecisionsPage — the values that the fixed sentences of the minutes print without (#1036)', () => {
    const sentences = admin.MinutesFixedSentences;

    it('names on the minutes card each value that the route says is missing', async () => {
        store.minutes = { ...committeeWithSubstitute(), missingFixedValues: ['invitationProtocol', 'sessionNumber'] };
        await renderPage();

        const list = (await screen.findByText(sentences.title)).parentElement!;
        expect(within(list).getAllByRole('listitem').map(item => item.textContent))
            .toEqual([sentences.values.invitationProtocol, sentences.values.sessionNumber]);
    });

    it('says nothing when the document of the body prints each value', async () => {
        store.minutes = { ...committeeWithSubstitute(), missingFixedValues: [] };
        await renderPage();

        await screen.findByText('Παρουσίες');
        expect(screen.queryByText(sentences.title)).not.toBeInTheDocument();
    });
});

describe('MeetingDecisionsPage — rejecting a proposal and taking it back from the receipt', () => {
    it('drops the receipt on the first undo and sends no second undismiss', async () => {
        store.candidates = [candidate()];
        await renderPage();

        await userEvent.click(await screen.findByRole('button', { name: 'Όχι' }));

        const receiptUndo = await screen.findByRole('button', {
            name: 'Αναίρεση: Η πρόταση για την απόφαση 637/2026 απορρίφθηκε.',
        });
        expect(postsOf('dismissCandidate')).toHaveLength(1);

        await userEvent.click(receiptUndo);

        // The receipt has to go: the card never drops one on its own, so a
        // receipt left on screen keeps offering an undo the server would
        // reject as "Candidate is not dismissed".
        await waitFor(() => expect(screen.queryByText(/Η πρόταση για την απόφαση 637\/2026 απορρίφθηκε/)).not.toBeInTheDocument());
        expect(postsOf('undismissCandidate')).toHaveLength(1);
        expect(screen.queryByRole('button', { name: /^Αναίρεση: / })).not.toBeInTheDocument();

        // The proposal is back on its row, which is what an undo means here.
        expect(await screen.findByRole('button', { name: 'Ναι, είναι αυτή' })).toBeInTheDocument();
        expect(store.posts).toHaveLength(2);
    });
});

describe('MeetingDecisionsPage — the missing filter when the last missing row is filled', () => {
    it('returns to the full table instead of an empty one', async () => {
        store.decisions = [linkedDecision('s1', '640/2026')];
        store.candidates = [candidate()];
        await renderPage();

        await userEvent.click(await screen.findByRole('button', { name: /Εκκρεμούν/ }));
        expect(screen.queryByText('Έγκριση απολογισμού')).not.toBeInTheDocument();

        await userEvent.click(await screen.findByRole('button', { name: 'Ναι, είναι αυτή' }));

        // With nothing missing the table hides its chips, so a filter left on
        // 'missing' would render the whole Πίνακας as "nothing matches" with
        // no control to get back.
        await waitFor(() => expect(screen.getByText('Έγκριση απολογισμού')).toBeInTheDocument());
        expect(screen.queryByText('Κανένα θέμα δεν ταιριάζει σε αυτό το φίλτρο.')).not.toBeInTheDocument();
        expect(screen.getByText('Παροχή εντολής σε δικηγόρο')).toBeInTheDocument();
    });
});

describe('MeetingDecisionsPage — a write the server refuses', () => {
    it('names the subject that holds the ΑΔΑ, and sends the same write again on retry', async () => {
        store.candidates = [candidate({ subjectId: null, confidence: null })];
        store.failWrite = {
            status: 409,
            body: {
                error: 'This decision is already linked to another subject',
                code: 'adaLinkedElsewhere',
                subjectId: 's2',
            },
        };
        await renderPage();

        await userEvent.click((await screen.findAllByRole('button', { name: 'Συμπλήρωση' }))[0]);
        await userEvent.click(await screen.findByRole('button', { name: /^Σύνδεση της απόφασης 637\/2026 με το θέμα 1$/ }));

        // Without the cause the clerk retries forever: the panel's own sentence
        // says only that nothing was saved.
        expect(await screen.findByText(/ήδη συνδεδεμένη με το θέμα 2/)).toBeInTheDocument();
        expect(screen.queryByText(/already linked/)).not.toBeInTheDocument();
        expect(postsOf('assignCandidate')).toHaveLength(1);

        await userEvent.click(screen.getByRole('button', { name: 'Δοκιμή ξανά' }));

        await waitFor(() => expect(postsOf('assignCandidate')).toHaveLength(2));
    });

    it('keeps an unrecognised server sentence out of the toast', async () => {
        store.candidates = [candidate()];
        store.failWrite = { status: 500, body: { error: 'Prisma connection pool timeout' } };
        await renderPage();

        await userEvent.click(await screen.findByRole('button', { name: 'Ναι, είναι αυτή' }));

        await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Η αλλαγή δεν αποθηκεύτηκε',
            description: 'Δοκιμάστε ξανά σε λίγο.',
        })));
    });
});

describe('MeetingDecisionsPage — receipts on a long session', () => {
    it('keeps the last few and lets the older ones go', async () => {
        const numbers = ['601/2026', '602/2026', '603/2026', '604/2026', '605/2026'];
        store.candidates = numbers.map((decisionNumber, i) => candidate({
            id: `cand-${i}`,
            ada: `ΑΔΑ-${i}`,
            decisionNumber,
            subjectId: null,
            confidence: null,
        }));
        await renderPage();

        await userEvent.click(await screen.findByRole('button', { name: 'Εμφάνιση' }));
        for (const number of numbers) {
            await userEvent.click(await screen.findByRole('button', {
                name: `Η απόφαση ${number} δεν αφορά τη συνεδρίαση`,
            }));
        }

        // Unbounded, these green lines push the Πίνακας off the screen for the
        // rest of the session, and nothing dismisses them.
        await waitFor(() => expect(screen.getAllByRole('button', { name: /^Αναίρεση: / })).toHaveLength(4));
        expect(screen.queryByRole('button', {
            name: 'Αναίρεση: Η απόφαση 601/2026 δεν αφορά τη συνεδρίαση.',
        })).not.toBeInTheDocument();
        expect(screen.getByRole('button', {
            name: 'Αναίρεση: Η απόφαση 605/2026 δεν αφορά τη συνεδρίαση.',
        })).toBeInTheDocument();
    });
});

describe('MeetingDecisionsPage — the vote behind the Αποτέλεσμα word', () => {
    it('puts the counts on the row itself, beside the word they belong to', async () => {
        // The word used to be a button that opened the side panel. The counts
        // are a companion to it now, and the panel stays for the document.
        store.decisions = [linkedDecision('s1', '640/2026')];
        store.extractedData = [{
            subjectId: 's1',
            attendance: [],
            votes: [
                { personId: 'p1', personName: 'Α. Παπαδόπουλος', voteType: 'FOR' },
                { personId: 'p2', personName: 'Β. Γεωργίου', voteType: 'FOR' },
                { personId: 'p3', personName: 'Γ. Νικολάου', voteType: 'AGAINST' },
            ],
        }];
        await renderPage();

        expect(await screen.findByText('Κατά πλειοψηφία')).toBeInTheDocument();
        expect(screen.getByText('2 υπέρ, 1 κατά')).toBeInTheDocument();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('reveals nothing when the document records no vote', async () => {
        store.decisions = [linkedDecision('s1', '640/2026')];
        await renderPage();

        expect(await screen.findByTitle('Το έγγραφο δεν αναφέρει ψηφοφορία')).toBeInTheDocument();
        expect(screen.queryByText(/υπέρ/)).not.toBeInTheDocument();
    });

    it('never says that a document nobody read records no vote', async () => {
        store.decisions = [{ ...linkedDecision('s1', '640/2026'), extractorVersion: null }];
        await renderPage(true);

        // No reading rules on this body: the row says why, and asks for nothing.
        expect(await screen.findByText('Δεν διαβάστηκε')).toHaveAttribute('title', expect.stringContaining('κανόνες ανάγνωσης'));
        expect(screen.queryByTitle('Το έγγραφο δεν αναφέρει ψηφοφορία')).not.toBeInTheDocument();
    });

    it('tells a clerk only that there is no result yet', async () => {
        store.decisions = [{ ...linkedDecision('s1', '640/2026'), extractorVersion: null }];
        await renderPage();

        expect(await screen.findByTitle('Δεν έχουμε ακόμη το αποτέλεσμα')).toBeInTheDocument();
        expect(screen.queryByText('Δεν διαβάστηκε')).not.toBeInTheDocument();
    });
});

describe('MeetingDecisionsPage — the declarations beside the vote', () => {
    const openSubjectSheet = async (number: string) => {
        await userEvent.click(await screen.findByRole('button', { name: number }));
        const sheet = await screen.findByRole('dialog');
        await userEvent.click(within(sheet).getByRole('button', { name: 'Στοιχεία απόφασης' }));
        return sheet;
    };
    const votesOf = (counts: Partial<Record<'FOR' | 'AGAINST' | 'PRESENT' | 'DID_NOT_VOTE', string[]>>) =>
        Object.entries(counts).flatMap(([voteType, names]) =>
            (names ?? []).map((personName, i) => ({ personId: `${voteType}-${i}`, personName, voteType })));

    it('names the ΠΑΡΩΝ member of a majority vote (Argos, 3η/2025, item 1: 16 for, 4 against, 1 ΠΑΡΩΝ)', async () => {
        store.decisions = [linkedDecision('s1', '640/2026')];
        store.extractedData = [{
            subjectId: 's1',
            attendance: [],
            votes: votesOf({
                FOR: Array.from({ length: 16 }, (_, i) => `Υπέρ ${i + 1}`),
                AGAINST: Array.from({ length: 4 }, (_, i) => `Κατά ${i + 1}`),
                PRESENT: ['Γρίβας Γρηγόρης'],
            }),
        }];
        await renderPage();

        const sheet = await openSubjectSheet('640/2026');
        // A declaration is not a vote: the outcome sentence keeps to the votes.
        expect(within(sheet).getByText('Κατά πλειοψηφία (16 υπέρ, 4 κατά)')).toBeInTheDocument();
        await userEvent.click(within(sheet).getByRole('button', { name: 'Παρών (1)' }));
        expect(within(sheet).getByText('Γρίβας Γρηγόρης')).toBeInTheDocument();
        expect(within(sheet).queryByRole('button', { name: /^Αποχή/ })).not.toBeInTheDocument();
    });

    it('names the ΠΑΡΩΝ and ΑΠΟΧΗ members of a unanimous vote', async () => {
        store.decisions = [linkedDecision('s1', '640/2026')];
        store.extractedData = [{
            subjectId: 's1',
            attendance: [],
            votes: votesOf({
                FOR: ['Α. Παπαδόπουλος', 'Β. Γεωργίου', 'Γ. Νικολάου'],
                PRESENT: ['Δ. Δημητρίου'],
                DID_NOT_VOTE: ['Ε. Ευαγγέλου', 'Ζ. Ζαχαρίου'],
            }),
        }];
        await renderPage();

        const sheet = await openSubjectSheet('640/2026');
        expect(within(sheet).getByText('Ομόφωνα (3 υπέρ)')).toBeInTheDocument();
        // The unanimous vote keeps its FOR list folded away, as before.
        expect(within(sheet).queryByRole('button', { name: /υπέρ\)$/ })).not.toBeInTheDocument();
        await userEvent.click(within(sheet).getByRole('button', { name: 'Παρών (1)' }));
        expect(within(sheet).getByText('Δ. Δημητρίου')).toBeInTheDocument();
        await userEvent.click(within(sheet).getByRole('button', { name: 'Αποχή (2)' }));
        expect(within(sheet).getByText('Ε. Ευαγγέλου, Ζ. Ζαχαρίου')).toBeInTheDocument();
    });
});

describe('MeetingDecisionsPage — a decision set aside', () => {
    it('keeps the receipt’s decision inspectable, and still takes the answer back', async () => {
        store.candidates = [candidate({ subjectId: null, confidence: null })];
        await renderPage();

        await userEvent.click(await screen.findByRole('button', { name: 'Εμφάνιση' }));
        await userEvent.click(await screen.findByRole('button', {
            name: 'Η απόφαση 637/2026 δεν αφορά τη συνεδρίαση',
        }));

        // The route stops sending a dismissed candidate, so without the page
        // holding on to it the identifier on the receipt had nothing to open.
        await userEvent.click(await screen.findByRole('button', { name: 'Άνοιγμα της απόφασης 637/2026' }));
        const sheet = await screen.findByRole('dialog');
        expect(within(sheet).getByText(/Παροχή εντολής σε δικηγόρο/)).toBeInTheDocument();

        await userEvent.click(within(sheet).getByRole('button', { name: 'Κλείσιμο' }));
        await userEvent.click(screen.getByRole('button', {
            name: 'Αναίρεση: Η απόφαση 637/2026 δεν αφορά τη συνεδρίαση.',
        }));

        await waitFor(() => expect(postsOf('undismissCandidate')).toHaveLength(1));
        expect(screen.queryByRole('button', { name: /^Αναίρεση: / })).not.toBeInTheDocument();
    });
});

describe('MeetingDecisionsPage — where the decisions come from', () => {
    it('names the organization id in the card footer, for a city admin too', async () => {
        // The ids used to sit inside the superadmin-only rail block, which is
        // where a city admin cannot read them. A named link then replaced them
        // with prose, which hid them from everyone. They now continue the
        // last-check sentence, each id still its own link.
        await renderPage();
        const link = screen.getByRole('link', { name: 'στον οργανισμό 50026 (ανοίγει σε νέα καρτέλα)' });
        expect(link).toHaveAttribute('href', expect.stringContaining('50026'));
        expect(screen.getByText(/Δεν έχει ελεγχθεί ακόμη/)).toBeInTheDocument();
    });
});

/**
 * The minutes with the subject of `extracted`, whose attendance is the rows the
 * decisions route sends: both routes read the same stored rows, and the subject
 * block reads the minutes' snapshot.
 */
const withSubject = (data: MinutesData, extracted: StoreExtracted): MinutesData => {
    const member = (a: StoreExtracted['attendance'][number]): MinutesMember => ({ personId: a.personId, name: a.personName, party: null, partyLabel: null });
    return {
        ...data,
        subjects: [{
            subjectId: extracted.subjectId, agendaItemIndex: 1, agendaSectionIndex: null, nonAgendaReason: null, withdrawn: false, withdrawnOrNoDecisionSetByOffice: false, noDecision: false, name: 'Έγκριση απολογισμού',
            discussedWith: null, discussedElsewhere: null, decision: null, presidedBy: data.councilComposition?.presidedBy ?? null,
            attendance: {
                present: extracted.attendance.filter(a => a.status === 'PRESENT').map(member),
                absent: extracted.attendance.filter(a => a.status === 'ABSENT').map(member),
            },
            voteResult: null, discussion: { kind: 'none', seconds: 0, start: null }, preDiscussionEntries: [], transcriptEntries: [],
        }],
    };
};

describe('MeetingDecisionsPage — who was present, as the minutes print it', () => {
    /** The text of the line a label opens, inside `scope`. */
    const lineIn = (scope: HTMLElement, label: string) => within(scope).getByText(label).parentElement!.textContent;
    const rail = async () => (await screen.findByText('Παρουσίες')).parentElement!;

    it('names the mayor only on the president\'s line of a committee the mayor presides', async () => {
        store.minutes = committeeWithSubstitute();
        await renderPage();

        const card = await rail();
        expect(lineIn(card, 'Πρόεδρος:')).toBe('Πρόεδρος: Μαλτέζος Ιωάννης (Δήμαρχος)');
        expect(within(card).queryByText('Δήμαρχος:')).not.toBeInTheDocument();
        expect(within(card).getByText('4 παρόντα μέλη')).toBeInTheDocument();
        expect(lineIn(card, 'Αναπληρωματικά μέλη (1):')).toBe('Αναπληρωματικά μέλη (1): Δημάκης Γιώργος');
    });

    it('keeps a council\'s mayor on a line of their own', async () => {
        store.minutes = councilWithAbsentPresident();
        await renderPage();

        const card = await rail();
        expect(lineIn(card, 'Δήμαρχος:')).toBe('Δήμαρχος: Ρούσσος Σίμος (αποχώρησε από το 4ο θέμα)');
        expect(lineIn(card, 'Πρόεδρος:')).toBe('Πρόεδρος: Καραγιάννη Τάνια — απούσα');
    });

    it('counts a subject as the card counts the roll call, and both agree with the tally', async () => {
        // One regular member absent, one substitute in their place: the mayor
        // who presides is a member, so the card, the subject and the tally all
        // count the mayor, the two members and the substitute.
        store.minutes = committeeWithSubstitute();
        store.decisions = [linkedDecision('s1', '640/2026')];
        store.extractedData = [{
            subjectId: 's1',
            attendance: [
                { personId: 'mayor', personName: 'Ιωάννης Μαλτέζος', status: 'PRESENT' },
                { personId: 'm1', personName: 'Χρήστος Πετσέλης', status: 'PRESENT' },
                { personId: 'm2', personName: 'Αντώνης Λιόλιος', status: 'PRESENT' },
                { personId: 'm3', personName: 'Φώτιος Κολεβέντης', status: 'ABSENT' },
                { personId: 's1', personName: 'Γιώργος Δημάκης', status: 'PRESENT' },
            ],
            votes: ['mayor', 'm1', 'm2', 's1'].map(personId => ({ personId, personName: personId, voteType: 'FOR' })),
        }];
        store.minutes = withSubject(store.minutes, store.extractedData[0]);
        await renderPage();

        expect(within(await rail()).getByText('4 παρόντα μέλη')).toBeInTheDocument();

        await userEvent.click(await screen.findByRole('button', { name: '640/2026' }));
        const sheet = await screen.findByRole('dialog');
        await userEvent.click(within(sheet).getByRole('button', { name: 'Στοιχεία απόφασης' }));

        expect(lineIn(sheet, 'Πρόεδρος:')).toBe('Πρόεδρος: Μαλτέζος Ιωάννης (Δήμαρχος)');
        expect(within(sheet).getByText('4 παρόντες, 1 απόντες')).toBeInTheDocument();
        expect(within(sheet).getByText(/4 υπέρ/)).toBeInTheDocument();
    });

    /** Opens the decision sheet of subject s1 and its facts section. */
    const openSubjectSheet = async (number: string) => {
        await userEvent.click(await screen.findByRole('button', { name: number }));
        const sheet = await screen.findByRole('dialog');
        await userEvent.click(within(sheet).getByRole('button', { name: 'Στοιχεία απόφασης' }));
        return sheet;
    };

    it('prints no mayor line on a council subject: the minutes print none per subject', async () => {
        // The council's rows never hold the mayor, who is not a member.
        store.minutes = councilWithAbsentPresident();
        store.decisions = [linkedDecision('s1', '640/2026')];
        store.extractedData = [{
            subjectId: 's1',
            attendance: [
                { personId: 'p1', personName: 'Τάνια Καραγιάννη', status: 'ABSENT' },
                { personId: 'p2', personName: 'Παναγιώτης Λαμπρόπουλος', status: 'PRESENT' },
                { personId: 'p3', personName: 'Νίκη Παπαγιαννάκη', status: 'PRESENT' },
            ],
            votes: ['p2', 'p3'].map(personId => ({ personId, personName: personId, voteType: 'FOR' })),
        }];
        store.minutes = withSubject(store.minutes, store.extractedData[0]);
        await renderPage();

        expect(lineIn(await rail(), 'Δήμαρχος:')).toBe('Δήμαρχος: Ρούσσος Σίμος (αποχώρησε από το 4ο θέμα)');

        const sheet = await openSubjectSheet('640/2026');
        expect(within(sheet).queryByText('Δήμαρχος:')).not.toBeInTheDocument();
        expect(within(sheet).queryByText(/Ρούσσος/)).not.toBeInTheDocument();
        expect(lineIn(sheet, 'Πρόεδρος:')).toBe('Πρόεδρος: Καραγιάννη Τάνια — απούσα');
    });

    it('counts 9 of 9 on a committee the mayor presides, as the Argos tally does', async () => {
        // Argos, 21 July 2026: the mayor presides, eight members and one
        // substitute sit, one member is absent, and nine vote in favour.
        const data = committeeWithSubstitute();
        const others = ['Α', 'Β', 'Γ', 'Δ', 'Ε'].map((letter, i) => ({
            personId: `m${i + 4}`, name: `Μέλος ${letter}`, party: 'Νέα Πνοή', partyLabel: 'Νέα Πνοή',
        }));
        data.councilComposition!.members.push(...others);
        store.minutes = data;
        const present = ['mayor', 'm1', 'm2', ...others.map(m => m.personId), 's1'];
        store.decisions = [linkedDecision('s1', '640/2026')];
        store.extractedData = [{
            subjectId: 's1',
            attendance: [
                ...present.map(personId => ({ personId, personName: personId, status: 'PRESENT' })),
                { personId: 'm3', personName: 'Φώτιος Κολεβέντης', status: 'ABSENT' },
            ],
            votes: present.map(personId => ({ personId, personName: personId, voteType: 'FOR' })),
        }];
        store.minutes = withSubject(data, store.extractedData[0]);
        await renderPage();

        expect(within(await rail()).getByText('9 παρόντα μέλη')).toBeInTheDocument();

        const sheet = await openSubjectSheet('640/2026');
        expect(within(sheet).getByText('9 παρόντες, 1 απόντες')).toBeInTheDocument();
        expect(within(sheet).getByText(/9 υπέρ/)).toBeInTheDocument();
    });

    it('counts and names a member who sat in on a subject with no roll-call row, as the tally does', async () => {
        // chalandri/aug20_2026 items 7–11: Ευθυμίου has rows and a vote on the subject and no roll-call row.
        store.minutes = committeeWithSubstitute();
        store.decisions = [linkedDecision('s1', '640/2026')];
        const present = ['mayor', 'm1', 'm2', 's1', 'x'];
        store.extractedData = [{
            subjectId: 's1',
            attendance: [
                ...present.map(personId => ({ personId, personName: personId === 'x' ? 'Ευθυμίου Κωνσταντίνος' : personId, status: 'PRESENT' })),
                { personId: 'm3', personName: 'Φώτιος Κολεβέντης', status: 'ABSENT' },
            ],
            votes: present.map(personId => ({ personId, personName: personId, voteType: 'FOR' })),
        }];
        store.minutes = withSubject(store.minutes, store.extractedData[0]);
        await renderPage();

        const sheet = await openSubjectSheet('640/2026');
        expect(within(sheet).getByText('5 παρόντες, 1 απόντες')).toBeInTheDocument();
        expect(within(sheet).getByText(/5 υπέρ/)).toBeInTheDocument();
        await userEvent.click(within(sheet).getByRole('button', { name: /Εμφάνιση ονομάτων \(παρόντες\)/ }));
        expect(within(sheet).getByText(/Ευθυμίου Κωνσταντίνος/)).toBeInTheDocument();
    });

    it("shows the decisions' own rows for a subject when the minutes do not load", async () => {
        store.decisions = [linkedDecision('s1', '640/2026')];
        store.extractedData = [{
            subjectId: 's1',
            attendance: [
                { personId: 'p2', personName: 'Παναγιώτης Λαμπρόπουλος', status: 'PRESENT' },
                { personId: 'p3', personName: 'Νίκη Παπαγιαννάκη', status: 'PRESENT' },
                { personId: 'p1', personName: 'Τάνια Καραγιάννη', status: 'ABSENT' },
            ],
            votes: ['p2', 'p3'].map(personId => ({ personId, personName: personId, voteType: 'FOR' })),
        }];
        await renderPage();

        const sheet = await openSubjectSheet('640/2026');
        expect(within(sheet).getByText('2 παρόντες, 1 απόντες')).toBeInTheDocument();
        expect(within(sheet).queryByText('Πρόεδρος:')).not.toBeInTheDocument();
    });
});

describe('MeetingDecisionsPage — the names an issue prints', () => {
    const derivation = (issues: Issue[]): DerivationOutput => ({ attendance: [], votes: [], issues, rollCall: [], events: [] });
    const original = mockMeetingData.getPerson;
    beforeEach(() => { mockMeetingData.getPerson = id => (id === 'p1' ? { name: 'Παπαδόπουλος Γιώργος' } : undefined); });
    afterEach(() => { mockMeetingData.getPerson = original; });

    const renderAsSuperAdmin = () => renderPage(true);

    it('names the presiding members from the city\'s people, never by id', async () => {
        store.derivation = derivation([{ code: 'PRESIDING_DISAGREES', source: 'decision',
            params: { presiding: [{ personId: 'p1', name: 'Γ. Παπαδόπουλος' }, { personId: null, name: 'Κ. Δήμου' }] } }]);
        await renderAsSuperAdmin();
        const label = admin.decisionsPage.issues.codes.PRESIDING_DISAGREES;
        const button = screen.queryByRole('button', { name: new RegExp(label) });
        if (button) await userEvent.click(button);
        expect(await screen.findByText(/Παπαδόπουλος Γιώργος, Κ\. Δήμου/)).toBeInTheDocument();
        expect(screen.queryByText(/\bp1\b/)).not.toBeInTheDocument();
    });

    it('names a subject that left the order by its agenda number and title, not by id', async () => {
        store.derivation = derivation([{ code: 'UNPLACEABLE_ANCHOR', source: 'manual', personId: 'p1',
            params: { kind: 'ARRIVAL', reason: 'noSuchSubject', detail: 's2' } }]);
        await renderAsSuperAdmin();
        const label = admin.decisionsPage.issues.codes.UNPLACEABLE_ANCHOR;
        const button = screen.queryByRole('button', { name: new RegExp(label) });
        if (button) await userEvent.click(button);
        expect(await screen.findByText(/«2\. Παροχή εντολής σε δικηγόρο»/)).toBeInTheDocument();
        expect(screen.queryByText(/«s2»/)).not.toBeInTheDocument();
    });
});

describe('MeetingDecisionsPage — from the issues card to the subject', () => {
    const renderAsSuperAdmin = () => renderPage(true);
    afterEach(() => window.localStorage.clear());

    it('opens the subject\'s issues under its row, turning audit mode on, and states each issue once', async () => {
        store.derivation = { attendance: [], votes: [], rollCall: [], events: [], issues: [
            { code: 'CONVENTIONS_UNCONFIRMED', source: null, params: {} },
            { code: 'UNMATCHED_NAME', subjectId: 's2', decisionId: 'd2', source: 'decision', rawText: 'Κ. Δήμου', params: { name: 'Κ. Δήμου' } },
            { code: 'UNMATCHED_NAME', subjectId: 's2', decisionId: 'd2', source: 'decision', rawText: 'Λ. Λάμπρου', params: { name: 'Λ. Λάμπρου' } },
        ] };
        await renderAsSuperAdmin();
        const card = screen.getByRole('region', { name: admin.decisionsPage.issues.subjectsTitle });
        expect(screen.queryByRole('region', { name: '2 ζητήματα σε αυτό το θέμα' })).not.toBeInTheDocument();
        await userEvent.click(within(card).getByRole('button', { name: new RegExp(admin.decisionsPage.issues.codes.UNMATCHED_NAME) }));
        const region = await screen.findByRole('region', { name: '2 ζητήματα σε αυτό το θέμα' });
        expect(within(region).getByText(/«Κ\. Δήμου»/)).toBeInTheDocument();
        expect(screen.getAllByText(/«Κ\. Δήμου» δεν αντιστοιχίστηκε/)).toHaveLength(1);
        // The meeting-wide issue is stated in the card, in full, and not in the table.
        expect(screen.getAllByText(admin.decisionsPage.issues.messages.CONVENTIONS_UNCONFIRMED)).toHaveLength(1);
        expect(within(region).queryByText(admin.decisionsPage.issues.messages.CONVENTIONS_UNCONFIRMED)).not.toBeInTheDocument();
    });
});

describe('MeetingDecisionsPage — looking up a typed ΑΔΑ', () => {
    const ADA = '9ΩΡΤΩΞ1-0ΥΣ';

    beforeEach(() => {
        mockRequestPoll.mockReset();
        mockRequestPoll.mockResolvedValue({ status: 'started', taskId: 't1' });
        mockReadAdaLookup.mockReset();
        mockReadAdaLookup.mockResolvedValue({ state: 'running' });
    });

    afterAll(() => {
        mockRequestPoll.mockReset();
        mockRequestPoll.mockResolvedValue({ status: 'started', taskId: 't1' });
    });

    type User = Pick<ReturnType<typeof userEvent.setup>, 'click' | 'type'>;
    const NOT_FOUND = /δεν έχει δημοσιευμένη απόφαση με ΑΔΑ 9ΩΡΤΩΞ1-0ΥΣ/;
    const SEARCH_FAILED = 'Η αναζήτηση για τον ΑΔΑ 9ΩΡΤΩΞ1-0ΥΣ δεν ολοκληρώθηκε. Δοκιμάστε ξανά.';

    /** No candidate exists, so the panel opens straight on the ΑΔΑ step. */
    const searchFromTheFirstRow = async (user: User = userEvent) => {
        await renderPage();
        await user.click((await screen.findAllByRole('button', { name: 'Συμπλήρωση' }))[0]);
        await user.type(screen.getByLabelText('ΑΔΑ'), ADA);
        await user.click(screen.getByRole('button', { name: 'Αναζήτηση στη Διαύγεια' }));
    };

    /** The ten-second waits below run on jest's clock. */
    const withFakeTimers = async (run: (user: User) => Promise<void>) => {
        jest.useFakeTimers();
        try {
            await run(userEvent.setup({ advanceTimers: jest.advanceTimersByTime }));
        } finally {
            jest.useRealTimers();
        }
    };

    it('opens the ΑΔΑ step for an empty row and starts a poll that looks the ΑΔΑ up', async () => {
        await searchFromTheFirstRow();
        expect(mockRequestPoll).toHaveBeenCalledWith(CITY_ID, MEETING_ID, { lookupAdas: [ADA] });
        expect(await screen.findByText(/Αναζήτηση στη Διαύγεια…/)).toBeInTheDocument();
        expect(screen.getByText('Δεν υπάρχει απόφαση της Διαύγειας για αυτή τη συνεδρίαση χωρίς θέμα.')).toBeInTheDocument();
    });

    it('closes the panel from the ΑΔΑ step while the search runs', async () => {
        await searchFromTheFirstRow();
        expect(await screen.findByText(/Αναζήτηση στη Διαύγεια…/)).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Κλείσιμο' }));
        expect(screen.queryByLabelText('ΑΔΑ')).not.toBeInTheDocument();
    });

    it('says nothing was found once the poll ends', async () => {
        mockReadAdaLookup.mockResolvedValue({ state: 'notFound' });
        await searchFromTheFirstRow();
        expect(await screen.findByText(NOT_FOUND)).toBeInTheDocument();
        expect(mockReadAdaLookup).toHaveBeenCalledWith(CITY_ID, MEETING_ID, 't1', ADA);
        expect(screen.getByLabelText('ΑΔΑ')).toHaveValue(ADA);
    });

    it('says the found document is not a decision', async () => {
        mockReadAdaLookup.mockResolvedValue({ state: 'notADecision' });
        await searchFromTheFirstRow();
        expect(await screen.findByText(/υπάρχει στη Διαύγεια, αλλά δεν είναι απόφαση συλλογικού οργάνου/)).toBeInTheDocument();
        expect(screen.queryByText(SEARCH_FAILED)).not.toBeInTheDocument();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('reads the outcome again when the status watch never sees the task', async () => {
        // The task ended before the page's first status read, so the watch
        // never reports it pending; only the step's own re-read can finish it.
        mockReadAdaLookup.mockReset();
        mockReadAdaLookup.mockResolvedValueOnce({ state: 'running' }).mockResolvedValue({ state: 'notFound' });
        await withFakeTimers(async user => {
            await searchFromTheFirstRow(user);
            await waitFor(() => expect(mockReadAdaLookup).toHaveBeenCalledTimes(1));
            expect(screen.queryByText(NOT_FOUND)).not.toBeInTheDocument();
            expect(screen.getByText(/Αναζήτηση στη Διαύγεια…/)).toBeInTheDocument();

            await act(async () => { jest.advanceTimersByTime(10_000); });
            expect(await screen.findByText(NOT_FOUND)).toBeInTheDocument();
            expect(mockReadAdaLookup).toHaveBeenCalledTimes(2);
        });
    });

    it('shows a poll-start failure in the step, not as a failed link', async () => {
        mockRequestPoll.mockRejectedValue(new Error('boom'));
        await searchFromTheFirstRow();
        expect(await screen.findByText(`${SEARCH_FAILED} Δοκιμάστε ξανά σε λίγο.`)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Δοκιμάστε ξανά' })).toBeEnabled();
        expect(screen.queryByText(/Η σύνδεση δεν αποθηκεύτηκε/)).not.toBeInTheDocument();
        expect(mockReadAdaLookup).not.toHaveBeenCalled();
    });

    it('says the search did not finish when its outcome cannot be read', async () => {
        mockReadAdaLookup.mockRejectedValue(new Error('boom'));
        await searchFromTheFirstRow();
        expect(await screen.findByText(SEARCH_FAILED)).toBeInTheDocument();
        expect(screen.queryByText(/Η Διαύγεια δεν απάντησε/)).not.toBeInTheDocument();
    });

    it('waits for a poll someone else started, then lets the search run', async () => {
        mockRequestPoll.mockImplementation(async () => {
            mockPendingTaskId = 't0';
            return { status: 'alreadyRunning', taskId: 't0' };
        });
        await withFakeTimers(async user => {
            await searchFromTheFirstRow(user);
            expect(await screen.findByText(/Μια αναζήτηση στη Διαύγεια τρέχει ήδη/)).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'Αναζήτηση στη Διαύγεια' })).toBeDisabled();

            mockPendingTaskId = null;
            await act(async () => { jest.advanceTimersByTime(10_000); });
            await waitFor(() => expect(screen.getByRole('button', { name: 'Αναζήτηση στη Διαύγεια' })).toBeEnabled());
            expect(screen.queryByText(/Μια αναζήτηση στη Διαύγεια τρέχει ήδη/)).not.toBeInTheDocument();
        });
    });

    it('names the subject and the meeting that already hold a decision of another meeting', async () => {
        mockReadAdaLookup.mockResolvedValue({
            state: 'found',
            candidateId: null,
            organizationLabel: null,
            linkedTo: { subjectId: 'x5', meetingId: 'm-other', meetingName: 'Ειδική συνεδρίαση', subjectName: 'Κάτι άλλο', agendaItemIndex: 5 },
        });
        await searchFromTheFirstRow();
        expect(await screen.findByText(
            'Η απόφαση με ΑΔΑ 9ΩΡΤΩΞ1-0ΥΣ είναι ήδη συνδεδεμένη με το θέμα 5 της συνεδρίασης «Ειδική συνεδρίαση».',
        )).toBeInTheDocument();
    });

    it('opens a found document next to the row', async () => {
        // The poll filed the document on this meeting by the time it ended; the
        // refetch that follows the outcome is what the panel reads the number from.
        mockReadAdaLookup.mockImplementation(async () => {
            store.candidates = [candidate({ id: 'cand-9', ada: ADA, decisionNumber: '66/2026', subjectId: null, confidence: null })];
            return { state: 'found', candidateId: 'cand-9', organizationLabel: null, linkedTo: null };
        });
        await searchFromTheFirstRow();
        expect(await screen.findByText('Βρέθηκε η απόφαση 66/2026.')).toBeInTheDocument();
        expect(await screen.findByRole('dialog')).toBeInTheDocument();
    });

    it('still warns about another organization after the panel closes', async () => {
        mockReadAdaLookup.mockImplementation(async () => {
            store.candidates = [candidate({ id: 'cand-9', ada: ADA, decisionNumber: '66/2026', subjectId: null, confidence: null })];
            return { state: 'found', candidateId: 'cand-9', organizationLabel: 'ΔΕΥΑ Χανίων', linkedTo: null };
        });
        await searchFromTheFirstRow();
        expect(within(await screen.findByRole('dialog')).getByText(/ΔΕΥΑ Χανίων/)).toBeInTheDocument();
        await userEvent.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        await userEvent.click(screen.getByRole('button', { name: 'Κλείσιμο' }));
        await userEvent.click((await screen.findAllByRole('button', { name: 'Συμπλήρωση' }))[0]);
        await userEvent.click(screen.getByRole('button', { name: 'Άνοιγμα εγγράφου της απόφασης 66/2026' }));
        expect(within(await screen.findByRole('dialog')).getByText(/ΔΕΥΑ Χανίων/)).toBeInTheDocument();
    });

    it('keeps searching while a found candidate is not in the refetch yet, then opens it', async () => {
        // The task is marked done before its result handler writes the
        // candidate, so the refetch can come back without it.
        mockReadAdaLookup.mockResolvedValue({ state: 'found', candidateId: 'cand-9', organizationLabel: null, linkedTo: null });
        await withFakeTimers(async user => {
            await searchFromTheFirstRow(user);
            await waitFor(() => expect(mockReadAdaLookup).toHaveBeenCalledTimes(1));
            await act(async () => { await Promise.resolve(); });
            expect(screen.getByText(/Αναζήτηση στη Διαύγεια…/)).toBeInTheDocument();
            expect(screen.queryByText(SEARCH_FAILED)).not.toBeInTheDocument();

            store.candidates = [candidate({ id: 'cand-9', ada: ADA, decisionNumber: '66/2026', subjectId: null, confidence: null })];
            await act(async () => { jest.advanceTimersByTime(10_000); });
            expect(await screen.findByText('Βρέθηκε η απόφαση 66/2026.')).toBeInTheDocument();
            expect(mockReadAdaLookup).toHaveBeenCalledTimes(2);
        });
    });

    it('says the search did not finish when a found candidate stays out of the refetch', async () => {
        mockReadAdaLookup.mockResolvedValue({ state: 'found', candidateId: 'cand-gone', organizationLabel: null, linkedTo: null });
        await withFakeTimers(async user => {
            await searchFromTheFirstRow(user);
            await waitFor(() => expect(mockReadAdaLookup).toHaveBeenCalledTimes(1));
            for (let i = 0; i < 13; i++) {
                await act(async () => { jest.advanceTimersByTime(10_000); });
            }
            expect(await screen.findByText(SEARCH_FAILED)).toBeInTheDocument();
        });
    });
});

describe('MeetingDecisionsPage — the minutes send line follows the server', () => {
    const waiting: DocumentState = {
        state: 'waiting', missingCount: 0, recipientEmails: ['grammateia@example.gr'],
        sentAt: null, trigger: null, waitReason: 'decisions', dueAt: new Date('2026-10-14T21:00:00Z'), failureReason: null, earlierSentAt: null,
    };
    const sent: DocumentState = { ...waiting, state: 'sent', waitReason: null, dueAt: null, sentAt: new Date('2026-10-12T08:00:00Z'), trigger: 'complete' };

    afterEach(() => { mockPendingTaskId = null; mockGetDocumentState.mockReset(); mockGetDocumentState.mockResolvedValue(null); });

    /** The ten-second waits run on jest's clock. */
    const withFakeTimers = async (run: () => Promise<void>) => {
        jest.useFakeTimers();
        try { await run(); } finally { jest.useRealTimers(); }
    };

    it('asks the server for the send state again when a poll lands: the poll may have sent the minutes', async () => {
        // A poll runs when the page opens; the watch sees it end ten seconds later
        mockPendingTaskId = 't0';
        mockGetDocumentState.mockResolvedValue(sent);
        await withFakeTimers(async () => {
            render(
                <NextIntlClientProvider locale="el" messages={{ admin, Subject: el.Subject, Common: el.Common }}>
                    <TranscriptOptionsProvider rights={['records.read', 'records.edit', 'minutes.export']} canCreateHighlights={false}>
                        <MeetingDecisionsPage cityAdmin={false} isSuperAdmin={false} bodySettings={null} minutesSend={waiting} />
                    </TranscriptOptionsProvider>
                </NextIntlClientProvider>,
            );
            await screen.findByRole('table', { name: 'Πίνακας αποφάσεων' });
            expect(screen.getByText(/στέλνονται αυτόματα/)).toBeInTheDocument();
            expect(mockGetDocumentState).not.toHaveBeenCalled();

            mockPendingTaskId = null;
            await act(async () => { jest.advanceTimersByTime(10_000); });
            expect(mockGetDocumentState).toHaveBeenCalledWith(CITY_ID, MEETING_ID, 'minutes');
            expect(await screen.findByText(/στάλθηκαν/)).toBeInTheDocument();
        });
    });

    it('follows a send in flight until it ends, and offers a superadmin the button again', async () => {
        mockGetDocumentState.mockResolvedValue(sent);
        await withFakeTimers(async () => {
            render(
                <NextIntlClientProvider locale="el" messages={{ admin, Subject: el.Subject, Common: el.Common }}>
                    <TranscriptOptionsProvider rights={['records.read', 'records.edit', 'minutes.export']} canCreateHighlights={false}>
                        <MeetingDecisionsPage cityAdmin isSuperAdmin bodySettings={null} minutesSend={{ ...waiting, state: 'pending', waitReason: null, dueAt: null }} />
                    </TranscriptOptionsProvider>
                </NextIntlClientProvider>,
            );
            await screen.findByRole('table', { name: 'Πίνακας αποφάσεων' });
            expect(screen.queryByRole('button', { name: 'Αποστολή στη γραμματεία' })).not.toBeInTheDocument();

            await act(async () => { jest.advanceTimersByTime(10_000); });
            expect(await screen.findByText(/στάλθηκαν/)).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'Αποστολή στη γραμματεία' })).toBeInTheDocument();
        });
    });

    it('shows an admin of the city where the minutes stand, without the send button', async () => {
        render(
            <NextIntlClientProvider locale="el" messages={{ admin, Subject: el.Subject, Common: el.Common }}>
                <TranscriptOptionsProvider rights={['records.read', 'records.edit', 'minutes.export']} canCreateHighlights={false}>
                    <MeetingDecisionsPage cityAdmin isSuperAdmin={false} bodySettings={null} minutesSend={sent} />
                </TranscriptOptionsProvider>
            </NextIntlClientProvider>,
        );
        await screen.findByRole('table', { name: 'Πίνακας αποφάσεων' });
        expect(screen.getByText(/στάλθηκαν/)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Αποστολή στη γραμματεία' })).not.toBeInTheDocument();
    });

    describe('after a write to a decision or its reading', () => {
        const page = admin.decisionsPage;
        const waitsForReading: DocumentState = { ...waiting, waitReason: 'reading', dueAt: null };
        const DECISIONS_LINE = /όταν κάθε θέμα έχει απόφαση/;
        const READING_LINE = page.rail.minutesSend.waitReading;

        beforeEach(() => { jest.spyOn(window, 'confirm').mockReturnValue(true); });
        afterEach(() => { jest.restoreAllMocks(); window.localStorage.clear(); });

        const readDecision = () => {
            store.decisions = [linkedDecision('s1', '640/2026')];
            store.extractedData = [{ subjectId: 's1', attendance: [], votes: [{ personId: 'p1', personName: 'Α. Παπαδόπουλος', voteType: 'FOR' }] }];
        };
        /** The server's answer: the minutes wait for a reading once `action` reached the route. */
        const waitForReadingAfter = (action: string) => {
            mockGetDocumentState.mockImplementation(async () => (postsOf(action).length > 0 ? waitsForReading : waiting));
        };
        const resetAllReadings = async () =>
            userEvent.click(await screen.findByRole('button', { name: page.resetExtractions }));

        it('says that the minutes wait for a reading once the readings of the meeting are reset', async () => {
            readDecision();
            waitForReadingAfter('clearExtractedData');
            await renderPage(true, waiting);
            expect(screen.getByText(DECISIONS_LINE)).toBeInTheDocument();

            await resetAllReadings();

            expect(await screen.findByText(READING_LINE)).toBeInTheDocument();
            expect(screen.queryByText(DECISIONS_LINE)).not.toBeInTheDocument();
            expect(mockToast).toHaveBeenCalledWith({ title: page.resetExtractions });
        });

        it('says so once the reading of one decision is reset', async () => {
            readDecision();
            waitForReadingAfter('resetExtraction');
            await renderPage(true, waiting);

            await userEvent.click(await screen.findByRole('button', { name: /640\/2026/ }));
            await userEvent.click(await screen.findByRole('button', { name: page.sheet.tabExtraction }));
            await userEvent.click(await screen.findByRole('button', { name: page.resetExtraction }));

            expect(await screen.findByText(READING_LINE)).toBeInTheDocument();
            expect(postsOf('resetExtraction')).toEqual([{ action: 'resetExtraction', subjectId: 's1' }]);
            expect(mockToast).toHaveBeenCalledWith({ title: page.extractionReset });
        });

        it('asks again after the meeting is derived again', async () => {
            window.localStorage.setItem('oc.decisions.auditMode', 'true');
            waitForReadingAfter('rederive');
            await renderPage(true, waiting);

            await userEvent.click(await screen.findByRole('button', { name: page.rederive }));

            expect(await screen.findByText(READING_LINE)).toBeInTheDocument();
        });

        it('keeps the line and shows the error when the reset fails', async () => {
            readDecision();
            waitForReadingAfter('clearExtractedData');
            store.failWrite = { status: 500, body: { error: 'boom' } };
            await renderPage(true, waiting);

            await resetAllReadings();

            await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: page.resetError, variant: 'destructive' })));
            expect(mockToast).not.toHaveBeenCalledWith({ title: page.resetExtractions });
            expect(screen.getByText(DECISIONS_LINE)).toBeInTheDocument();
        });

        it('asks for no send state when the body does not send its minutes', async () => {
            readDecision();
            await renderPage(true, null);
            const decisionLoads = () => fetchMock.mock.calls
                .filter(([url, init]) => String(url).endsWith('/decisions') && !(init as { method?: string } | undefined)?.method).length;
            const loadsBefore = decisionLoads();

            await resetAllReadings();

            await waitFor(() => expect(decisionLoads()).toBe(loadsBefore + 1));
            expect(await screen.findByRole('button', { name: page.resetExtractions })).toBeEnabled();
            expect(mockGetDocumentState).not.toHaveBeenCalled();
        });

        describe('a replace whose second half fails', () => {
            /** Saves a manual decision over the linked one: the delete lands, the save does not. */
            const replaceAndFail = async (freed: StoreCandidate[]) => {
                store.decisions = [linkedDecision('s1', '640/2026')];
                const serve = fetchMock.getMockImplementation();
                fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
                    if (init?.method === 'PUT') return { ok: false, status: 500, json: async () => ({ error: 'boom' }) };
                    if (init?.method === 'DELETE') { store.decisions = []; store.candidates = freed; }
                    return serve?.(url, init);
                });
                // The linked decision is unread; without it the meeting waits for decisions
                mockGetDocumentState.mockImplementation(async () => (store.decisions.length > 0 ? waitsForReading : waiting));
                await renderPage(false, waitsForReading);
                await userEvent.click((await screen.findAllByRole('button', { name: 'Αλλαγή' }))[0]);
                await userEvent.click(screen.getByRole('button', { name: 'Χειροκίνητη προσθήκη' }));
                await userEvent.type(screen.getByLabelText('PDF απόφασης'), 'https://files.example/a.pdf');
                await userEvent.type(screen.getByLabelText('Αριθμός απόφασης'), '12/2025');
                await userEvent.click(screen.getByRole('button', { name: 'Συνέχεια' }));
                await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Αποθήκευση' }));
            };

            it('shows the state of the row it left empty', async () => {
                await replaceAndFail([]);
                expect(await screen.findByText(DECISIONS_LINE)).toBeInTheDocument();
                expect(screen.queryByText(READING_LINE)).not.toBeInTheDocument();
            });

            it('links the candidate that the fresh answer holds, and shows the state after that link', async () => {
                // The candidate is in no answer before the delete, so only the reload can supply its id
                await replaceAndFail([candidate({ id: 'cand-freed', ada: 'ΑΔΑ-s1', decisionNumber: '640/2026', subjectId: null })]);
                await waitFor(() => expect(postsOf('assignCandidate')).toEqual([
                    { action: 'assignCandidate', candidateId: 'cand-freed', subjectId: 's1' },
                ]));
                expect(await screen.findByText(page.panel.saveFailed, { exact: false })).toBeInTheDocument();
                expect(screen.getByText(READING_LINE)).toBeInTheDocument();
                expect(mockGetDocumentState).toHaveBeenCalledTimes(2);
            });
        });
    });
});

describe('MeetingDecisionsPage — a decision that is not on Diavgeia', () => {
    beforeEach(() => {
        mockRequestPoll.mockReset();
        mockRequestPoll.mockResolvedValue({ status: 'started', taskId: 't1' });
    });

    const putBodies = () => fetchMock.mock.calls
        .filter(([, init]) => (init as { method?: string } | undefined)?.method === 'PUT')
        .map(([, init]) => JSON.parse((init as { body: string }).body) as Record<string, unknown>);

    const fillManualEntry = async () => {
        await renderPage();
        await userEvent.click((await screen.findAllByRole('button', { name: 'Συμπλήρωση' }))[0]);
        await userEvent.click(screen.getByRole('button', { name: 'Χειροκίνητη προσθήκη' }));
        await userEvent.type(screen.getByLabelText('PDF απόφασης'), 'https://files.example/a.pdf');
        await userEvent.type(screen.getByLabelText('Αριθμός απόφασης'), '12/2025');
        await userEvent.click(screen.getByRole('button', { name: 'Συνέχεια' }));
    };

    it('saves the PDF and the number without an ΑΔΑ after the sheet, then starts a poll', async () => {
        await fillManualEntry();
        const sheet = await screen.findByRole('dialog');
        expect(within(sheet).getByText('Δεν είναι στη Διαύγεια')).toBeInTheDocument();
        expect(putBodies()).toHaveLength(0);
        await userEvent.click(within(sheet).getByRole('button', { name: 'Αποθήκευση' }));
        await waitFor(() => expect(mockRequestPoll).toHaveBeenCalledWith(CITY_ID, MEETING_ID));
        expect(putBodies()).toEqual([{ subjectId: 's1', pdfUrl: 'https://files.example/a.pdf', decisionNumber: '12/2025' }]);
        expect(await screen.findByText(/Η απόφαση 12\/2025 προστέθηκε/)).toBeInTheDocument();
    });

    it('goes back to the filled form from the sheet without saving', async () => {
        await fillManualEntry();
        const sheet = await screen.findByRole('dialog');
        await userEvent.click(within(sheet).getByRole('button', { name: 'Πίσω' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(screen.getByLabelText('Αριθμός απόφασης')).toHaveValue('12/2025');
        expect(putBodies()).toHaveLength(0);
    });

    describe('over a linked decision', () => {
        const writeMethods = () => fetchMock.mock.calls
            .map(([, init]) => (init as { method?: string } | undefined)?.method ?? 'GET')
            .filter(method => method !== 'GET');

        /** «Αλλαγή» on the first row, then the manual form, filled and continued to the sheet. */
        const fillManualOverTheFirstRow = async () => {
            await renderPage();
            await userEvent.click((await screen.findAllByRole('button', { name: 'Αλλαγή' }))[0]);
            await userEvent.click(screen.getByRole('button', { name: 'Χειροκίνητη προσθήκη' }));
            await userEvent.type(screen.getByLabelText('PDF απόφασης'), 'https://files.example/a.pdf');
            await userEvent.type(screen.getByLabelText('Αριθμός απόφασης'), '12/2025');
            await userEvent.click(screen.getByRole('button', { name: 'Συνέχεια' }));
            return screen.findByRole('dialog');
        };

        it('says in the sheet what happens to the decision it replaces', async () => {
            store.decisions = [linkedDecision('s1', '640/2026')];
            const sheet = await fillManualOverTheFirstRow();
            expect(within(sheet).getByText('Η 640/2026 επιστρέφει στις αποφάσεις χωρίς θέμα.')).toBeInTheDocument();
        });

        it('warns in the sheet that a decision added by hand is deleted', async () => {
            store.decisions = [{ ...linkedDecision('s1', '640/2026'), candidateBacked: false }];
            const sheet = await fillManualOverTheFirstRow();
            expect(within(sheet).getByText(/Η 640\/2026 προστέθηκε με το χέρι: διαγράφεται οριστικά/)).toBeInTheDocument();
        });

        it('removes the current link before it saves the manual decision', async () => {
            store.decisions = [linkedDecision('s1', '640/2026')];
            const sheet = await fillManualOverTheFirstRow();
            await userEvent.click(within(sheet).getByRole('button', { name: 'Αποθήκευση' }));
            await waitFor(() => expect(mockRequestPoll).toHaveBeenCalledWith(CITY_ID, MEETING_ID));
            expect(writeMethods()).toEqual(['DELETE', 'PUT']);
            expect(fetchMock.mock.calls.find(([, init]) => (init as { method?: string } | undefined)?.method === 'DELETE')?.[0])
                .toContain('subjectId=s1');
            expect(await screen.findByText(/Η απόφαση 12\/2025 προστέθηκε/)).toBeInTheDocument();
        });

        it('replaces a decision added by hand with the save alone', async () => {
            store.decisions = [{ ...linkedDecision('s1', '640/2026'), candidateBacked: false }];
            const sheet = await fillManualOverTheFirstRow();
            await userEvent.click(within(sheet).getByRole('button', { name: 'Αποθήκευση' }));
            await waitFor(() => expect(mockRequestPoll).toHaveBeenCalledWith(CITY_ID, MEETING_ID));
            expect(writeMethods()).toEqual(['PUT']);
            expect(await screen.findByText(/Η απόφαση 12\/2025 προστέθηκε/)).toBeInTheDocument();
        });

        it('keeps a decision added by hand when the save that replaces it fails', async () => {
            store.decisions = [{ ...linkedDecision('s1', '640/2026'), candidateBacked: false }];
            const serve = fetchMock.getMockImplementation();
            fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
                if (init?.method === 'PUT') return { ok: false, status: 500, json: async () => ({ error: 'boom' }) };
                return serve?.(url, init);
            });
            const sheet = await fillManualOverTheFirstRow();
            await userEvent.click(within(sheet).getByRole('button', { name: 'Αποθήκευση' }));
            await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
            expect(writeMethods()).toEqual(['PUT']);
            expect(store.decisions).toHaveLength(1);
            expect(mockToast).not.toHaveBeenCalledWith(expect.objectContaining({
                title: expect.stringContaining('αφαιρέθηκε, αλλά η νέα σύνδεση δεν αποθηκεύτηκε'),
            }));
            expect(mockRequestPoll).not.toHaveBeenCalled();
        });

        it('says the row was left empty when the save fails after the removal', async () => {
            // No candidate in the pool carries the removed ΑΔΑ, so it cannot be linked back.
            store.decisions = [linkedDecision('s1', '640/2026')];
            const serve = fetchMock.getMockImplementation();
            fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
                if (init?.method === 'PUT') return { ok: false, status: 500, json: async () => ({ error: 'boom' }) };
                if (init?.method === 'DELETE') store.decisions = [];
                return serve?.(url, init);
            });
            const sheet = await fillManualOverTheFirstRow();
            await userEvent.click(within(sheet).getByRole('button', { name: 'Αποθήκευση' }));
            await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
                title: expect.stringContaining('Η 640/2026 αφαιρέθηκε, αλλά η νέα σύνδεση δεν αποθηκεύτηκε'),
                variant: 'destructive',
            })));
            expect(writeMethods()).toEqual(['DELETE', 'PUT']);
            expect(mockRequestPoll).not.toHaveBeenCalled();
        });
    });
});

describe('MeetingDecisionsPage — matching a candidate from its document sheet', () => {
    const openFreeCandidateFromThePanel = async () => {
        store.candidates = [candidate({ subjectId: null, confidence: null })];
        await renderPage();
        await userEvent.click((await screen.findAllByRole('button', { name: 'Συμπλήρωση' }))[0]);
        await userEvent.click(screen.getByRole('button', { name: 'Άνοιγμα εγγράφου της απόφασης 637/2026' }));
        return screen.findByRole('dialog');
    };

    it('links the candidate to the row the sheet was opened from', async () => {
        const sheet = await openFreeCandidateFromThePanel();
        await userEvent.click(within(sheet).getByRole('button', { name: 'Αντιστοίχιση' }));
        await waitFor(() => expect(postsOf('assignCandidate')).toEqual([
            { action: 'assignCandidate', candidateId: 'cand-1', subjectId: 's1' },
        ]));
    });

    it('sets the candidate aside from the sheet', async () => {
        const sheet = await openFreeCandidateFromThePanel();
        await userEvent.click(within(sheet).getByRole('button', { name: 'Απόρριψη' }));
        await waitFor(() => expect(postsOf('dismissCandidate')).toEqual([
            { action: 'dismissCandidate', candidateId: 'cand-1' },
        ]));
        expect(await screen.findByRole('button', { name: 'Αναίρεση: Η απόφαση 637/2026 δεν αφορά τη συνεδρίαση.' })).toBeInTheDocument();
    });

    it('opens a proposal with the resolver’s reasoning and links it to its row', async () => {
        store.candidates = [candidate({ reasoning: 'Ίδιος τίτλος' })];
        await renderPage();
        await userEvent.click(await screen.findByRole('button', { name: 'Άνοιγμα εγγράφου' }));
        const sheet = await screen.findByRole('dialog');
        expect(within(sheet).getByText('Ίδιος τίτλος')).toBeInTheDocument();
        await userEvent.click(within(sheet).getByRole('button', { name: 'Αντιστοίχιση' }));
        await waitFor(() => expect(postsOf('assignCandidate')).toEqual([
            { action: 'assignCandidate', candidateId: 'cand-1', subjectId: 's2' },
        ]));
    });
});

describe('MeetingDecisionsPage — decisions that a person linked and no poll read', () => {
    const rules: DecisionConventions = {
        version: 1, rollCallLayout: 'present_and_absent', presentListMeaning: 'opening', attendanceChangeAnchors: ['agenda_item'],
        statesPerDecisionAttendance: true, statesPerVoteAbsence: false, usesSubstitutes: false, namedVoters: 'dissenters_only',
        mayorStatedSeparately: true, provenance: { source: 'profile', documentsSampled: 8 },
    };
    const mockHistory = getPollingHistoryForMeeting as jest.MockedFunction<typeof getPollingHistoryForMeeting>;
    const linkedByHand = (subjectId: string) => ({
        ...linkedDecision(subjectId, `64${subjectId}/2026`), extractorVersion: null,
        createdBy: { name: 'Α. Χρήστου', email: 'a@example.org' }, createdAt: '2026-07-25T10:00:00.000Z',
    });

    beforeEach(() => {
        mockRequestPoll.mockClear();
        Object.assign(mockMeetingData.meeting, { administrativeBodyId: 'b1', administrativeBody: { id: 'b1', name: 'Δημοτικό Συμβούλιο', name_en: 'Council', type: 'council', tier: 'primary' } });
        store.decisions = [linkedByHand('s1'), linkedByHand('s2')];
        store.minutes = { ...withUnread(committeeWithSubstitute(), ['s1', 's2']), missingFixedValues: [] };
    });
    afterEach(() => { Object.assign(mockMeetingData.meeting, { administrativeBodyId: null, administrativeBody: null }); });

    /** The minutes carry the same two linked decisions, not read. */
    function withUnread(data: MinutesData, ids: string[]): MinutesData {
        return {
            ...data,
            subjects: ids.map((subjectId, i) => ({
                subjectId, agendaItemIndex: i + 1, agendaSectionIndex: null, nonAgendaReason: null, withdrawn: false, withdrawnOrNoDecisionSetByOffice: false, noDecision: false, name: subjectId,
                discussedWith: null, discussedElsewhere: null,
                decision: { decisionNumber: `64${subjectId}/2026`, protocolNumber: null, excerpt: null, references: null, voteResultPhrase: null, unread: true },
                presidedBy: null, attendance: null, voteResult: null, discussion: { kind: 'none', seconds: 0, start: null }, preDiscussionEntries: [], transcriptEntries: [],
            })),
        };
    }

    const open = async ({ rights = ['records.read', 'records.edit', 'minutes.export'], isSuperAdmin = false }: { rights?: React.ComponentProps<typeof TranscriptOptionsProvider>['rights']; isSuperAdmin?: boolean } = {}) => {
        render(
            <NextIntlClientProvider locale="el" messages={{ admin, decisionsTable, Subject: el.Subject }}>
                <TranscriptOptionsProvider rights={rights} canCreateHighlights={false}>
                    <MeetingDecisionsPage cityAdmin={isSuperAdmin} isSuperAdmin={isSuperAdmin} bodySettings={{ diavgeiaUnitIds: [], decisionConventions: rules }} minutesSend={null} />
                </TranscriptOptionsProvider>
            </NextIntlClientProvider>,
        );
        await screen.findByRole('table', { name: 'Πίνακας αποφάσεων' });
        await screen.findAllByText('64s1/2026');
    };
    const READ_TWO = { name: 'Ανάγνωση 2 αποφάσεων' };

    it('asks a records keeper for one reading of both, and the click starts the poll', async () => {
        await open();
        await userEvent.click(await screen.findByRole('button', READ_TWO));
        await waitFor(() => expect(mockRequestPoll).toHaveBeenCalledTimes(1));
        expect(await screen.findByText('2 αποφάσεις περιμένουν ανάγνωση')).toBeInTheDocument();
        expect(screen.queryByText(/Επεξεργαζόμαστε ακόμη/)).not.toBeInTheDocument();
    });

    it('asks nothing of a person who cannot start a poll: the readings wait for us', async () => {
        await open({ rights: ['records.read', 'minutes.export'] });
        expect(await screen.findByText('Επεξεργαζόμαστε ακόμη 2 αποφάσεις')).toBeInTheDocument();
        expect(screen.queryByText(/περιμένουν ανάγνωση/)).not.toBeInTheDocument();
        expect(screen.queryByRole('button', READ_TWO)).not.toBeInTheDocument();
    });

    it('asks nothing while a poll runs', async () => {
        mockPendingTaskId = 't0';
        await open();
        expect(await screen.findByText('Επεξεργαζόμαστε ακόμη 2 αποφάσεις')).toBeInTheDocument();
        expect(screen.queryByText(/περιμένουν ανάγνωση/)).not.toBeInTheDocument();
    });

    it('asks nothing when the poll history did not load: an old link may be one that a poll tried', async () => {
        mockHistory.mockRejectedValueOnce(new Error('down'));
        await open();
        expect(await screen.findByText('Επεξεργαζόμαστε ακόμη 2 αποφάσεις')).toBeInTheDocument();
        expect(screen.queryByRole('button', READ_TWO)).not.toBeInTheDocument();
    });

    it('tells a superadmin which rows were not read, and the card which are ours to read', async () => {
        const at = (await mockHistory('c', 'm'));
        mockHistory.mockResolvedValueOnce({ ...at, totalPolls: 1, lastPollAt: '2026-07-26T10:00:00.000Z' });
        await open({ isSuperAdmin: true });
        expect(await screen.findAllByText('Δεν διαβάστηκε')).toHaveLength(2);
        expect(screen.getAllByText(/Η απόφαση συνδέθηκε, αλλά δεν έχει διαβαστεί/)).toHaveLength(2);
        expect(await screen.findByText('2 αποφάσεις δεν έχουν διαβαστεί')).toBeInTheDocument();
        expect(screen.queryByRole('button', READ_TWO)).not.toBeInTheDocument();
    });
});

describe('MeetingDecisionsPage — the entry of the Draft Minutes (issue 1029)', () => {
    const EMPTY_ENTRY = { protocolNumber: null, noOutOfAgendaItems: false, summarized: false, rollCall: [], changes: [], discussionOrder: [], discussionOrderKnown: false, orderByNumbers: false, picks: {} };
    const meetingDate = mockMeetingData.meeting.dateTime;
    afterEach(() => { mockMeetingData.meeting.dateTime = meetingDate; });

    it('asks the three questions in the first days after the meeting, and opens the entry of the first empty item', async () => {
        mockMeetingData.meeting.dateTime = new Date(Date.now() - 2 * 86_400_000).toISOString();
        mockGetMeetingEntry.mockResolvedValue(EMPTY_ENTRY);
        await renderPage();

        expect(await screen.findByText('Ποιοι ήταν παρόντες;')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Συμπλήρωση παρουσιών' })).toBeInTheDocument();
        expect(screen.getByText('2 θέματα χωρίς αποτέλεσμα.')).toBeInTheDocument();
        // The guide's third question stands in for the card's line about the empty items.
        expect(screen.queryByText('2 θέματα δεν έχουν ακόμη απόφαση')).not.toBeInTheDocument();
        expect(screen.getByRole('table', { name: 'Πίνακας αποφάσεων' })).toBeInTheDocument();
        expect(mockGetMeetingEntry).toHaveBeenCalledWith(CITY_ID, MEETING_ID);

        mockSetNoOutOfAgendaItems.mockResolvedValue({ ok: true, entry: { ...EMPTY_ENTRY, noOutOfAgendaItems: true } });
        await userEvent.click(screen.getByRole('button', { name: 'Όχι, κανένα' }));
        expect(await screen.findByText('Κανένα έκτακτο θέμα.')).toBeInTheDocument();
        expect(mockSetNoOutOfAgendaItems).toHaveBeenCalledWith(CITY_ID, MEETING_ID, true);

        await userEvent.click(screen.getByRole('button', { name: /^Συνέχεια:/ }));
        const outcomes = await screen.findByRole('group', { name: 'Τι αποφασίστηκε' });
        expect(within(outcomes).getAllByRole('button').map(b => b.textContent?.replace(/(Κανείς|Κάποιοι|π\.χ\.|Δεν).*/, ''))).toEqual([
            'Ομόφωνα', 'Κατά πλειοψηφία', 'Χωρίς απόφαση', 'Αποσύρθηκε',
        ]);
        // «Χωρίς απόφαση» needs no number.
        await userEvent.click(within(outcomes).getByRole('button', { name: /Χωρίς απόφαση/ }));
        expect(screen.getByRole('textbox', { name: /Αριθμός απόφασης/ })).toBeDisabled();
        expect(screen.getByText('Χωρίς αριθμό απόφασης')).toBeInTheDocument();
    });

    it('does not ask after the five days when the office entered nothing: the row opens as it does for a document', async () => {
        mockGetMeetingEntry.mockResolvedValue(EMPTY_ENTRY);
        await renderPage();
        await waitFor(() => expect(screen.getByRole('textbox', { name: 'Αριθ. Πρωτ. του πίνακα' })).toBeInTheDocument());

        expect(screen.queryByText('Ποιοι ήταν παρόντες;')).not.toBeInTheDocument();
        expect(screen.getByText('2 θέματα δεν έχουν ακόμη απόφαση')).toBeInTheDocument();

        await userEvent.click(screen.getAllByRole('button', { name: 'Συμπλήρωση' })[0]);
        expect(screen.queryByRole('group', { name: 'Τι αποφασίστηκε' })).not.toBeInTheDocument();
    });

    it('asks nothing for a meeting that has not begun', async () => {
        mockMeetingData.meeting.dateTime = new Date(Date.now() + 3 * 86_400_000).toISOString();
        mockGetMeetingEntry.mockResolvedValue(EMPTY_ENTRY);
        await renderPage();
        await waitFor(() => expect(mockGetMeetingEntry).toHaveBeenCalled());

        expect(screen.queryByText('Ποιοι ήταν παρόντες;')).not.toBeInTheDocument();
        expect(screen.queryByRole('textbox', { name: 'Αριθ. Πρωτ. του πίνακα' })).not.toBeInTheDocument();
    });

    it('lets the office change back an item with a document that it marked withdrawn, and not an item that has only a document', async () => {
        const subjects = mockMeetingData.subjects;
        mockMeetingData.subjects = subjects.map(s => (s.id === 's1' ? { ...s, withdrawn: true, withdrawnOrNoDecisionSetByOffice: true } : s));
        try {
            store.decisions = [linkedDecision('s1', '11/2026'), linkedDecision('s2', '12/2026')];
            await renderPage();
            const changes = await waitFor(() => {
                const buttons = screen.getAllByRole('button', { name: 'Αλλαγή' });
                expect(buttons).toHaveLength(2);
                return buttons;
            });

            await userEvent.click(changes[0]);
            const outcomes = await screen.findByRole('group', { name: 'Τι αποφασίστηκε' });
            expect(within(outcomes).getByRole('button', { name: /Αποσύρθηκε/ })).toHaveAttribute('aria-pressed', 'true');
            expect(screen.getByRole('button', { name: admin.decisionsPage.entry.clearEntry })).toBeInTheDocument();

            await userEvent.click(screen.getByRole('button', { name: admin.decisionsPage.entry.cancel }));
            await userEvent.click(screen.getAllByRole('button', { name: 'Αλλαγή' })[1]);
            expect(screen.queryByRole('group', { name: 'Τι αποφασίστηκε' })).not.toBeInTheDocument();
            expect(screen.queryByRole('button', { name: admin.decisionsPage.panel.notPublishedYet })).not.toBeInTheDocument();
        } finally {
            mockMeetingData.subjects = subjects;
        }
    });

    describe('the document of an item that the office entered', () => {
        const panelText = admin.decisionsPage.panel;
        const deletes = () => fetchMock.mock.calls.filter(([, init]) => (init as { method?: string } | undefined)?.method === 'DELETE');
        const openDocumentStep = async () => {
            store.decisions = [{ ...linkedDecision('s1', '11/2026'), enteredByOffice: true, voteResultPhrase: 'Ομόφωνα' } as ReturnType<typeof linkedDecision>];
            await renderPage();
            await userEvent.click(await screen.findByRole('button', { name: 'Αλλαγή' }));
            await screen.findByRole('group', { name: 'Τι αποφασίστηκε' });
            await userEvent.click(screen.getByRole('button', { name: panelText.toDocument }));
        };

        it.each([
            ['another decision to offer', [candidate({ subjectId: null })]],
            ['no other decision to offer', []],
        ])('is removed from the form after a confirmation, with %s', async (_, candidates) => {
            store.candidates = candidates;
            await openDocumentStep();
            await userEvent.click(screen.getByRole('button', { name: 'Αφαίρεση της 11/2026 χωρίς αντικατάσταση' }));
            expect(screen.getByText(/Όσα καταχωρίσατε για το θέμα μένουν/)).toBeInTheDocument();
            expect(deletes()).toHaveLength(0);

            await userEvent.click(screen.getByRole('button', { name: panelText.unlinkAction }));
            await waitFor(() => expect(deletes()).toHaveLength(1));
            expect(deletes()[0][0]).toContain('subjectId=s1');
        });

        it('is replaced from the form after a confirmation', async () => {
            store.candidates = [candidate({ subjectId: null })];
            await openDocumentStep();
            await userEvent.click(screen.getByRole('button', { name: /^Σύνδεση της απόφασης 637\/2026/ }));
            expect(screen.getByText(/Όσα καταχωρίσατε για το θέμα μένουν/)).toBeInTheDocument();
            expect(deletes()).toHaveLength(0);

            await userEvent.click(screen.getByRole('button', { name: panelText.replaceAction }));
            await waitFor(() => expect(postsOf('assignCandidate')).toEqual([{ action: 'assignCandidate', candidateId: 'cand-1', subjectId: 's1' }]));
            expect(deletes()).toHaveLength(1);
        });
    });

    describe('the title of an item that has only a document', () => {
        const text = admin.decisionsPage.entry;
        const openRow = async () => {
            await renderPage();
            await userEvent.click(await screen.findByRole('button', { name: 'Αλλαγή' }));
        };
        beforeEach(() => { store.decisions = [linkedDecision('s2', '12/2026')]; });

        it.each([
            ['a list of documents', [candidate({ subjectId: null })]],
            ['no other document to offer', []],
        ])('is changed from its link in the panel, with %s', async (_, candidates) => {
            store.candidates = candidates;
            mockSaveItemTitle.mockResolvedValue({ ok: true, entry: EMPTY_ENTRY });
            await openRow();
            await userEvent.click(await screen.findByRole('button', { name: text.changeTitle }));
            const field = screen.getByRole('textbox', { name: text.titleLabel });
            expect(field).toHaveValue('Παροχή εντολής σε δικηγόρο');
            expect(screen.getByRole('button', { name: text.save })).toBeDisabled();

            await userEvent.clear(field);
            expect(screen.getByRole('button', { name: text.save })).toBeDisabled();
            await userEvent.type(field, 'Νέος τίτλος');
            await userEvent.click(screen.getByRole('button', { name: text.save }));
            expect(mockSaveItemTitle).toHaveBeenCalledWith(CITY_ID, MEETING_ID, 's2', 'Νέος τίτλος');
            await waitFor(() => expect(screen.queryByRole('textbox', { name: text.titleLabel })).not.toBeInTheDocument());
            expect(store.posts).toEqual([]);
        });

        it('stays in the form when the save is refused, and the cancel goes back to the panel', async () => {
            mockSaveItemTitle.mockResolvedValue({ ok: false, code: 'invalid' });
            await openRow();
            await userEvent.click(await screen.findByRole('button', { name: text.changeTitle }));
            await userEvent.type(screen.getByRole('textbox', { name: text.titleLabel }), ' 2');
            await userEvent.click(screen.getByRole('button', { name: text.save }));
            await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ description: text.errors.invalid })));
            expect(screen.getByRole('textbox', { name: text.titleLabel })).toHaveValue('Παροχή εντολής σε δικηγόρο 2');

            await userEvent.click(screen.getByRole('button', { name: text.cancel }));
            expect(screen.getByRole('button', { name: text.changeTitle })).toBeInTheDocument();
        });

        it('has no link in the panel of a row with no document', async () => {
            await renderPage();
            await userEvent.click(await screen.findByRole('button', { name: 'Συμπλήρωση' }));
            expect(screen.queryByRole('button', { name: text.changeTitle })).not.toBeInTheDocument();
        });
    });

    it('names the item of a saved departure in the attendance form after the office withdrew the item', async () => {
        const { subjects, people } = mockMeetingData;
        Object.assign(mockMeetingData, {
            subjects: subjects.map(s => (s.id === 's1' ? { ...s, withdrawn: true } : s)),
            people: [{ id: 'a', name: 'Άννα Αλεξίου', roles: [{ administrativeBodyId: null, partyId: null, cityId: null, startDate: null, endDate: null }] }],
        });
        try {
            mockGetMeetingEntry.mockResolvedValue({
                ...EMPTY_ENTRY, rollCall: [{ personId: 'a', status: 'PRESENT' }], changes: [{ id: 'e1', personId: 'a', kind: 'DEPARTURE', subjectId: 's1' }],
            });
            await renderPage();
            await userEvent.click(await screen.findByRole('button', { name: admin.decisionsPage.entry.change }));
            expect(await screen.findByText(/^Άννα Αλεξίου αποχώρησε: απών από το .*Έγκριση απολογισμού$/)).toBeInTheDocument();
        } finally {
            Object.assign(mockMeetingData, { subjects, people });
        }
    });

    it('gives an entered item with no υπέρ the result of its votes, not the phrase of the office', async () => {
        store.decisions = [{ ...linkedDecision('s1', '11/2026'), enteredByOffice: true, voteResultPhrase: 'Κατά πλειοψηφία' } as ReturnType<typeof linkedDecision>];
        store.extractedData = [{
            subjectId: 's1',
            attendance: [{ personId: 'a', personName: 'Άννα Αλεξίου', status: 'PRESENT' }, { personId: 'b', personName: 'Βασίλης Βλάχος', status: 'PRESENT' }],
            votes: [{ personId: 'a', personName: 'Άννα Αλεξίου', voteType: 'AGAINST' }, { personId: 'b', personName: 'Βασίλης Βλάχος', voteType: 'ABSTAIN' }],
        }] as unknown as typeof store.extractedData;
        await renderPage();
        expect(await screen.findByText(decisionsTable.result.rejected)).toBeInTheDocument();
        expect(screen.queryByText(decisionsTable.result.majority)).not.toBeInTheDocument();
    });

    it('opens a saved party pick as one party, with the members of it present at the item now', async () => {
        const { people, parties } = mockMeetingData;
        const member = (id: string, name: string) => ({ id, name, roles: [
            { id: `${id}-party`, partyId: 'p1', administrativeBodyId: null, cityId: null, startDate: null, endDate: null },
        ] });
        Object.assign(mockMeetingData, {
            people: [member('a', 'Άννα Αλεξίου'), member('b', 'Βασίλης Βλάχος')],
            parties: [{ id: 'p1', name: 'Παράταξη Α', colorHex: '#123456' }],
        });
        try {
            store.decisions = [{ ...linkedDecision('s1', '11/2026'), enteredByOffice: true, voteResultPhrase: 'Κατά πλειοψηφία' } as ReturnType<typeof linkedDecision>];
            store.derivation = { votes: [], issues: [], rollCall: [], events: [], attendance: [
                { subjectId: 's1', personId: 'a', status: 'PRESENT', origin: 'derived' }, { subjectId: 's1', personId: 'b', status: 'ABSENT', origin: 'derived' },
            ] };
            mockGetMeetingEntry.mockResolvedValue({ ...EMPTY_ENTRY, picks: { s1: [{ kind: 'party', partyId: 'p1', vote: 'AGAINST' }] } });
            await renderPage();
            await userEvent.click(await screen.findByRole('button', { name: 'Αλλαγή' }));
            await screen.findByRole('group', { name: 'Τι αποφασίστηκε' });
            expect(screen.getAllByRole('button', { name: admin.decisionsPage.entry.removePick })).toHaveLength(1);
            expect(screen.getByText('· Άννα Αλεξίου')).toBeInTheDocument();
            expect(screen.queryByText(/Βασίλης Βλάχος/)).not.toBeInTheDocument();
        } finally {
            Object.assign(mockMeetingData, { people, parties });
        }
    });

    describe('the mayor, whose presence the minutes of a council print', () => {
        const { people, parties } = mockMeetingData;
        const { administrativeBody, administrativeBodyId } = mockMeetingData.meeting;
        const role = (over: object) => ({ partyId: null, administrativeBodyId: null, cityId: null, isHead: false, startDate: null, endDate: null, ...over });
        const party = role({ partyId: 'p1' });
        const onBody = role({ administrativeBodyId: 'b1' });
        const mayorRole = role({ cityId: CITY_ID, isHead: true });
        const former = { id: 'old', name: 'Παλιός Δήμαρχος', roles: [{ ...mayorRole, endDate: new Date('2020-01-01') }, party] };
        const deputy = { id: 'dep', name: 'Διονύσης Αντιδήμαρχος', roles: [role({ cityId: CITY_ID }), party] };
        const MAYOR = 'Μαρία Δημάρχου';
        const councillors = [
            { id: 'a', name: 'Άννα Αλεξίου', roles: [party, onBody] },
            { id: 'z', name: 'Ζωή Ζήση', roles: [party, onBody] },
        ];
        const ROWS = ['Άννα Αλεξίου', MAYOR, 'Ζωή Ζήση'];

        /** The page of a meeting of `type`, with the entry open to the office. */
        const renderBody = async (type: string, mayorRoles: object[]) => {
            Object.assign(mockMeetingData, {
                people: [former, deputy, ...councillors, { id: 'mayor', name: MAYOR, roles: [mayorRole, party, ...mayorRoles] }],
                parties: [{ id: 'p1', name: 'Παράταξη Α', colorHex: '#123456' }],
            });
            Object.assign(mockMeetingData.meeting, {
                dateTime: new Date(Date.now() - 2 * 86_400_000).toISOString(),
                administrativeBodyId: 'b1', administrativeBody: { id: 'b1', name: 'Σώμα', name_en: 'Body', type },
            });
            await renderPage();
        };
        const openAttendance = async () => userEvent.click(await screen.findByRole('button', { name: admin.decisionsPage.entry.guideAttendanceAction }));
        const rows = () => screen.getAllByRole('checkbox').map(box => box.closest('label')!.textContent);
        /** Opens the first empty item and the list of the people that a pick can name. */
        const openPicks = async () => {
            await userEvent.click(await screen.findByRole('button', { name: /^Συνέχεια:/ }));
            await userEvent.click(await screen.findByRole('button', { name: new RegExp(`^${admin.decisionsPage.entry.outcome.majority}`) }));
        };
        const offered = async (list: string) => {
            await userEvent.click(screen.getByRole('combobox', { name: list }));
            const names = (await screen.findAllByRole('option')).map(option => option.textContent);
            await userEvent.keyboard('{Escape}');
            return names;
        };

        beforeAll(() => {
            Element.prototype.hasPointerCapture = jest.fn(() => false);
            Element.prototype.scrollIntoView = jest.fn();
        });
        afterEach(() => {
            Object.assign(mockMeetingData, { people, parties });
            Object.assign(mockMeetingData.meeting, { administrativeBody, administrativeBodyId });
        });

        it.each([
            ['with no role on the council', []],
            ['with a role on the council, whom the minutes do not count as a member', [onBody]],
        ])('lists the mayor %s once, saves the presence, and counts the members alone', async (_case, mayorRoles) => {
            await renderBody('council', mayorRoles);
            await openAttendance();
            expect(rows()).toEqual(ROWS);
            expect(screen.getByText('2 παρόντες · 0 απόντες')).toBeInTheDocument();

            await userEvent.click(screen.getByRole('checkbox', { name: MAYOR }));
            expect(screen.getByRole('button', { name: `${MAYOR}: παρών` })).toBeInTheDocument();
            expect(screen.getByText('2 παρόντες · 0 απόντες')).toBeInTheDocument();

            mockSaveAttendance.mockResolvedValue({ ok: true, entry: EMPTY_ENTRY });
            await userEvent.click(screen.getByRole('button', { name: admin.decisionsPage.entry.save }));
            expect(mockSaveAttendance).toHaveBeenCalledWith(CITY_ID, MEETING_ID, { changes: [], rollCall: [
                { personId: 'a', status: 'PRESENT' }, { personId: 'mayor', status: 'ABSENT' }, { personId: 'z', status: 'PRESENT' },
            ] });
        });

        it.each([
            ['council', [], '2 παρόντες · 0 απόντες'],
            ['committee', [onBody], '3 παρόντες · 0 απόντες'],
        ])('counts the same members in the guide and in the form, for a saved roll call of a %s', async (type, mayorRoles, count) => {
            mockGetMeetingEntry.mockResolvedValue({ ...EMPTY_ENTRY, rollCall: ['a', 'mayor', 'z'].map(personId => ({ personId, status: 'PRESENT' as const })) });
            await renderBody(type, mayorRoles);
            expect(await screen.findByText(count)).toBeInTheDocument();
            await userEvent.click(screen.getByRole('button', { name: admin.decisionsPage.entry.change }));
            expect(await screen.findAllByText(count)).toHaveLength(2);
        });

        it.each([['no role', []], ['a role', [onBody]]])('offers no pick of a mayor with %s on the council, alone or in a party', async (_case, mayorRoles) => {
            await renderBody('council', mayorRoles);
            await openPicks();
            expect(await offered(admin.decisionsPage.entry.pickMember)).toEqual(['Άννα Αλεξίου (Παράταξη Α)', 'Ζωή Ζήση (Παράταξη Α)']);
            expect(await offered(admin.decisionsPage.entry.pickParty)).toEqual(['Παράταξη Α · 2 παρόντες στο θέμα']);
        });

        it('lists, counts and offers the mayor who is a member of the committee, as each member', async () => {
            await renderBody('committee', [onBody]);
            await openAttendance();
            expect(rows()).toEqual(ROWS);
            expect(screen.getByText('3 παρόντες · 0 απόντες')).toBeInTheDocument();
            await userEvent.click(screen.getByRole('button', { name: admin.decisionsPage.entry.cancel }));
            await openPicks();
            expect(await offered(admin.decisionsPage.entry.pickMember)).toContain(`${MAYOR} (Παράταξη Α)`);
        });

        it.each(['youthCouncil', 'committee'])('has no row for a mayor who is not a member of a body of type %s: its minutes have no line for the mayor', async type => {
            await renderBody(type, []);
            await openAttendance();
            expect(rows()).toEqual(['Άννα Αλεξίου', 'Ζωή Ζήση']);
        });
    });

    describe('the out-of-agenda items after the three questions', () => {
        const text = admin.decisionsPage.entry;
        const { subjects } = mockMeetingData;
        const ANSWERED = { ...EMPTY_ENTRY, rollCall: [{ personId: 'a', status: 'PRESENT' }] };
        const NONE = { ...ANSWERED, noOutOfAgendaItems: true };
        const ownItem = { id: 's3', name: 'Έκτακτη επιχορήγηση', agendaItemIndex: null, agendaItemTitle: null, nonAgendaReason: 'outOfAgenda', addedByOffice: true, withdrawn: false, description: null };
        const guide = () => screen.queryByText(text.guideAttendance);
        const button = (name: string) => screen.queryByRole('button', { name });

        beforeEach(() => { store.decisions = [linkedDecision('s1', '11/2026'), linkedDecision('s2', '12/2026')]; });
        afterEach(() => { mockMeetingData.subjects = subjects; });

        /** The office added one item, and each item has its result. */
        const withOwnItem = () => {
            Object.assign(mockMeetingData, { subjects: [...subjects, ownItem] });
            store.decisions.push(linkedDecision('s3', '13/2026'));
        };

        it('keeps the control that adds an item when the last answer closes the guide', async () => {
            mockGetMeetingEntry.mockResolvedValue(ANSWERED);
            await renderPage();
            await waitFor(() => expect(guide()).toBeInTheDocument());
            // One set of controls: the guide's.
            expect(screen.getAllByText(text.guideOutOfAgenda)).toHaveLength(1);

            mockSetNoOutOfAgendaItems.mockResolvedValue({ ok: true, entry: NONE });
            await userEvent.click(screen.getByRole('button', { name: text.guideNoOutOfAgenda }));
            await waitFor(() => expect(guide()).not.toBeInTheDocument());

            expect(screen.getByText(text.guideOutOfAgendaNone)).toBeInTheDocument();
            await userEvent.click(screen.getByRole('button', { name: text.add }));
            await userEvent.type(screen.getByRole('textbox', { name: text.addOutOfAgenda }), 'Έκτακτη επιχορήγηση');
            mockAddOutOfAgendaItem.mockResolvedValue({ ok: true, entry: ANSWERED });
            await userEvent.click(screen.getByRole('button', { name: text.guideAddItem }));
            expect(mockAddOutOfAgendaItem).toHaveBeenCalledWith(CITY_ID, MEETING_ID, 'Έκτακτη επιχορήγηση');
        });

        it('takes the answer «none» back, which opens the question in the guide alone', async () => {
            mockGetMeetingEntry.mockResolvedValue(NONE);
            await renderPage();
            const title = await screen.findByText(text.guideOutOfAgenda);
            expect(guide()).not.toBeInTheDocument();

            mockSetNoOutOfAgendaItems.mockResolvedValue({ ok: true, entry: ANSWERED });
            await userEvent.click(within(title.parentElement!).getByRole('button', { name: text.change }));
            expect(mockSetNoOutOfAgendaItems).toHaveBeenCalledWith(CITY_ID, MEETING_ID, false);
            await waitFor(() => expect(guide()).toBeInTheDocument());
            expect(screen.getAllByText(text.guideOutOfAgenda)).toHaveLength(1);
        });

        it('lists the items of the office and removes one', async () => {
            withOwnItem();
            mockGetMeetingEntry.mockResolvedValue(ANSWERED);
            await renderPage();
            const remove = await screen.findByRole('button', { name: `Διαγραφή: ${ownItem.name}` });
            expect(guide()).not.toBeInTheDocument();
            expect(button(text.add)).toBeInTheDocument();
            expect(button(text.guideNoOutOfAgenda)).not.toBeInTheDocument();

            mockRemoveOutOfAgendaItem.mockResolvedValue({ ok: true, entry: ANSWERED });
            await userEvent.click(remove);
            expect(mockRemoveOutOfAgendaItem).not.toHaveBeenCalled();
            await userEvent.click(screen.getByRole('button', { name: text.removeItemTitle }));
            expect(mockRemoveOutOfAgendaItem).toHaveBeenCalledWith(CITY_ID, MEETING_ID, 's3');
        });

        it('names in the confirmation the next item of the discussion order, and who arrived at the item', async () => {
            withOwnItem();
            mockGetMeetingEntry.mockResolvedValue({
                ...ANSWERED, changes: [{ id: 'e1', personId: 'gone', kind: 'ARRIVAL', subjectId: 's3' }],
                discussionOrder: ['s1', 's3', 's2'].map(id => ({ id, withdrawn: false, placeEstimated: false })),
            });
            await renderPage();
            await userEvent.click(await screen.findByRole('button', { name: `Διαγραφή: ${ownItem.name}` }));
            expect(screen.getByRole('dialog')).toHaveTextContent(`περνούν στο θέμα «#2 · ${subjects[1].name}». Αφορά: gone (προσέλευση).`);
        });

        it.each([
            ['opens', () => undefined],
            ['closes', () => {
                // Two items of the office, of which the removed one is the last item with no result.
                Object.assign(mockMeetingData, { subjects: [...mockMeetingData.subjects, { ...ownItem, id: 's4', name: 'Άδειο θέμα' }] });
            }],
        ] as Array<[string, () => void]>)('keeps what is typed in the open attendance form when the removal of an item %s the guide', async (how, prepare) => {
            withOwnItem();
            prepare();
            const removed = how === 'opens' ? 's3' : 's4';
            const order = (ids: string[]) => ids.map(id => ({ id, withdrawn: false, placeEstimated: false }));
            const entryWith = (ids: string[]) => ({ ...ANSWERED, rollCall: [{ personId: 'anna', status: 'PRESENT' }], discussionOrder: order(ids) });
            const all = mockMeetingData.subjects.map(s => s.id);
            const { people } = mockMeetingData;
            Object.assign(mockMeetingData, { people: [{ id: 'anna', name: 'Άννα Αλεξίου', roles: [{ id: 'r', cityId: CITY_ID, partyId: null, administrativeBodyId: null, name: null, isHead: false, startDate: null, endDate: null }] }] });
            try {
                mockGetMeetingEntry.mockResolvedValue(entryWith(all));
                await renderPage();
                await waitFor(() => (how === 'opens' ? expect(guide()).not.toBeInTheDocument() : expect(guide()).toBeInTheDocument()));
                const inGuide = guide() !== null;
                // The first «Αλλαγή» is the one of the guide, the last one that of the rail.
                await userEvent.click((await screen.findAllByRole('button', { name: text.change })).at(inGuide ? 0 : -1)!);
                await userEvent.click(await screen.findByRole('checkbox', { name: 'Άννα Αλεξίου' }));

                mockRemoveOutOfAgendaItem.mockImplementation(async () => {
                    Object.assign(mockMeetingData, { subjects: mockMeetingData.subjects.filter(s => s.id !== removed) });
                    return { ok: true, entry: entryWith(all.filter(id => id !== removed)) };
                });
                const title = mockMeetingData.subjects.find(s => s.id === removed)!.name;
                // A departure at the item, typed and not saved: the confirmation names it, and it then moves.
                const pickIn = async (label: string, option: RegExp) => {
                    await userEvent.click(screen.getByRole('combobox', { name: label }));
                    await userEvent.click(await screen.findByRole('option', { name: option }));
                };
                await pickIn(text.changeMember, /Αλεξίου/);
                await pickIn(text.changeItem, new RegExp(title));
                await userEvent.click(within(screen.getByRole('combobox', { name: text.changeItem }).closest('label')!.parentElement!).getByRole('button', { name: text.add }));
                await userEvent.click(screen.getByRole('button', { name: `Διαγραφή: ${title}` }));
                expect(screen.getByRole('dialog')).toHaveTextContent('Αφορά: anna (αποχώρηση).');
                await userEvent.click(screen.getByRole('button', { name: text.removeItemTitle }));
                await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
                expect(screen.getByRole('checkbox', { name: 'Άννα Αλεξίου' })).not.toBeChecked();
                // The form closes, and the guide then shows as the entry needs it.
                await userEvent.click(screen.getByRole('button', { name: text.cancel }));
                await waitFor(() => (inGuide ? expect(guide()).not.toBeInTheDocument() : expect(guide()).toBeInTheDocument()));
            } finally { Object.assign(mockMeetingData, { people }); }
        });

        it('shows no control after a summarize', async () => {
            withOwnItem();
            mockGetMeetingEntry.mockResolvedValue({ ...ANSWERED, summarized: true });
            await renderPage();
            await screen.findByRole('textbox', { name: text.protocolLabel });
            expect(screen.queryByText(text.guideOutOfAgenda)).not.toBeInTheDocument();
        });

        it('takes the card away when a write is refused because a summarize started after the page loaded', async () => {
            withOwnItem();
            mockGetMeetingEntry.mockResolvedValueOnce(ANSWERED).mockResolvedValue({ ...ANSWERED, summarized: true });
            mockRemoveOutOfAgendaItem.mockResolvedValue({ ok: false, code: 'summarizeRan' });
            await renderPage();
            await userEvent.click(await screen.findByRole('button', { name: `Διαγραφή: ${ownItem.name}` }));
            await userEvent.click(screen.getByRole('button', { name: text.removeItemTitle }));
            expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ description: text.errors.summarizeRan }));
            await waitFor(() => expect(screen.queryByText(text.guideOutOfAgenda)).not.toBeInTheDocument());
        });

        it('shows no card to a reader who cannot edit the records', async () => {
            withOwnItem();
            mockGetMeetingEntry.mockResolvedValue(ANSWERED);
            render(
                <NextIntlClientProvider locale="el" messages={{ admin, decisionsTable, Subject: el.Subject, Common: el.Common }}>
                    <TranscriptOptionsProvider rights={['records.read', 'minutes.export']} canCreateHighlights={false}>
                        <MeetingDecisionsPage cityAdmin={false} isSuperAdmin={false} bodySettings={null} minutesSend={null} />
                    </TranscriptOptionsProvider>
                </NextIntlClientProvider>,
            );
            await screen.findByRole('table', { name: 'Πίνακας αποφάσεων' });
            expect(mockGetMeetingEntry).not.toHaveBeenCalled();
            expect(screen.queryByText(text.guideOutOfAgenda)).not.toBeInTheDocument();
        });
    });

    it('says so when the entry does not load, and loads it again on request', async () => {
        mockGetMeetingEntry.mockRejectedValueOnce(new Error('lost'));
        await renderPage();
        expect(await screen.findByText(/Η καταχώριση του γραφείου δεν φορτώθηκε\./)).toBeInTheDocument();
        mockGetMeetingEntry.mockResolvedValue(EMPTY_ENTRY);
        await userEvent.click(screen.getByRole('button', { name: 'Δοκιμή ξανά' }));
        expect(await screen.findByRole('textbox', { name: 'Αριθ. Πρωτ. του πίνακα' })).toBeInTheDocument();
    });
});
