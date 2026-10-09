import { act, fireEvent, render, screen } from '@testing-library/react';
import { CityRow } from '../CityRow';
import { fetchCityDecisionDetail } from '../actions';
import { emptyCoverage, MEETING_ROW_CAP } from '@/lib/db/decisionHealthDerive';
import type { CityDecisionHealth } from '@/lib/db/decisionHealth';
import type { CityDecisionDetail, CityMeetingRow } from '@/lib/db/decisionHealthDetail';

jest.mock('next-intl', () => ({
    useTranslations: () => Object.assign(
        (key: string, values?: Record<string, unknown>) =>
            values ? `${key}(${Object.values(values).join(',')})` : key,
        { rich: (key: string) => key },
    ),
    useLocale: () => 'el',
}));
jest.mock('@/i18n/routing', () => ({
    Link: ({ children, prefetch, ...props }: React.PropsWithChildren<Record<string, unknown>>) => <a {...props}>{children}</a>,
}));
const refresh = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
jest.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock('@/lib/actions/decisions', () => ({ resolveCandidateConflict: jest.fn() }));
jest.mock('@/components/meetings/decisions/ConfirmSheet', () => ({ ConfirmSheet: () => null }));
jest.mock('../BodyRows', () => ({ BodyRows: () => null }));
jest.mock('../actions', () => ({ fetchCityDecisionDetail: jest.fn() }));

const city: CityDecisionHealth = {
    cityId: 'c', cityName: 'Πόλη', cityNameEn: 'City', inScope: true, diavgeiaUid: null,
    ...emptyCoverage(), recent: emptyCoverage(),
    unplacedCandidates: 0, conflicts: 0, failedMeetings: 0, bodies: [],
    unplaceable: { sameDayOtherBody: 0, nearbySessionMissing: 0, sessionUnknown: 0, total: 0 },
    lastPollAt: null,
};

const row = (i: number, unplaced: number, conflicts = 0): CityMeetingRow => ({
    id: `m${i}`, name: `Συνεδρίαση ${i}`, name_en: null, kind: null, urgent: false, sessionNumber: null,
    dateTime: new Date('2026-03-01T09:00:00Z'), administrativeBodyId: null, sessionDate: '2026-03-01',
    coverage: 'tooFresh', unplaced, conflicts, pollFailed: false, surplus: 0,
    conflictDocuments: [], unplacedDocuments: [],
});

const detail = (meetings: CityMeetingRow[]): CityDecisionDetail => ({ meetings, missingSessions: [], timezone: 'Europe/Athens' });

const open = async () => {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Πόλη' })); });
};

beforeEach(() => {
    jest.mocked(fetchCityDecisionDetail).mockReset();
    refresh.mockReset();
});

describe('CityRow', () => {
    test('the chips sum the meeting rows, all of them, and the page renders at most MEETING_ROW_CAP rows', async () => {
        // One meeting more than the cap; each holds 2 unplaced decisions, the first also a conflict.
        const meetings = Array.from({ length: MEETING_ROW_CAP + 1 }, (_, i) => row(i, 2, i === 0 ? 1 : 0));
        jest.mocked(fetchCityDecisionDetail).mockResolvedValue(detail(meetings));
        render(<CityRow city={city} state="needsTriage" label="Πόλη" />);
        await open();

        const chips = screen.getAllByRole('button').map(b => b.textContent ?? '');
        expect(chips).toContain(`filters.unplaced ${2 * (MEETING_ROW_CAP + 1)}`);
        expect(chips).toContain('filters.conflicts 1');
        expect(chips).toContain(`filters.pending ${2 * (MEETING_ROW_CAP + 1) + 1}`);
        expect(screen.getByText(`filters.pendingDesc(${MEETING_ROW_CAP + 1})`)).toBeInTheDocument();
        expect(screen.getByText(`meetings.capped(${MEETING_ROW_CAP})`)).toBeInTheDocument();
        expect(screen.getAllByText(/^Συνεδρίαση \d+$/)).toHaveLength(MEETING_ROW_CAP);
    });

    test('a refresh of the page fetches an open city again', async () => {
        jest.mocked(fetchCityDecisionDetail)
            .mockResolvedValueOnce(detail([row(0, 3)]))
            .mockResolvedValueOnce(detail([row(0, 2)]));
        const { rerender } = render(<CityRow city={city} state="needsTriage" label="Πόλη" refreshKey={0} />);
        await open();
        expect(screen.getAllByRole('button').map(b => b.textContent)).toContain('filters.unplaced 3');

        await act(async () => { rerender(<CityRow city={city} state="needsTriage" label="Πόλη" refreshKey={1} />); });
        expect(fetchCityDecisionDetail).toHaveBeenCalledTimes(2);
        expect(screen.getAllByRole('button').map(b => b.textContent)).toContain('filters.unplaced 2');
        // The page refreshes the router once; a row does not.
        expect(refresh).not.toHaveBeenCalled();
    });

    test('a closed city forgets its rows at a refresh, and fetches them when it opens', async () => {
        jest.mocked(fetchCityDecisionDetail)
            .mockResolvedValueOnce(detail([row(0, 3)]))
            .mockResolvedValueOnce(detail([row(0, 2)]));
        const { rerender } = render(<CityRow city={city} state="needsTriage" label="Πόλη" refreshKey={0} />);
        await open();
        await open(); // closes it
        await act(async () => { rerender(<CityRow city={city} state="needsTriage" label="Πόλη" refreshKey={1} />); });
        expect(fetchCityDecisionDetail).toHaveBeenCalledTimes(1);

        await open();
        expect(fetchCityDecisionDetail).toHaveBeenCalledTimes(2);
        expect(screen.getAllByRole('button').map(b => b.textContent)).toContain('filters.unplaced 2');
    });
});
