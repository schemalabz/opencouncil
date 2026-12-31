import { render, screen } from '@testing-library/react';
import { ROLE_RIGHTS } from '@/lib/auth/rights';
import { TranscriptOptionsProvider } from '@/components/meetings/options/OptionsContext';
import Subject from '../subject';

const mockMeetingData = jest.fn();

jest.mock('next-intl', () => ({ useTranslations: () => (key: string) => key, useLocale: () => 'el' }));
jest.mock('next-auth/react', () => ({ useSession: () => ({ data: null }) }));
jest.mock('next/navigation', () => ({ notFound: jest.fn() }));
jest.mock('swr', () => ({ __esModule: true, default: () => ({}) }));
jest.mock('@/i18n/routing', () => ({ Link: () => null }));
jest.mock('@/lib/actions/decisions', () => ({}));
const mockTakesNoDecisions = jest.fn(() => true);
jest.mock('@/lib/tasks/pollDecisionsBackoff', () => ({ takesNoDecisions: () => mockTakesNoDecisions() }));
jest.mock('@/lib/analytics/capture', () => ({ captureEvent: jest.fn() }));
jest.mock('@/hooks/useLocalizeText', () => { const localize = (text: string) => text; return { useLocalizeText: () => localize }; });
jest.mock('@/contexts/SubjectHeaderContext', () => { const setSubjectHeader = jest.fn(); return { useSubjectHeader: () => ({ setSubjectHeader }) }; });
jest.mock('@/components/map/map', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/meetings/bar/BarDataContext', () => { const intervalsBySubject = new Map(); return { useBarData: () => ({ intervalsBySubject }) }; });
jest.mock('@/components/meetings/bar/BarHighlightContext', () => { const setPageHighlight = jest.fn(); return { useBarHighlightActions: () => ({ setPageHighlight }) }; });
jest.mock('@/components/meetings/bar/PlaybackBar', () => { const setMode = jest.fn(); return { useBarMode: () => ({ setMode }) }; });
jest.mock('@/components/meetings/CouncilMeetingDataContext', () => ({ useCouncilMeetingData: () => mockMeetingData() }));
jest.mock('@/components/meetings/VideoProvider', () => ({ useVideo: () => ({ seekToAndPlay: jest.fn() }) }));
jest.mock('@/components/meetings/stage/useMeetingStage', () => ({ useMeetingStage: () => ({ presentation: null, deadline: null }) }));
jest.mock('@/components/meetings/stage/PendingNote', () => ({ PendingNote: () => null }));
jest.mock('@/lib/meetingPresentation', () => ({ presentationPendingKind: () => null }));
jest.mock('@/components/meetings/decisions/DecisionDocumentSheet', () => ({ DecisionDocumentSheet: () => null }));
jest.mock('@/components/persons/PersonBadge', () => ({ PersonBadge: () => null }));
jest.mock('@/components/FormattedTextDisplay', () => ({ FormattedTextDisplay: () => null }));
jest.mock('@/components/AIGeneratedBadge', () => ({ AIGeneratedBadge: () => null }));
jest.mock('@/components/TopicPill', () => ({ TopicPill: () => null }));
jest.mock('@/components/AIDisclosure', () => ({ AIDisclosure: () => null }));
jest.mock('@/components/subject/SubjectImage', () => ({ SubjectImage: () => null }));
jest.mock('@/components/subject/SubjectImageAdminControls', () => ({ SubjectImageAdminControls: () => null }));
jest.mock('../context', () => ({ SubjectContext: () => null }));
jest.mock('../DebugUtterances', () => ({ DebugUtterances: () => null }));
jest.mock('../DecisionCard', () => ({ DecisionCard: () => null }));
jest.mock('../grouped-discussion-notice', () => ({ GroupedDiscussionNotice: () => null }));
jest.mock('../ContributionCard', () => ({ ContributionCard: () => null }));
jest.mock('../DiscussionStats', () => ({ DiscussionStats: () => null, DiscussionBand: () => null }));
jest.mock('../StatementSpeakers', () => ({ StatementSpeakers: () => null }));
jest.mock('../SubjectSubscribeCard', () => ({ SubjectSubscribeCard: () => null }));
jest.mock('../SubjectAdminControls', () => ({ SubjectAdminControls: () => null }));
jest.mock('../VotingSection', () => ({ VotingSection: () => null }));

const person = { id: 'p1', name: 'Άννα Αλεξίου', roles: [] };

function renderSubject(role: 'admin' | 'records', over: Record<string, unknown> = {}) {
    mockMeetingData.mockReturnValue({
        subjects: [{
            id: 's1', name: 'Θέμα', withdrawn: false, noDecision: false, nonAgendaReason: null, agendaItemIndex: 1, agendaSectionIndex: null,
            contributions: [], decision: null, topic: null, location: null,
            votes: [{ voteType: 'AGAINST', person }], attendance: [{ status: 'PRESENT', person }], ...over,
        }],
        meeting: { id: 'm1', cityId: 'zografou', format: 'inPerson', noRecording: false, dateTime: new Date('2026-07-21T16:00:00Z') },
        city: { id: 'zografou', realm: 'greece' }, taskStatus: {}, getPerson: () => undefined, getParty: () => undefined,
    });
    render(
        <TranscriptOptionsProvider rights={[...ROLE_RIGHTS[role]]} canCreateHighlights={false}>
            <Subject subjectId="s1" />
        </TranscriptOptionsProvider>,
    );
}

describe('the decision card of the subject page with no document', () => {
    beforeEach(() => { mockTakesNoDecisions.mockReturnValue(false); });
    afterEach(() => { mockTakesNoDecisions.mockReturnValue(true); });

    it.each([
        ['waits for a decision', {}, 'noDecisionDescription'],
        ['took no decision', { noDecision: true, withdrawnOrNoDecisionSetByOffice: true }, 'noDecisionTaken'],
        ['was withdrawn, by the office', { withdrawn: true, nonAgendaReason: 'outOfAgenda', withdrawnOrNoDecisionSetByOffice: true }, 'withdrawnLong'],
        ['was not accepted as urgent', { withdrawn: true, nonAgendaReason: 'outOfAgenda', withdrawnOrNoDecisionSetByOffice: false }, 'notApprovedLong'],
    ])('says what is true of an item that %s', (_, over, text) => {
        renderSubject('admin', over);
        const said = ['noDecisionDescription', 'noDecisionTaken', 'withdrawnLong', 'notApprovedLong'].filter(key => screen.queryAllByText(key).length > 0);
        expect(said).toEqual([text]);
    });
});

describe('the voting section of the subject page', () => {
    it('shows to a viewer with `admin`', () => {
        renderSubject('admin');
        expect(screen.getByText('voting')).toBeInTheDocument();
    });

    it('stays hidden from the role «Πρακτικά», whose rows hold the persons', () => {
        renderSubject('records');
        expect(screen.getByRole('heading', { level: 1, name: 'Θέμα' })).toBeInTheDocument();
        expect(screen.queryByText('voting')).toBeNull();
    });
});
