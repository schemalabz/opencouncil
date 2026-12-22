import { render, screen } from '@testing-library/react';
import type { Statistics } from '@/lib/statistics';
import { DiscussionBand, DiscussionStats } from '../DiscussionStats';

jest.mock('next-intl', () => ({
    useLocale: () => 'el',
    useTranslations: () => (key: string, values?: { count?: number }) => values?.count === undefined ? key : `${key}:${values.count}`,
}));

const party = (id: string, speakingSeconds: number) => ({
    item: { id, name: `Party ${id}`, name_en: `Party ${id}`, colorHex: '#123456' },
    speakingSeconds,
    count: 1,
});

const statistics = (speakingSeconds: number, parties: ReturnType<typeof party>[]) =>
    ({ speakingSeconds, parties, people: [] }) as unknown as Statistics;

const rows = () => screen.getAllByRole('listitem').map(item => item.textContent);

describe('DiscussionStats', () => {
    it('lists the parties by time, the longest first', () => {
        render(<DiscussionStats statistics={statistics(900, [party('a', 300), party('b', 600)])} />);
        expect(rows()).toEqual(['Party b10′', 'Party a5′']);
    });

    it('gives the time of no party its own row, so the rows add up to the total', () => {
        render(<DiscussionStats statistics={statistics(1200, [party('a', 600)])} />);
        expect(screen.getByText('minutesCount:20')).toBeInTheDocument();
        expect(rows()).toEqual(['Party a10′', 'otherSpeakers10′']);
    });

    it('names the speakers of a short discussion that no party took part in', () => {
        render(<DiscussionStats statistics={statistics(45, [])} />);
        expect(rows()).toEqual(['otherSpeakers<1′']);
    });

    it('leaves out less than a minute of no party beside a party', () => {
        render(<DiscussionStats statistics={statistics(620, [party('a', 600)])} />);
        expect(rows()).toEqual(['Party a10′']);
    });

    it('does not say that a party spoke for zero minutes', () => {
        render(<DiscussionStats statistics={statistics(620, [party('a', 600), party('b', 20)])} />);
        expect(rows()).toEqual(['Party a10′', 'Party b<1′']);
    });
});

describe('DiscussionBand', () => {
    it('draws each share of the whole discussion, not of the parties alone', () => {
        const { container } = render(<DiscussionBand statistics={statistics(1000, [party('a', 250), party('b', 500)])} />);
        const widths = [...container.querySelectorAll('span')].map(span => span.style.width);
        expect(widths).toEqual(['50%', '25%']);
    });
});
