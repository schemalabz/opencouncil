import { fireEvent, render, screen } from '@testing-library/react';
import { DecisionsOverview } from '../DecisionsOverview';
import { CoverageStrip } from '../CoverageStrip';
import { emptyCoverage, type CoverageMeasures } from '@/lib/db/decisionHealthDerive';
import type { CityDecisionHealth } from '@/lib/db/decisionHealth';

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
    cityId, cityName, cityNameEn: cityId, inScope: true, diavgeiaUid: 'UID',
    ...all,
    recent,
    unplacedCandidates: 0, unplacedUnread: 0, conflicts: 0, failedMeetings: 0, ...queues,
    bodies: [],
    unplaceable: { sameDayOtherBody: 0, nearbySessionMissing: 0, sessionUnknown: 0, total: 0 },
    lastPollAt: new Date('2026-09-11T06:00:00Z'),
});

const CITIES: CityDecisionHealth[] = [
    city('chania', 'Χανιά', coverage(2614, 2365, 2100, 17, 232), coverage(131, 125, 120, 1, 5), { unplacedCandidates: 23 }),
    city('samothraki', 'Σαμοθράκη', coverage(182, 34, 30, 148, 0), coverage(31, 13, 12, 18, 0), { unplacedCandidates: 11 }),
    city('argos', 'Άργος - Μυκήνες', coverage(365, 331, 300, 19, 15), coverage(103, 77, 70, 12, 14), { unplacedCandidates: 52 }),
];

describe('DecisionsOverview', () => {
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

    test('an empty scope draws no band rather than dividing by zero', () => {
        const { container } = render(<CoverageStrip coverage={emptyCoverage()} />);
        for (const i of container.querySelectorAll('i')) expect(i.getAttribute('style')).toContain('0%');
    });
});
