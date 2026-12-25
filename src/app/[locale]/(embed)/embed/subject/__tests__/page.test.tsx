import { render, screen } from '@testing-library/react';
import EmbedSubjectPage from '../page';

jest.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));
jest.mock('@/lib/db/cityRealm', () => ({ getCityRealm: async () => 'greece' }));
jest.mock('@/lib/sharing/publicContent', () => ({ getPublicSubject: async () => null }));
jest.mock('@/lib/utils/realmBaseUrl', () => ({ realmBaseUrl: () => 'https://opencouncil.gr' }));
jest.mock('@/components/embed/EmbedSingleSubject', () => ({ EmbedSingleSubject: () => null }));

describe('/embed/subject', () => {
    it('names the city of the widget on the footer link to the home page', async () => {
        render(await EmbedSubjectPage({
            params: Promise.resolve({ locale: 'el' }),
            searchParams: Promise.resolve({ cityId: 'zografou', meetingId: 'm1', subjectId: 's1' }),
        }));
        expect(screen.getByRole('link', { name: /OpenCouncil/ }))
            .toHaveAttribute('href', 'https://opencouncil.gr/?utm_source=widget&utm_medium=embed&utm_campaign=subject&utm_content=zografou');
    });
});
