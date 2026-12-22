import { act, render, screen } from '@testing-library/react';
import type { Topic } from '@prisma/client';
import type { CityWithGeometry } from '@/lib/db/cities';
import type { RequestedSubject } from '@/lib/db/subjectInterest';
import type { Location } from '@/lib/types/onboarding';
import { captureEvent } from '@/lib/analytics/capture';
import { draftKey, writeDraft } from '@/components/signup/signup-draft';
import { NotificationSignup } from '../NotificationSignup';

jest.mock('next-intl', () => ({ useTranslations: () => (key: string) => key, useLocale: () => 'el' }));
jest.mock('@/lib/actions/notifications', () => ({ saveNotificationPreferences: jest.fn() }));
jest.mock('@/lib/actions/notis', () => ({ getNotisChannelState: jest.fn().mockResolvedValue(null), setNotisEnabled: jest.fn() }));
jest.mock('@/lib/analytics/capture', () => ({ captureEvent: jest.fn() }));
jest.mock('../useNearbySubjects', () => ({ useNearbySubjects: () => null }));
jest.mock('../IntroStep', () => ({ IntroStep: () => null, IntroAside: () => null }));
jest.mock('../ChannelsStep', () => ({ ChannelsStep: () => null }));
jest.mock('../SignupSummary', () => ({ SignupSummary: () => null }));
jest.mock('../CompleteScreen', () => ({ CompleteScreen: () => null, CompleteAside: () => null, UnfollowedScreen: () => null }));
// This test is about which topics and places start picked, not about the step.
jest.mock('../PreferencesStep', () => ({
    PreferencesAside: () => null,
    PreferencesStep: ({ locations, selectedTopics }: { locations: Location[]; selectedTopics: Topic[] }) => (
        <p>picked: {[...selectedTopics.map(({ id }) => id), ...locations.map(({ text }) => text)].join(', ')}</p>
    ),
}));

const city = { id: 'athens', name: 'Αθήνα', supportsNotifications: true } as CityWithGeometry;
const topic = (id: string) => ({ id, name: id }) as Topic;
const square: Location = { text: 'Πλατεία Κυψέλης', coordinates: [23.74, 38] };
const subject: RequestedSubject = { id: 's1', name: 'Ανάπλαση', meetingId: 'm1', topicId: 't2', location: square };

/** A reader who signed in through the link in their inbox, and has a saved preference. */
async function returnWithSavedPreference() {
    await act(async () => {
        render(
            <NotificationSignup
                city={city}
                scope="city"
                topics={[topic('t1'), topic('t2')]}
                secondaryBodies={[]}
                requestedSubject={subject}
                initialStep={2}
                pickerQuery=""
                existing={{ id: 'np1', topics: [topic('t1')], locations: [], bodies: [], notifyByEmail: true }}
                account={{ name: 'Reader', email: 'reader@example.com', phone: null, notifyByPhone: false }}
                googleAvailable={false}
            />,
        );
    });
}

describe('NotificationSignup, from a subject page, with a saved preference (#280)', () => {
    beforeEach(() => localStorage.clear());

    it('adds the topic and the place of the subject', async () => {
        await returnWithSavedPreference();
        expect(screen.getByText('picked: t1, t2, Πλατεία Κυψέλης')).toBeTruthy();
    });

    it('names the subject on the step event', async () => {
        await returnWithSavedPreference();
        expect(captureEvent).toHaveBeenCalledWith('notification_signup_step_viewed', { city_id: 'athens', step: 2, signed_in: true, subject_id: 's1' });
    });

    it('leaves out the place that the reader took out before the sign-in link', async () => {
        writeDraft(draftKey('notifications', city.id), { topics: [topic('t2')], locations: [], subjectId: 's1' });
        await returnWithSavedPreference();
        expect(screen.getByText('picked: t1, t2')).toBeTruthy();
    });

    it('takes nothing else from the draft', async () => {
        writeDraft(draftKey('notifications', city.id), {
            topics: [topic('t2'), topic('t9')],
            locations: [square, { text: 'Αλλού', coordinates: [23.7, 38] }],
            subjectId: 's1',
        });
        await returnWithSavedPreference();
        expect(screen.getByText('picked: t1, t2, Πλατεία Κυψέλης')).toBeTruthy();
    });
});
