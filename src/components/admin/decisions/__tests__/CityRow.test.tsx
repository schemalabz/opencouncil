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
const toast = jest.fn();
jest.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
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

const chips = () => screen.getAllByRole('button').map(b => b.textContent);

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(r => { resolve = r; });
    return { promise, resolve };
}

beforeEach(() => {
    jest.mocked(fetchCityDecisionDetail).mockReset();
    refresh.mockReset();
    toast.mockReset();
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

    test('a refresh that resolves after the city closed still lands, so the city reopens on it', async () => {
        const fresh = deferred<CityDecisionDetail>();
        jest.mocked(fetchCityDecisionDetail)
            .mockResolvedValueOnce(detail([row(0, 3)]))
            .mockReturnValueOnce(fresh.promise);
        const { rerender } = render(<CityRow city={city} state="needsTriage" label="Πόλη" refreshKey={0} />);
        await open();
        await act(async () => { rerender(<CityRow city={city} state="needsTriage" label="Πόλη" refreshKey={1} />); });
        await open(); // closes it
        await act(async () => { fresh.resolve(detail([row(0, 2)])); });

        await open();
        expect(fetchCityDecisionDetail).toHaveBeenCalledTimes(2);
        expect(chips()).toContain('filters.unplaced 2');
    });

    test('an older response that resolves after a newer one does not replace it', async () => {
        const first = deferred<CityDecisionDetail>();
        jest.mocked(fetchCityDecisionDetail)
            .mockReturnValueOnce(first.promise)
            .mockResolvedValueOnce(detail([row(0, 2)]));
        const { rerender } = render(<CityRow city={city} state="needsTriage" label="Πόλη" refreshKey={0} />);
        await open();
        await act(async () => { rerender(<CityRow city={city} state="needsTriage" label="Πόλη" refreshKey={1} />); });
        expect(chips()).toContain('filters.unplaced 2');

        await act(async () => { first.resolve(detail([row(0, 3)])); });
        expect(chips()).toContain('filters.unplaced 2');
        expect(chips()).not.toContain('filters.unplaced 3');
    });

    test('a refresh while the city is closed drops a load still in flight, and the city fetches when it opens', async () => {
        const first = deferred<CityDecisionDetail>();
        jest.mocked(fetchCityDecisionDetail)
            .mockReturnValueOnce(first.promise)
            .mockResolvedValueOnce(detail([row(0, 2)]));
        const { rerender } = render(<CityRow city={city} state="needsTriage" label="Πόλη" refreshKey={0} />);
        await open();
        await open(); // closes it
        await act(async () => { rerender(<CityRow city={city} state="needsTriage" label="Πόλη" refreshKey={1} />); });
        await act(async () => { first.resolve(detail([row(0, 3)])); });
        expect(fetchCityDecisionDetail).toHaveBeenCalledTimes(1);

        await open();
        expect(fetchCityDecisionDetail).toHaveBeenCalledTimes(2);
        expect(chips()).toContain('filters.unplaced 2');
    });

    test('a failed load shows the error toast and closes the city', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.mocked(fetchCityDecisionDetail).mockRejectedValueOnce(new Error('down'));
        render(<CityRow city={city} state="needsTriage" label="Πόλη" />);
        await open();
        expect(toast).toHaveBeenCalledWith({ title: 'detailError', variant: 'destructive' });
        expect(screen.getByRole('button', { name: 'Πόλη' })).toHaveAttribute('aria-expanded', 'false');
        jest.mocked(console.error).mockRestore();
    });

    test('a failed refresh that replaced the first load shows the error toast and closes the city', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const first = deferred<CityDecisionDetail>();
        jest.mocked(fetchCityDecisionDetail)
            .mockReturnValueOnce(first.promise)
            .mockRejectedValueOnce(new Error('down'));
        const { rerender } = render(<CityRow city={city} state="needsTriage" label="Πόλη" refreshKey={0} />);
        await open();
        await act(async () => { rerender(<CityRow city={city} state="needsTriage" label="Πόλη" refreshKey={1} />); });
        expect(toast).toHaveBeenCalledWith({ title: 'detailError', variant: 'destructive' });
        expect(screen.getByRole('button', { name: 'Πόλη' })).toHaveAttribute('aria-expanded', 'false');
        jest.mocked(console.error).mockRestore();
    });
});
