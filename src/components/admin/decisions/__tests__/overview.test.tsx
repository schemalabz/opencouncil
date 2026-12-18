import { act, fireEvent, render, screen } from '@testing-library/react';
import { DecisionsOverview } from '../DecisionsOverview';
import { MeetingRows } from '../MeetingRows';
import { CoverageStrip } from '../CoverageStrip';
import { emptyCoverage, type CoverageMeasures } from '@/lib/db/decisionHealthDerive';
import type { CityDecisionHealth } from '@/lib/db/decisionHealth';
import type { CityMeetingRow } from '@/lib/db/decisionHealthDetail';
import type { MeetingGroup } from '../meetingGroups';

// Figures below are the real production readings of 2026-09-12, so the
// rendering is checked against the shapes the
// page actually receives — including the two cities the redesign exists for:
// Χανιά, whose gap is almost entirely the municipality's, and Σαμοθράκη, whose
// gap is entirely ours. The old single grey block drew the two alike.

jest.mock('next-intl', () => ({
    useTranslations: () => Object.assign(
        (key: string, values?: Record<string, unknown>) =>
            values ? `${key}(${Object.values(values).join(',')})` : key,
        { rich: (key: string) => key },
    ),
    useLocale: () => 'el',
}));

const refresh = jest.fn();
// One object for every render, as Next's `useRouter` gives: a new one would
// run the effects that depend on the router again at each render.
const mockRouter = { refresh };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }));

jest.mock('@/i18n/routing', () => ({
    Link: ({ children, prefetch, ...props }: React.PropsWithChildren<Record<string, unknown>>) => (
        <a {...props}>{children}</a>
    ),
}));

// The city expansion pulls server actions, the toast hook and the confirm
// sheet; none of them is what these assertions are about.
jest.mock('../CityRow', () => ({
    CityRow: ({ label }: { label: string }) => <div data-testid="city-row">{label}</div>,
}));

const coverage = (
    eligible: number, linked: number, content: number,
    ourCauses: number, theirs: number,
): CoverageMeasures => ({
    ...emptyCoverage(),
    meetings: 5, polledMeetings: 5,
    eligibleSubjects: eligible, linkedSubjects: linked, contentLinks: content,
    unmatchedTaxonomy: {
        notProcessed: 0, candidatesUnmatched: ourCauses, nothingFetched: theirs, duplicateSubject: 0,
    },
});

const city = (
    cityId: string, cityName: string, all: CoverageMeasures, recent: CoverageMeasures,
    queues: Partial<Pick<CityDecisionHealth, 'unplacedCandidates' | 'conflicts' | 'failedMeetings'>> = {},
): CityDecisionHealth => ({
    cityId, cityName, cityNameEn: cityId, realm: 'greece', siteUrl: 'https://opencouncil.gr', inScope: true, diavgeiaUid: 'UID',
    ...all,
    recent,
    unplacedCandidates: 0, conflicts: 0, failedMeetings: 0, ...queues,
    bodies: [],
    unplaceable: { sameDayOtherBody: 0, nearbySessionMissing: 0, sessionUnknown: 0, total: 0 },
    lastPollAt: new Date('2026-09-11T06:00:00Z'),
});

const CITIES: CityDecisionHealth[] = [
    city('chania', 'Χανιά', coverage(2614, 2365, 2100, 17, 232), coverage(131, 125, 120, 1, 5), { unplacedCandidates: 23 }),
    city('samothraki', 'Σαμοθράκη', coverage(182, 34, 30, 148, 0), coverage(31, 13, 12, 18, 0), { unplacedCandidates: 11 }),
    city('argos', 'Άργος - Μυκήνες', coverage(365, 331, 300, 19, 15), coverage(103, 77, 70, 12, 14), { unplacedCandidates: 52 }),
];

describe('DecisionsOverview refresh on return', () => {
    let visibility: DocumentVisibilityState;
    // jsdom does not model the focus of the window: its `hasFocus()` only
    // tells whether an element got focus. A focus inside a frame of the page
    // leaves the window focused, as in a browser.
    let windowFocused: boolean;
    beforeEach(() => {
        jest.useFakeTimers();
        refresh.mockReset();
        visibility = 'visible';
        windowFocused = true;
        jest.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
        jest.spyOn(document, 'hasFocus').mockImplementation(() => windowFocused);
    });
    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
        document.body.querySelectorAll('iframe').forEach(frame => frame.remove());
    });

    // A browser fires `blur` and then `visibilitychange` when the reader leaves
    // the tab, and `visibilitychange` and then `focus` when the reader comes back.
    const leaveTab = () => act(() => {
        windowFocused = false;
        window.dispatchEvent(new Event('blur'));
        visibility = 'hidden';
        document.dispatchEvent(new Event('visibilitychange'));
        jest.runOnlyPendingTimers();
    });
    const returnToTab = () => act(() => {
        visibility = 'visible';
        document.dispatchEvent(new Event('visibilitychange'));
        windowFocused = true;
        window.dispatchEvent(new Event('focus'));
    });
    const leaveWindow = () => act(() => {
        windowFocused = false;
        window.dispatchEvent(new Event('blur'));
        jest.runOnlyPendingTimers();
    });
    const returnToWindow = () => act(() => {
        windowFocused = true;
        window.dispatchEvent(new Event('focus'));
    });
    // The confirm sheet shows the PDF in a frame: a click on it takes the
    // focus out of the window, and a click on the sheet brings it back.
    const frameRoundTrip = () => {
        const frame = document.createElement('iframe');
        document.body.appendChild(frame);
        act(() => {
            frame.focus();
            window.dispatchEvent(new Event('blur'));
            jest.runOnlyPendingTimers();
        });
        act(() => { frame.blur(); });
        returnToWindow();
    };

    test('focus that follows no departure from the page does not refresh', () => {
        render(<DecisionsOverview cities={CITIES} />);
        returnToTab();
        expect(refresh).not.toHaveBeenCalled();
    });

    test('focus that comes back from a frame inside the page does not refresh', () => {
        render(<DecisionsOverview cities={CITIES} />);
        frameRoundTrip();
        expect(refresh).not.toHaveBeenCalled();
    });

    test('a check of the blur that runs after the return does not mark a departure', () => {
        render(<DecisionsOverview cities={CITIES} />);
        // The reader comes back within the task that follows the blur.
        act(() => {
            windowFocused = false;
            window.dispatchEvent(new Event('blur'));
            visibility = 'hidden';
            document.dispatchEvent(new Event('visibilitychange'));
        });
        returnToTab();
        expect(refresh).toHaveBeenCalledTimes(1);
        act(() => { jest.runOnlyPendingTimers(); });
        act(() => { jest.advanceTimersByTime(6_000); });
        frameRoundTrip();
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    test('a return from another tab refreshes the page once, whatever the number of cities', () => {
        render(<DecisionsOverview cities={CITIES} />);
        leaveTab();
        expect(refresh).not.toHaveBeenCalled();
        returnToTab();
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    test('a return from another tab refreshes once when the focus was in a frame of the page', () => {
        render(<DecisionsOverview cities={CITIES} />);
        const frame = document.createElement('iframe');
        document.body.appendChild(frame);
        act(() => {
            frame.focus();
            window.dispatchEvent(new Event('blur'));
            jest.runOnlyPendingTimers();
        });
        // The window has no focus to lose any more: only the tab goes hidden.
        act(() => {
            visibility = 'hidden';
            document.dispatchEvent(new Event('visibilitychange'));
        });
        returnToTab();
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    test('a return from another window refreshes the page once', () => {
        render(<DecisionsOverview cities={CITIES} />);
        leaveWindow();
        returnToWindow();
        returnToWindow();
        expect(refresh).toHaveBeenCalledTimes(1);
        // A later focus with no departure in between is not a second return.
        act(() => { jest.advanceTimersByTime(5_000); });
        returnToWindow();
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    test('a second return refreshes again after the throttle, and not before it', () => {
        render(<DecisionsOverview cities={CITIES} />);
        leaveTab();
        returnToTab();
        expect(refresh).toHaveBeenCalledTimes(1);

        act(() => { jest.advanceTimersByTime(1_000); });
        leaveTab();
        returnToTab();
        expect(refresh).toHaveBeenCalledTimes(1);

        act(() => { jest.advanceTimersByTime(5_000); });
        leaveTab();
        returnToTab();
        expect(refresh).toHaveBeenCalledTimes(2);
    });
});

describe('DecisionsOverview', () => {
    test('orders the cities of one state by the work that is ours, not by size', () => {
        const big = city('big', 'Μεγάλος', coverage(1000, 990, 990, 2, 8), coverage(50, 50, 50, 0, 0));
        const small = city('small', 'Μικρός', coverage(41, 22, 22, 15, 4), coverage(41, 22, 22, 15, 4));
        render(<DecisionsOverview cities={[big, small]} />);
        expect(screen.getAllByTestId('city-row').map(row => row.textContent)).toEqual(['Μικρός', 'Μεγάλος']);
    });

    test('offers no window control: every number covers the same period', () => {
        render(<DecisionsOverview cities={CITIES} />);
        expect(screen.queryByText('window.d30')).toBeNull();
        expect(screen.queryByText('window.d90')).toBeNull();
        expect(screen.queryByText('window.all')).toBeNull();
        expect(screen.getByText('scopeNote')).toBeInTheDocument();
    });

    test('names all four bands, so our gap reads apart from theirs', () => {
        render(<DecisionsOverview cities={CITIES} />);
        for (const band of ['bandLabel.read', 'bandLabel.unread', 'bandLabel.ourGap', 'bandLabel.theirGap']) {
            expect(screen.getByText(band)).toBeInTheDocument();
        }
        // 17 + 148 + 19 ours against 232 + 0 + 15 theirs, summed across the three cities.
        expect(screen.getByText('184')).toBeInTheDocument();
        expect(screen.getByText('247')).toBeInTheDocument();
    });
});

describe('CoverageStrip', () => {
    test('draws the two gaps as separate widths', () => {
        // Χανιά: 2,100 read, 265 unread, 17 ours, 232 theirs of 2,614.
        const { container } = render(<CoverageStrip coverage={coverage(2614, 2365, 2100, 17, 232)} />);
        const widths = [...container.querySelectorAll('i')].map(i => i.getAttribute('style'));
        expect(widths).toHaveLength(4);
        expect(widths[2]).toContain(`${(100 * 17) / 2614}%`);
        expect(widths[3]).toContain(`${(100 * 232) / 2614}%`);
    });

    test('the bar takes focus and then explains every band, so a keyboard reaches the explanations', async () => {
        render(<CoverageStrip coverage={coverage(2614, 2365, 2100, 17, 232)} />);
        const bar = screen.getByRole('img');
        expect(bar).toHaveAttribute('tabindex', '0');
        fireEvent.focus(bar);
        for (const band of ['read', 'unread', 'ourGap', 'theirGap']) {
            expect((await screen.findAllByText(new RegExp(`bandExplain\\.${band}`))).length).toBeGreaterThan(0);
        }
    });

    test('the tooltip splits our gap into its causes, each with its count', async () => {
        const record: CoverageMeasures = {
            ...emptyCoverage(),
            meetings: 3, polledMeetings: 3,
            eligibleSubjects: 20, linkedSubjects: 10, contentLinks: 8,
            unmatchedTaxonomy: { notProcessed: 2, candidatesUnmatched: 1, duplicateSubject: 3, nothingFetched: 4 },
        };
        render(<CoverageStrip coverage={record} />);
        const bar = screen.getByRole('img');
        // The causes are in the tooltip only; the label still names the four bands.
        expect(bar).toHaveAttribute('aria-label', 'bandCount.read(8) · bandCount.unread(2) · bandCount.ourGap(6) · bandCount.theirGap(4)');
        fireEvent.focus(bar);
        const [ourGap] = await screen.findAllByText('bandCount.ourGap(6)');
        const causes = [...(ourGap.closest('li')?.querySelectorAll('li') ?? [])].map(li => li.textContent);
        expect(causes).toHaveLength(3);
        expect(causes).toEqual(expect.arrayContaining([
            'bandCause.notProcessed(2)', 'bandCause.candidatesUnmatched(1)', 'bandCause.duplicateSubject(3)',
        ]));
        // nothingFetched draws in the grey band: the amber line does not list it.
        const [theirGap] = await screen.findAllByText('bandCount.theirGap(4)');
        expect(theirGap.closest('li')?.querySelectorAll('li')).toHaveLength(0);
    });

    test('an empty scope draws no band rather than dividing by zero', () => {
        const { container } = render(<CoverageStrip coverage={emptyCoverage()} />);
        for (const i of container.querySelectorAll('i')) expect(i.getAttribute('style')).toContain('0%');
    });
});

const meetingRow = (over: Partial<CityMeetingRow>): CityMeetingRow => ({
    id: 'm', name: 'Δημοτικό Συμβούλιο', name_en: null, kind: null, urgent: false, sessionNumber: null, dateTime: new Date('2026-04-06T09:00:00Z'), surplus: 0, administrativeBodyId: 'b1', sessionDate: '2026-04-06',
    coverage: 'tooFresh', unplaced: 0, conflicts: 0, pollFailed: false,
    conflictDocuments: [], unplacedDocuments: [], ...over,
});

const group = (meeting: CityMeetingRow, rows: MeetingGroup['rows'] = []): MeetingGroup =>
    ({ meeting, rows, hiddenRows: 0 });

describe('MeetingRows', () => {
    const renderRows = (groups: MeetingGroup[]) => render(
        <MeetingRows cityId="samothraki" siteUrl="https://opencouncil.gr" timezone="Europe/Athens" groups={groups}
            onViewDoc={jest.fn()} onConflict={jest.fn()} />,
    );

    test('a meeting too recent to measure says so instead of drawing a bar', () => {
        const { container } = renderRows([group(meetingRow({
            id: 'fresh', sessionDate: '2026-09-01', name: 'Δημοτική Επιτροπή 01/09/26', unplaced: 4,
        }))]);
        expect(screen.getByText('meetings.tooFresh')).toBeInTheDocument();
        expect(container.querySelectorAll('i')).toHaveLength(0);
        // The queue still shows: an unplaced document is work the day it arrives.
        expect(screen.getByText('4')).toBeInTheDocument();
    });

    test('a mature meeting shows its ratio and its bar', () => {
        const { container } = renderRows([group(meetingRow({
            id: 'mature', coverage: coverage(19, 0, 0, 19, 0),
        }))]);
        expect(screen.getByText('0')).toBeInTheDocument();
        expect(screen.getByText('/ 19')).toBeInTheDocument();
        expect(container.querySelectorAll('i')).toHaveLength(4);
    });

    test('explains each band in the bar instead of listing causes beside it', async () => {
        renderRows([group(meetingRow({ coverage: coverage(19, 0, 0, 19, 0) }))]);
        // The ledger of causes is gone; the bar carries the meaning, on focus as on hover.
        expect(screen.queryByText(/taxonomy\./)).toBeNull();
        fireEvent.focus(screen.getByRole('img'));
        expect((await screen.findAllByText(/bandExplain\.ourGap/)).length).toBeGreaterThan(0);
        expect((await screen.findAllByText(/bandExplain\.theirGap/)).length).toBeGreaterThan(0);
    });

    test('the whole heading opens the meeting, in a new tab', () => {
        const { container } = renderRows([group(meetingRow({ id: 'm7', coverage: coverage(4, 4, 4, 0, 0) }))]);
        const link = container.querySelector('a[href="https://opencouncil.gr/samothraki/m7/decisions"]');
        expect(link).not.toBeNull();
        expect(link?.getAttribute('target')).toBe('_blank');
        // The date and the name both live inside the link, not beside it.
        expect(link?.textContent).toContain('Δημοτικό Συμβούλιο');
        expect(container.querySelectorAll('a[href="https://opencouncil.gr/samothraki/m7/decisions"]')).toHaveLength(1);
    });

    test('flags a meeting holding more loose decisions than subjects missing one', () => {
        // The data layer computes the surplus; the row draws what it is given.
        renderRows([group(meetingRow({
            coverage: coverage(8, 6, 6, 2, 0), unplaced: 5, surplus: 3,
        }))]);
        expect(screen.getByText('+3')).toBeInTheDocument();
        // The explanation is reachable by keyboard and screen reader, not only by hover.
        const mark = screen.getByText('+3').closest('button');
        expect(mark).not.toBeNull();
        expect(mark?.textContent).toContain('meetings.surplusExplain');
    });

    test('stays quiet when the documents fit the subjects that lack one', () => {
        renderRows([group(meetingRow({ coverage: coverage(8, 6, 6, 2, 0), unplaced: 2 }))]);
        expect(screen.queryByText(/^\+\d/)).toBeNull();
    });

    test('renders one row per meeting, a fresh one included', () => {
        const { container } = renderRows([
            group(meetingRow({ id: 'a', sessionDate: '2026-08-24', name: 'Δημοτικό Συμβούλιο 24/08/26', unplaced: 7 })),
            group(meetingRow({ id: 'b', sessionDate: '2026-04-06', name: 'Δημοτικό Συμβούλιο 06/04/26', coverage: coverage(19, 0, 0, 19, 0) })),
            group(meetingRow({ id: 'c', sessionDate: '2026-07-21', name: 'Δημοτικό Συμβούλιο 21/07/26', coverage: coverage(16, 9, 8, 7, 0) })),
            group(meetingRow({ id: 'd', sessionDate: '2026-05-06', name: 'Δημοτικό Συμβούλιο 06/05/26', coverage: coverage(18, 5, 5, 13, 0), conflicts: 1 })),
        ]);
        // Four rows: the fresh one on its queue alone, then three mature ones.
        expect(container.querySelectorAll('li')).toHaveLength(4);
        expect(container.innerHTML).toContain('24 Αυγ 2026');
    });
});
