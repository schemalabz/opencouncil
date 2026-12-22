import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { SWRConfig } from 'swr';
import { signedUpKey } from '@/components/notifications/signup/signed-up';
import { NotificationPreferenceProvider } from '@/contexts/NotificationPreferenceContext';
import type { CityNotificationPreference } from '@/lib/db/notifications';
import { HIDDEN_KEY, SubjectSubscribeCard } from '../SubjectSubscribeCard';

const mockMeetingData = jest.fn();
const mockFollow = jest.fn();
const mockChannel = jest.fn();
const mockCapture = jest.fn();

jest.mock('next-intl', () => ({
    useTranslations: () => Object.assign(
        (key: string, values?: { count: number }) => (values ? `${key}:${values.count}` : key),
        { rich: (key: string, values: { followed: string }) => `${key}:${values.followed}` },
    ),
    useLocale: () => 'el',
}));
jest.mock('@/i18n/routing', () => ({
    Link: ({ children, href, rel }: { children: React.ReactNode; href: string; rel?: string }) => <a href={href} rel={rel}>{children}</a>,
}));
jest.mock('@/lib/analytics/capture', () => ({ captureEvent: (...args: unknown[]) => mockCapture(...args) }));
jest.mock('@/components/icon', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/meetings/CouncilMeetingDataContext', () => ({ useCouncilMeetingData: () => mockMeetingData() }));
jest.mock('@/lib/actions/notis', () => ({ getNotisChannelState: () => mockChannel() }));
jest.mock('@/lib/actions/notifications', () => ({ followSubject: (...args: unknown[]) => mockFollow(...args) }));

type CardSubject = ComponentProps<typeof SubjectSubscribeCard>['subject'];

const topic = (id: string, deprecated = false) =>
    ({ id, name: id, name_en: id, colorHex: '#336699', icon: null, deprecated }) as NonNullable<CardSubject['topic']>;
const place = (text: string) => ({ text });
const SUBJECT: CardSubject = { id: 's1', topic: topic('Περιβάλλον'), location: place('Πλατεία Κυψέλης') };

const preference = (topics: string[], places: string[], notifyByEmail = true) =>
    ({ interests: topics.map(id => topic(id)), locations: places.map(place), bodies: [], notifyByEmail }) as unknown as CityNotificationPreference;

function meetingWith({ released = true, tier = 'primary', supportsNotifications = true, notificationsDisabled = false } = {}) {
    mockMeetingData.mockReturnValue({
        meeting: { id: 'm1', cityId: 'athens', released, administrativeBody: { id: 'b1', tier } },
        city: { id: 'athens', supportsNotifications },
        notificationsDisabled,
    });
}

function show({ subject = SUBJECT, saved = null }: { subject?: CardSubject; saved?: CityNotificationPreference | null } = {}) {
    return render(
        // Its own cache, so one test does not answer for Notis in the next.
        <SWRConfig value={{ provider: () => new Map() }}>
            <NotificationPreferenceProvider notificationPreference={saved}>
                <SubjectSubscribeCard subject={subject} />
            </NotificationPreferenceProvider>
        </SWRConfig>,
    );
}

beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    mockCapture.mockReset();
    mockFollow.mockReset();
    mockChannel.mockReset();
    meetingWith();
});

describe('SubjectSubscribeCard, a reader who gets no updates', () => {
    it('names the topic and the place, and opens the signup with the subject', () => {
        show();
        expect(screen.getByRole('heading').textContent).toBe('invite:2');
        expect(screen.getByText('Περιβάλλον · Πλατεία Κυψέλης')).toBeTruthy();
        const link = screen.getByRole('link');
        expect(link.getAttribute('href')).toBe('/athens/notifications?step=2&subject=s1');
        expect(link.getAttribute('rel')).toBe('nofollow');
    });

    describe('with the email off', () => {
        const saved = preference(['Περιβάλλον'], ['Πλατεία Κυψέλης'], false);
        const channel = (subscription: { status: 'active' | 'unsubscribed' } | null, notifyByPhone = true) =>
            ({ configured: true, reachable: true, subscription, notifyByPhone, phone: '+306900000001' });

        it.each([
            ['said ΣΤΟΠ and kept the request on the account', async () => channel({ status: 'unsubscribed' })],
            ['asked for no phone messages', async () => channel(null, false)],
            ['has a Notis that does not answer', async () => ({ ...channel(null), reachable: false })],
            ['has a Notis check that fails', async () => { throw new Error('offline'); }],
        ])('invites a reader who %s', async (_, answer) => {
            mockChannel.mockImplementation(answer);
            show({ saved });
            expect((await screen.findByRole('heading')).textContent).toBe('invite:2');
        });

        it('shows nothing until Notis answers, and then counts an active phone channel', async () => {
            mockChannel.mockImplementation(async () => channel({ status: 'active' }));
            const { container } = show({ saved });
            expect(container.textContent).toBe('');
            expect((await screen.findByRole('status')).textContent).toContain('following');
            expect(screen.queryByRole('heading')).toBeNull();
        });
    });

    it('does not ask Notis about a reader whom an email reaches, or a signed-out one', () => {
        show({ saved: preference([], []) });
        show();
        expect(mockChannel).not.toHaveBeenCalled();
    });

    it('does not ask again in the tab where the reader signed up', () => {
        sessionStorage.setItem(signedUpKey('athens'), 'true');
        expect(show().container.textContent).toBe('');
    });
});

describe('SubjectSubscribeCard, a reader who gets updates', () => {
    it('adds only what is missing, and then says that the subject is followed', async () => {
        mockFollow.mockResolvedValue({ success: true, data: preference(['Περιβάλλον'], ['Κυψέλη', 'Πλατεία Κυψέλης']) });
        show({ saved: preference(['Περιβάλλον'], ['Κυψέλη']) });
        expect(screen.getByRole('heading').textContent).toBe('add:1');
        expect(screen.getByText('Πλατεία Κυψέλης')).toBeTruthy();

        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'addAction' })); });

        expect(mockFollow).toHaveBeenCalledWith('s1');
        expect(screen.queryByRole('button')).toBeNull();
        expect(screen.getByRole('status').textContent).toContain('following:Περιβάλλον · Πλατεία Κυψέλης');
    });

    it('does not offer a topic to a reader who gets every topic', () => {
        show({ saved: preference([], []), subject: { ...SUBJECT, location: null } });
        expect(screen.queryByRole('heading')).toBeNull();
        expect(screen.getByRole('status').textContent).toContain('following');
    });

    it('keeps the offer and says so when the save fails', async () => {
        mockFollow.mockRejectedValue(new Error('offline'));
        show({ saved: preference(['Άλλο'], []) });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'addAction' })); });
        expect(screen.getByRole('alert').textContent).toBe('errors.generic');
        expect(screen.getByRole('button', { name: 'addAction' })).toBeTruthy();
    });

    it('becomes the invitation when the reader is no longer subscribed', async () => {
        mockFollow.mockResolvedValue({ success: false, error: 'not_subscribed' });
        show({ saved: preference(['Άλλο'], []) });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'addAction' })); });
        expect(screen.getByRole('heading').textContent).toBe('invite:2');
    });
});

describe('SubjectSubscribeCard, hidden by the reader', () => {
    it.each([
        ['the invitation', null],
        ['the offer to add', preference(['Άλλο'], [])],
    ])('takes away %s, on this subject and on the next', (_, saved) => {
        const first = show({ saved });
        fireEvent.click(screen.getByRole('button', { name: 'hide' }));
        expect(first.container.textContent).toBe('');
        expect(localStorage.getItem(HIDDEN_KEY)).toBe('true');
        first.unmount();

        expect(show({ saved, subject: { ...SUBJECT, id: 's2' } }).container.textContent).toBe('');
    });

    it('still says that a subject is followed', () => {
        localStorage.setItem(HIDDEN_KEY, 'true');
        show({ saved: preference(['Περιβάλλον'], ['Πλατεία Κυψέλης']) });
        expect(screen.getByRole('status').textContent).toContain('following');
    });
});

describe('SubjectSubscribeCard, what PostHog gets', () => {
    const where = { subject_id: 's1', city_id: 'athens', meeting_id: 'm1' };

    it('counts the invitation once, and the press that hides it', () => {
        show();
        fireEvent.click(screen.getByRole('button', { name: 'hide' }));
        expect(mockCapture.mock.calls).toEqual([
            ['subject_subscribe_shown', { offer: 'invite', ...where }],
            ['subject_action', { action: 'subscribe_hide', ...where }],
        ]);
    });

    it('counts an add when it is saved, apart from the press', async () => {
        mockFollow.mockResolvedValue({ success: true, data: preference(['Άλλο', 'Περιβάλλον'], ['Πλατεία Κυψέλης']) });
        show({ saved: preference(['Άλλο'], ['Πλατεία Κυψέλης']) });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'addAction' })); });
        expect(mockCapture.mock.calls).toEqual([
            ['subject_subscribe_shown', { offer: 'add', ...where }],
            ['subject_action', { action: 'subscribe_add', ...where }],
            ['subject_subscribe_added', { topic: true, place: false, ...where }],
        ]);
    });
});

describe('SubjectSubscribeCard, where no update can come', () => {
    it.each([
        ['a body with its notifications off', { notificationsDisabled: true }],
        ['a municipality without notifications', { supportsNotifications: false }],
        ['a secondary body', { tier: 'secondary' }],
        ['a meeting that is not public', { released: false }],
    ])('shows nothing for %s', (_, meeting) => {
        meetingWith(meeting);
        expect(show().container.textContent).toBe('');
    });

    it('shows nothing for a subject with no place and no topic, or a retired one', () => {
        expect(show({ subject: { id: 's1', topic: null, location: null } }).container.textContent).toBe('');
        expect(show({ subject: { id: 's1', topic: topic('Παλιό', true), location: null } }).container.textContent).toBe('');
    });
});
