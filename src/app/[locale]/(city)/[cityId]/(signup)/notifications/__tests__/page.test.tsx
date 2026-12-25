/** @jest-environment node */
const mockRedirect = jest.fn((path: string) => { throw new Error(`redirect:${path}`); });
const mockNotFound = jest.fn(() => { throw new Error('notFound'); });
const mockGetCity = jest.fn();
const mockGetBodies = jest.fn();
const mockGetSignupPreference = jest.fn();
const mockGetRequestedSubject = jest.fn();
const mockGetNotificationRegionOf = jest.fn();

jest.mock('next/navigation', () => ({ redirect: (path: string) => mockRedirect(path), notFound: () => mockNotFound() }));
jest.mock('next/headers', () => ({ headers: jest.fn().mockResolvedValue(new Headers()) }));
jest.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));
jest.mock('@/components/notifications/signup/NotificationSignup', () => ({ NotificationSignup: () => null }));
jest.mock('@/lib/auth', () => ({ getCurrentUser: jest.fn().mockResolvedValue({ id: 'u1' }) }));
jest.mock('@/lib/auth/googleSignIn', () => ({ googleSignInAvailable: () => false }));
jest.mock('@/lib/cache', () => ({ getCityCached: (...a: unknown[]) => mockGetCity(...a), getAdministrativeBodiesWithPublicMeetingsCached: (...a: unknown[]) => mockGetBodies(...a) }));
jest.mock('@/lib/db/cities', () => ({ getCity: (...a: unknown[]) => mockGetCity(...a) }));
jest.mock('@/lib/db/signup', () => ({ getSignupPreference: (...a: unknown[]) => mockGetSignupPreference(...a) }));
jest.mock('@/lib/db/cityRegion', () => ({ getNotificationRegionOf: (...a: unknown[]) => mockGetNotificationRegionOf(...a) }));
jest.mock('@/lib/db/subjectInterest', () => ({ getRequestedSubject: (...a: unknown[]) => mockGetRequestedSubject(...a) }));
jest.mock('@/lib/db/topics', () => ({ getTopics: jest.fn().mockResolvedValue([]) }));
jest.mock('@/lib/realm.server', () => ({ getRealm: jest.fn().mockResolvedValue('greece') }));
jest.mock('@/lib/utils/hreflang', () => ({ buildCanonicalAlternates: async () => ({}) }));
jest.mock('@/lib/og/locale', () => ({ buildOgImageUrl: () => '' }));
jest.mock('@/lib/og/signupMetadata', () => ({ signupOpenGraph: () => ({}) }));

import NotificationSignupPage from '../page';

const body = (id: string, type: 'youthCouncil' | 'council', notificationBehavior: 'NOTIFICATIONS_AUTO' | 'NOTIFICATIONS_DISABLED') =>
    ({ id, name: id, name_en: id, type, tier: type === 'youthCouncil' ? 'secondary' as const : 'primary' as const, cityId: 'chania', sendsUpdates: notificationBehavior !== 'NOTIFICATIONS_DISABLED' });
type SignupProps = { scope: string; secondaryBodies: { id: string }[]; requestedSubject: { id: string } | null; region: { id: string } | null };
/** The page returns the signup element; its props are what the page decided. */
const render = async (searchParams: { subject?: string } = {}) =>
    (await NotificationSignupPage({ params: Promise.resolve({ cityId: 'chania' }), searchParams: Promise.resolve(searchParams) })).props as SignupProps;

beforeEach(() => {
    jest.clearAllMocks();
    mockGetSignupPreference.mockResolvedValue(null);
    mockGetNotificationRegionOf.mockResolvedValue(null);
});

/**
 * The signup of a municipality (#829). It offers the public secondary bodies
 * whose updates are on behind a tick, as the page of the body and the meeting
 * strip do (bodyOffersUpdates). A municipality that does not support
 * notifications offers them alone; with none, the reader is sent to the
 * petition, as before.
 */
describe('the signup page and the bodies it offers', () => {
    it('offers the public secondary bodies whose updates are on, in a municipality that supports notifications', async () => {
        mockGetCity.mockResolvedValue({ id: 'chania', supportsNotifications: true });
        mockGetBodies.mockResolvedValue([body('council', 'council', 'NOTIFICATIONS_AUTO'), body('youth', 'youthCouncil', 'NOTIFICATIONS_DISABLED'), body('youth2', 'youthCouncil', 'NOTIFICATIONS_AUTO')]);

        const props = await render();

        expect(props.scope).toBe('city');
        expect(props.secondaryBodies.map(b => b.id)).toEqual(['youth2']);
    });

    it('keeps a followed body whose updates went off on offer in a municipality that supports notifications', async () => {
        mockGetCity.mockResolvedValue({ id: 'chania', supportsNotifications: true });
        mockGetBodies.mockResolvedValue([body('youth', 'youthCouncil', 'NOTIFICATIONS_DISABLED'), body('youth2', 'youthCouncil', 'NOTIFICATIONS_AUTO')]);
        mockGetSignupPreference.mockResolvedValue({ locations: [], topics: [], bodies: [body('youth', 'youthCouncil', 'NOTIFICATIONS_DISABLED')], notifyByEmail: false });

        const props = await render();

        expect(props.secondaryBodies.map(b => b.id)).toEqual(['youth2', 'youth']);
    });

    it('offers the secondary bodies whose updates are on, alone, in a municipality with no notifications', async () => {
        mockGetCity.mockResolvedValue({ id: 'chania', supportsNotifications: false });
        mockGetBodies.mockResolvedValue([body('council', 'council', 'NOTIFICATIONS_AUTO'), body('youth', 'youthCouncil', 'NOTIFICATIONS_DISABLED'), body('youth2', 'youthCouncil', 'NOTIFICATIONS_AUTO')]);

        const props = await render();

        expect(mockRedirect).not.toHaveBeenCalled();
        expect(props.scope).toBe('bodies');
        expect(props.secondaryBodies.map(b => b.id)).toEqual(['youth2']);
    });

    it('keeps a followed body on offer, so the reader can untick it', async () => {
        mockGetCity.mockResolvedValue({ id: 'chania', supportsNotifications: false });
        mockGetBodies.mockResolvedValue([body('youth2', 'youthCouncil', 'NOTIFICATIONS_AUTO')]);
        mockGetSignupPreference.mockResolvedValue({ locations: [], topics: [], bodies: [body('youth', 'youthCouncil', 'NOTIFICATIONS_DISABLED')], notifyByEmail: false });

        const props = await render();

        expect(props.secondaryBodies.map(b => b.id)).toEqual(['youth2', 'youth']);
    });

    it('keeps the page open for a reader who follows a body whose updates went off, so they can untick it', async () => {
        mockGetCity.mockResolvedValue({ id: 'chania', supportsNotifications: false });
        mockGetBodies.mockResolvedValue([body('youth', 'youthCouncil', 'NOTIFICATIONS_DISABLED')]);
        mockGetSignupPreference.mockResolvedValue({ locations: [], topics: [], bodies: [body('youth', 'youthCouncil', 'NOTIFICATIONS_DISABLED')], notifyByEmail: false });

        const props = await render();

        expect(props.scope).toBe('bodies');
        expect(props.secondaryBodies.map(b => b.id)).toEqual(['youth']);
    });

    it('sends the reader to the petition when the municipality sends nothing a reader can follow', async () => {
        mockGetCity.mockResolvedValue({ id: 'chania', supportsNotifications: false });
        mockGetBodies.mockResolvedValue([body('council', 'council', 'NOTIFICATIONS_AUTO'), body('youth', 'youthCouncil', 'NOTIFICATIONS_DISABLED')]);

        await expect(render()).rejects.toThrow('redirect:/chania/petition');
    });
});

describe('the signup page and the subject that linked to it (#280)', () => {
    it('looks the subject up in this municipality, and only when the address names one', async () => {
        mockGetCity.mockResolvedValue({ id: 'chania', supportsNotifications: true });
        mockGetBodies.mockResolvedValue([]);
        mockGetRequestedSubject.mockResolvedValue({ id: 's1' });

        expect((await render()).requestedSubject).toBeNull();
        expect(mockGetRequestedSubject).not.toHaveBeenCalled();
        expect((await render({ subject: 's1' })).requestedSubject).toEqual({ id: 's1' });
        expect(mockGetRequestedSubject).toHaveBeenCalledWith('chania', 's1');
    });

    it('takes no subject into a signup for bodies alone, which picks no topics and no places', async () => {
        mockGetCity.mockResolvedValue({ id: 'chania', supportsNotifications: false });
        mockGetBodies.mockResolvedValue([body('youth', 'youthCouncil', 'NOTIFICATIONS_AUTO')]);

        expect((await render({ subject: 's1' })).requestedSubject).toBeNull();
        expect(mockGetRequestedSubject).not.toHaveBeenCalled();
    });
});

/**
 * The offer of the region (#994). The page gives the region to the signup
 * only when a reader can add it: the municipality supports notifications, it
 * has a region that readers can follow, and this reader does not follow it yet.
 */
describe('the signup page and the region it offers', () => {
    const region = { id: 'crete', name: 'Κρήτη', name_en: 'Crete', name_municipality: 'Περιφέρεια Κρήτης', name_municipality_en: 'Region of Crete' };

    it('offers the region of a municipality that supports notifications', async () => {
        mockGetCity.mockResolvedValue({ id: 'chania', supportsNotifications: true });
        mockGetBodies.mockResolvedValue([]);
        mockGetNotificationRegionOf.mockResolvedValue(region);

        expect((await render()).region).toEqual(region);
        expect(mockGetNotificationRegionOf).toHaveBeenCalledWith('chania');
    });

    it('offers no region when the municipality has none that readers can follow', async () => {
        mockGetCity.mockResolvedValue({ id: 'chania', supportsNotifications: true });
        mockGetBodies.mockResolvedValue([]);

        expect((await render()).region).toBeNull();
    });

    it('offers no region to a reader who follows it already', async () => {
        mockGetCity.mockResolvedValue({ id: 'chania', supportsNotifications: true });
        mockGetBodies.mockResolvedValue([]);
        mockGetNotificationRegionOf.mockResolvedValue(region);
        mockGetSignupPreference.mockImplementation(async (_userId: string, cityId: string) =>
            cityId === 'crete' ? { locations: [], topics: [], bodies: [], notifyByEmail: false } : null);

        expect((await render()).region).toBeNull();
    });

    it('offers no region in a signup for bodies alone, which has no places and no topics to copy', async () => {
        mockGetCity.mockResolvedValue({ id: 'chania', supportsNotifications: false });
        mockGetBodies.mockResolvedValue([body('youth2', 'youthCouncil', 'NOTIFICATIONS_AUTO')]);
        mockGetNotificationRegionOf.mockResolvedValue(region);

        expect((await render()).region).toBeNull();
        expect(mockGetNotificationRegionOf).not.toHaveBeenCalled();
    });
});
