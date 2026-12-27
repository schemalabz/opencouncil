import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import ConsultationViewer from './ConsultationViewer';
import type { ConsultationCommentWithUpvotes } from '@/lib/db/consultations';
import type { RegulationData } from './types';

// Next.js keeps useSearchParams in step with the history API, which the viewer uses to move between
// its screens. The same contract here, without the router.
const mockUrlListeners = new Set<() => void>();
jest.mock('next/navigation', () => {
    const { useMemo, useSyncExternalStore } = jest.requireActual<typeof import('react')>('react');
    return {
        useRouter: () => ({ refresh: jest.fn() }),
        useSearchParams: () => {
            const search = useSyncExternalStore(
                listener => {
                    mockUrlListeners.add(listener);
                    return () => mockUrlListeners.delete(listener);
                },
                () => window.location.search,
            );
            return useMemo(() => new URLSearchParams(search), [search]);
        },
    };
});
const mockPush = jest.fn();
jest.mock('next-auth/react', () => ({ useSession: () => ({ data: null, status: 'unauthenticated' }) }));
jest.mock('@/i18n/routing', () => ({
    Link: ({ href, children, ...rest }: ComponentProps<'a'>) => <a href={href} {...rest}>{children}</a>,
    useRouter: () => ({ push: mockPush }),
}));
jest.mock('@/components/RelativeTime', () => ({ RelativeTime: () => null }));
jest.mock('@/lib/analytics/capture', () => ({ captureEvent: jest.fn() }));
// These packages ship ESM that Jest does not transform. The tests read the text only.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => <p>{children}</p> }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/lib/utils/sanitize', () => ({ getSafeCommentHtml: (body: string) => body }));
// Mapbox needs WebGL, and the address search loads the server's environment.
jest.mock('./ConsultationMap', () => ({ __esModule: true, default: () => null }));
jest.mock('./views/MiniMap', () => ({ __esModule: true, default: () => null }));
jest.mock('./views/AddressSearchBar', () => ({ __esModule: true, default: () => null }));

const regulationData: RegulationData = {
    title: 'Σχέδιο',
    contactEmail: 'test@example.com',
    sources: [],
    regulation: [
        { type: 'chapter', id: 'ch1', num: 1, title: 'Σκοπός', articles: [{ num: 1, id: 'art1', title: 'Όροι', body: 'Κείμενο.' }] },
        {
            type: 'geoset', id: 'zone', name: 'Ζώνη', geometries: [
                { type: 'point', id: 'spot', name: 'Σημείο', geojson: { type: 'Point', coordinates: [23.7, 37.9] } },
            ],
        },
    ],
};

const comment = (id: string, entityId: string): ConsultationCommentWithUpvotes => ({
    id, entityId, entityType: 'ARTICLE', body: `<p>${id}</p>`,
    createdAt: new Date('2026-10-01T10:00:00Z'), updatedAt: new Date('2026-10-01T10:00:00Z'),
    userId: 'u2', consultationId: 'k1', cityId: 'athens', user: { id: 'u2', name: 'Μαρία' },
    upvoteCount: 0, hasUserUpvoted: false, response: null,
});

const consultation: ComponentProps<typeof ConsultationViewer>['consultation'] = {
    id: 'k1', name: 'Σχέδιο', jsonUrl: '/k1.json', cityId: 'athens',
    endDate: new Date('2027-01-15T23:59:00Z'), isActive: true, isActiveComputed: true, city: { timezone: 'Europe/Athens', realm: 'greece' },
    createdAt: new Date('2026-10-01T10:00:00Z'), updatedAt: new Date('2026-10-01T10:00:00Z'),
};

/** Opens the page at a screen; `goTo` then moves to another one without a new page load. */
async function open(search: string) {
    window.history.replaceState(null, '', `/athens/consultation/k1${search}`);
    render(
        <ConsultationViewer
            consultation={consultation} regulationData={regulationData} comments={[comment('c1', 'art1'), comment('c2', 'spot')]}
            consultationId="k1" cityId="athens" realm="greece" notificationsHref="/athens/notifications"
        />
    );
    await act(async () => { }); // the city's request
}
const goTo = (search: string) => act(() => window.history.pushState(null, '', search));

const textField = () => screen.getByRole('textbox', { name: /Τι θα θέλατε να αλλάξει/ });
const nameField = () => screen.getByRole('textbox', { name: 'Το όνομά σας' });
const emailField = () => screen.getByRole('textbox', { name: 'Το email σας' });
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

describe('ConsultationViewer: what the reader typed and did not send', () => {
    const { pushState, replaceState } = window.history;
    let confirmSpy: jest.SpyInstance;

    beforeEach(() => {
        for (const [name, original] of [['pushState', pushState], ['replaceState', replaceState]] as const) {
            window.history[name] = (...args) => {
                original.apply(window.history, args);
                mockUrlListeners.forEach(listener => listener());
            };
        }
        mockPush.mockReset();
        confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(false);
        global.fetch = jest.fn().mockResolvedValue({ ok: false });
        window.scrollTo = jest.fn();
        Element.prototype.scrollTo = jest.fn();
        window.matchMedia = ((media: string) => ({
            matches: true, media, addEventListener: () => { }, removeEventListener: () => { },
        })) as unknown as typeof window.matchMedia;
    });
    afterEach(() => {
        confirmSpy.mockRestore();
        Object.assign(window.history, { pushState, replaceState });
    });

    it('keeps a text for each item, and the name and the email for all of them', async () => {
        await open('?view=comment&entity=art1');
        type(textField(), 'Για το άρθρο');
        type(nameField(), 'Ελένη');
        type(emailField(), 'eleni@example.com');

        goTo('?view=comment&entity=spot');
        expect(textField()).toHaveValue('');
        expect(nameField()).toHaveValue('Ελένη');
        expect(emailField()).toHaveValue('eleni@example.com');
        type(textField(), 'Για το σημείο');

        goTo('?view=comments');
        goTo('?view=comment&entity=art1');
        expect(textField()).toHaveValue('Για το άρθρο');
        goTo('?view=comment&entity=spot');
        expect(textField()).toHaveValue('Για το σημείο');
    });

    it.each([
        { result: 'sent', response: { ok: true, status: 202, json: async () => ({ emailSent: true }) }, message: /Σχεδόν έτοιμο/, text: '' },
        { result: 'refused', response: { ok: false, status: 500, json: async () => ({}) }, message: /Κάτι πήγε στραβά/, text: 'Για το άρθρο' },
    ])('has "$text" in the form again after the comment was $result', async ({ response, message, text }) => {
        await open('?view=comment&entity=art1');
        type(textField(), 'Για το άρθρο');
        type(nameField(), 'Ελένη');
        jest.mocked(global.fetch).mockResolvedValue(response as Response);
        fireEvent.submit(textField().closest('form')!);
        await screen.findByText(message);

        goTo('?view=comments');
        goTo('?view=comment&entity=art1');
        expect(textField()).toHaveValue(text);
        expect(nameField()).toHaveValue('Ελένη');
    });

    describe('when the reader leaves the form while the comment is on its way', () => {
        const accepted = { ok: true, status: 202, json: async () => ({ emailSent: true }) } as Response;
        const refused = { ok: false, status: 500, json: async () => ({}) } as Response;
        let answer: (response: Response) => void;
        let lose: (error: Error) => void;

        beforeEach(async () => {
            await open('?view=comment&entity=art1');
            type(textField(), 'Για το άρθρο');
            jest.mocked(global.fetch).mockClear().mockReturnValue(new Promise((resolve, reject) => {
                answer = resolve;
                lose = reject;
            }));
            fireEvent.submit(textField().closest('form')!);
            goTo('?view=comments');
        });

        it('shows the text on its way, and sends it only once', async () => {
            goTo('?view=comment&entity=art1');
            expect(textField()).toHaveValue('Για το άρθρο');
            expect(textField()).toHaveAttribute('readonly');
            expect(screen.getByRole('button', { name: 'Αποστολή…' })).toBeDisabled();
            fireEvent.submit(textField().closest('form')!);
            expect(global.fetch).toHaveBeenCalledTimes(1);

            goTo('?view=comment&entity=spot');
            expect(textField()).toHaveValue('');
            expect(textField()).not.toHaveAttribute('readonly');
        });

        it.each(['before', 'after'])('shows the error and the text when the send fails %s the reader comes back', async when => {
            if (when === 'after') goTo('?view=comment&entity=art1');
            await act(async () => answer(refused));
            if (when === 'before') goTo('?view=comment&entity=art1');
            expect(screen.getByRole('alert')).toHaveTextContent(/Κάτι πήγε στραβά/);
            expect(textField()).toHaveValue('Για το άρθρο');
            expect(textField()).not.toHaveAttribute('readonly');
        });

        it.each(['before', 'after'])('shows that the comment is in when the answer comes %s the reader comes back, then an empty form', async when => {
            if (when === 'after') goTo('?view=comment&entity=art1');
            await act(async () => answer(accepted));
            if (when === 'before') goTo('?view=comment&entity=art1');
            expect(screen.getByText(/Σχεδόν έτοιμο/)).toBeInTheDocument();

            goTo('?view=comments');
            goTo('?view=comment&entity=art1');
            expect(textField()).toHaveValue('');
        });

        it('shows the error when no answer comes', async () => {
            goTo('?view=comment&entity=art1');
            await act(async () => lose(new TypeError('Failed to fetch')));
            expect(screen.getByRole('alert')).toHaveTextContent(/Κάτι πήγε στραβά/);
            expect(textField()).toHaveValue('Για το άρθρο');
        });

        it('asks before the sign-in until the server has the comment', async () => {
            const agree = () => fireEvent.click(screen.getAllByRole('button', { name: /Συμφωνώ/ })[0]);
            agree();
            expect(confirmSpy).toHaveBeenCalledTimes(1);
            await act(async () => answer(accepted));
            agree();
            expect(confirmSpy).toHaveBeenCalledTimes(1);
            expect(mockPush).toHaveBeenCalledTimes(1);
        });
    });

    it.each(['?view=comments', '?view=comment&entity=spot', '?view=comment&entity=art1'])(
        'asks before the sign-in from %s throws the text away', async search => {
            await open('?view=comment&entity=art1');
            type(textField(), 'Για το άρθρο');
            goTo(search);
            fireEvent.click(screen.getAllByRole('button', { name: /Συμφωνώ/ })[0]);
            expect(confirmSpy).toHaveBeenCalledTimes(1);
            expect(mockPush).not.toHaveBeenCalled();
        });

    it('does not ask when the text is only spaces', async () => {
        await open('?view=comment&entity=art1');
        type(textField(), '  ');
        type(nameField(), 'Ελένη');
        goTo('?view=comments');
        fireEvent.click(screen.getAllByRole('button', { name: /Συμφωνώ/ })[0]);
        expect(confirmSpy).not.toHaveBeenCalled();
        expect(mockPush).toHaveBeenCalledTimes(1);
    });
});
