import { fireEvent, render, screen } from '@testing-library/react';
import { captureEvent } from '@/lib/analytics/capture';
import { StatementSpeakers } from '../StatementSpeakers';

let mockLocale = 'el';
jest.mock('next-intl', () => ({
    useLocale: () => mockLocale,
    useTranslations: () => (key: string, values?: { name?: string }) => values?.name ? `${key}:${values.name}` : key,
}));
jest.mock('@/lib/analytics/capture', () => ({ captureEvent: jest.fn() }));
jest.mock('@/components/ImageOrInitials', () => ({ ImageOrInitials: () => null }));

const contribution = (n: number, speakerId: string | null = `p${n}`) => ({ id: `c${n}`, speakerId, speakerName: null, text: '' });
const getPerson = (id: string) => ({ id, name: `Όνομα Επώνυμο${id}`, name_en: `Name Surname${id}`, image: null, roles: [] }) as never;

function renderSpeakers(contributions: ReturnType<typeof contribution>[], speakerUnverified = false) {
    return render(
        <>
            <StatementSpeakers contributions={contributions as never} getPerson={getPerson} subjectId="s1" cityId="city" meetingId="m1" speakerUnverified={speakerUnverified} />
            {contributions.map(c => <article key={c.id} id={`contribution-${c.id}`} />)}
        </>
    );
}

describe('StatementSpeakers', () => {
    beforeEach(() => {
        mockLocale = 'el';
        window.matchMedia = jest.fn().mockReturnValue({ matches: false }) as never;
    });

    it('scrolls to the statement of the person', () => {
        const { container } = renderSpeakers([1, 2, 3, 4].map(n => contribution(n)));
        const scrollIntoView = jest.fn();
        (container.querySelector('#contribution-c3') as HTMLElement).scrollIntoView = scrollIntoView;

        fireEvent.click(screen.getByRole('button', { name: 'goToStatement:Όνομα Επώνυμοp3' }));

        expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' });
        expect(captureEvent).toHaveBeenCalledWith('subject_action', expect.objectContaining({ action: 'jump_to_statement', subject_id: 's1' }));
    });

    it('leaves out a statement with no known person', () => {
        renderSpeakers([contribution(1), contribution(2), contribution(3), contribution(4), contribution(5, null)]);
        expect(screen.getAllByRole('button')).toHaveLength(4);
    });

    it('names a speaker in the language of the page', () => {
        mockLocale = 'en';
        renderSpeakers([1, 2, 3, 4].map(n => contribution(n)));
        expect(screen.getByRole('button', { name: 'goToStatement:Name Surnamep1' })).toHaveTextContent('Surnamep1');
    });

    it('marks the names that no person has checked yet', () => {
        renderSpeakers([1, 2, 3, 4].map(n => contribution(n)), true);
        expect(screen.getByText('label')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'goToStatement:Όνομα Επώνυμοp1 (unverifiedSpeaker.label)' })).toBeInTheDocument();
    });

    it('does not mark the names of a reviewed meeting', () => {
        renderSpeakers([1, 2, 3, 4].map(n => contribution(n)));
        expect(screen.queryByText('label')).toBeNull();
    });

    it('draws nothing for a short debate', () => {
        renderSpeakers([1, 2, 3].map(n => contribution(n)));
        expect(screen.queryByRole('button')).toBeNull();
    });
});
