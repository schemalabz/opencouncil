import { act, render } from '@testing-library/react';
import { EMPTY_FILTERS, type LayoutProps } from '@/lib/landing/landingCore';
import type { LandingInitialData } from '../hooks/useLandingData';
import { LandingV2 } from '../LandingV2';

jest.mock('mapbox-gl', () => ({ LngLatBounds: class { } }));
jest.mock('next-auth/react', () => ({ useSession: () => ({ data: null, status: 'unauthenticated' }) }));
jest.mock('next-intl', () => {
    const t = (key: string) => key;
    return { useTranslations: () => t };
});
jest.mock('@/i18n/routing', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/hooks/useTopics', () => ({ useTopics: () => [] }));
jest.mock('@/components/map/map', () => ({ __esModule: true, default: () => null }));
jest.mock('@/lib/landing/analytics', () => ({
    captureLanding: jest.fn(),
    captureLandingAction: jest.fn(),
    setLandingContext: jest.fn(),
}));
jest.mock('../hooks/useMapMarkers', () => ({
    useGeneralCityMarkers: jest.fn(),
    useMunicipalitiesViewMarkers: jest.fn(),
    useMunicipalityCountMarkers: jest.fn(),
    useMapViewCapture: jest.fn(),
    useSubjectMarkers: jest.fn(),
}));
jest.mock('../hooks/useMapPopups', () => ({ useMapPopups: jest.fn() }));
jest.mock('../NotifyPrompt', () => ({ NotifyPrompt: () => null }));

let layout: LayoutProps;
const captureLayout = (props: LayoutProps) => {
    layout = props;
    return null;
};
jest.mock('../DesktopLayout', () => ({ DesktopLayout: (props: LayoutProps) => captureLayout(props) }));
jest.mock('../MobileLayout', () => ({ MobileLayout: (props: LayoutProps) => captureLayout(props) }));

const initial: LandingInitialData = {
    cities: [],
    upcoming: [],
    subjectCountByCity: {},
    mapCities: [],
    petitionedCities: [],
    petitionedBelowThreshold: 0,
    subjects: [],
    generalRows: [],
    hotSubjects: [],
};

const TAGS = 'utm_source=widget&utm_medium=embed&utm_campaign=subject';
const address = () => window.location.pathname + window.location.search;

async function arriveAt(url: string) {
    window.history.replaceState(null, '', url);
    await act(async () => {
        render(<LandingV2 realm="greece" defaultView={{ center: [23.7, 38], zoom: 6 }} initial={initial} />);
    });
}

describe('LandingV2 address', () => {
    beforeEach(() => {
        localStorage.clear();
        global.fetch = jest.fn(async () => ({ ok: true, json: async () => [] })) as unknown as typeof fetch;
    });

    it('keeps the utm params that the reader arrived with', async () => {
        await arriveAt(`/?${TAGS}`);
        expect(address()).toBe(`/?${TAGS}`);
    });

    it('keeps the utm params next to a filter, a view and a subject', async () => {
        await arriveAt(`/?${TAGS}`);
        await act(async () => layout.setFilters({ ...EMPTY_FILTERS, bodyTypes: ['council'] }));
        expect(address()).toBe(`/?body=council&${TAGS}`);
        await act(async () => layout.setView('municipalities'));
        expect(address()).toBe(`/?view=municipalities&body=council&${TAGS}`);
        await act(async () => layout.selectSubject('s1'));
        expect(address()).toBe(`/?view=municipalities&subject=s1&body=council&${TAGS}`);
    });

    it('removes a cleared filter and keeps the utm params', async () => {
        await arriveAt(`/?body=council&${TAGS}`);
        await act(async () => layout.setFilters(EMPTY_FILTERS));
        expect(address()).toBe(`/?${TAGS}`);
    });

    it('removes a param that the page does not know', async () => {
        await arriveAt(`/?dur=5&utm_source=pwa&range=14d`);
        await act(async () => layout.setRange('3m'));
        expect(address()).toBe('/?utm_source=pwa');
    });

    it('writes only its own params to an address without tags', async () => {
        await arriveAt('/?dur=5');
        await act(async () => layout.setFilters({ ...EMPTY_FILTERS, bodyTypes: ['council'] }));
        expect(address()).toBe('/?body=council');
        await act(async () => layout.setFilters(EMPTY_FILTERS));
        expect(address()).toBe('/');
    });
});
