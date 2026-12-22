'use client';

import { useId, useState, type ReactNode } from 'react';
import type { Location, Topic } from '@prisma/client';
import { Check, MapPin, X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import useSWR from 'swr';
import { useCouncilMeetingData } from '@/components/meetings/CouncilMeetingDataContext';
import { signedUpKey } from '@/components/notifications/signup/signed-up';
import { TopicIcon } from '@/components/TopicIcon';
import { CtaButton } from '@/components/ui/cta-button';
import { surfaceCardClass } from '@/components/ui/surface-card';
import { useNotificationPreferenceState } from '@/contexts/NotificationPreferenceContext';
import { useLocalizeText } from '@/hooks/useLocalizeText';
import { useOnSeen } from '@/hooks/useOnSeen';
import { useStoredState } from '@/hooks/useStoredState';
import { Link } from '@/i18n/routing';
import { followSubject } from '@/lib/actions/notifications';
import { getNotisChannelState } from '@/lib/actions/notis';
import { captureEvent } from '@/lib/analytics/capture';
import { getLocalizedName } from '@/lib/formatters/name';
import { missingInterest, subjectInterest, type SubjectInterest } from '@/lib/notifications/subjectInterest';
import { notisStatusFromChannelState, phoneChannelFor } from '@/lib/notis/phone-channel';
import { bodyOffersUpdates, isSecondaryBody } from '@/lib/utils/bodyTier';
import { cn } from '@/lib/utils';

const isTrue = (raw: string) => raw === 'true';

/** One answer for every subject: a reader who hides the offer does not want it on the next page either. */
export const HIDDEN_KEY = 'oc:subject-subscribe-hidden';

/** Whether Νότης writes to the reader. His silence is a no, as in readerSubscribedToCity. */
async function phoneChannelIsOn(): Promise<boolean> {
    const channel = await getNotisChannelState();
    return channel !== null && phoneChannelFor(notisStatusFromChannelState(channel), channel.notifyByPhone) === true;
}

/**
 * The offer to follow what the reader just read about (#280): the topic and
 * the place of the subject, by name, after its summary.
 *
 * - A reader who gets no updates from the municipality goes to the signup,
 *   which starts with both picked.
 * - A reader who gets them, but not for this topic or place, adds what is
 *   missing here. Their other choices stay.
 * - A reader who follows both sees one line of text, and no offer.
 * - A reader who hides the offer does not see it again in this browser.
 *
 * There is no card where no update can come: a body with its notifications
 * off, a municipality without notifications, a meeting that is not public, or
 * a subject with no topic and no place. The meetings of a secondary body reach
 * the followers of that body alone (#829), so a topic would promise too much.
 */
export function SubjectSubscribeCard({ subject }: {
    subject: { id: string; topic: Topic | null; location: Pick<Location, 'text'> | null };
}) {
    const { meeting, city, notificationsDisabled } = useCouncilMeetingData();
    const { notificationPreference: preference, setNotificationPreference } = useNotificationPreferenceState();
    const [signedUp] = useStoredState(signedUpKey(city.id), isTrue, false, 'session');
    const [hidden, setHidden] = useStoredState(HIDDEN_KEY, isTrue, false);
    const [adding, setAdding] = useState(false);
    const [failed, setFailed] = useState(false);
    const titleId = useId();
    const locale = useLocale();
    const localize = useLocalizeText();
    const t = useTranslations('subjectSubscribe');
    const tc = useTranslations('cityOverview');
    const ts = useTranslations('signup');

    // A reader who said ΣΤΟΠ keeps their request on the account, so only Νότης
    // knows if he writes to them. He is asked when no email settles it.
    const asksNotis = preference !== null && !preference.notifyByEmail;
    const { data: phoneIsOn, error: notisError } = useSWR(asksNotis ? 'subject-card-phone-channel' : null, phoneChannelIsOn, { revalidateOnFocus: false });

    const interest = subjectInterest(subject);
    const body = meeting.administrativeBody;
    const offered = meeting.released
        && !isSecondaryBody(body)
        && bodyOffersUpdates(city, body && { tier: body.tier, sendsUpdates: !notificationsDisabled });
    if (!offered || (!interest.topic && !interest.location)) return null;

    const nameOf = ({ topic, location }: typeof interest) =>
        [topic && getLocalizedName(topic, locale), location && localize(location.text)].filter(Boolean).join(' · ');
    const eventProps = { subject_id: subject.id, city_id: meeting.cityId, meeting_id: meeting.id };
    if (asksNotis && phoneIsOn === undefined && !notisError) return null;
    const getsUpdates = preference !== null && (preference.notifyByEmail || phoneIsOn === true);

    const seen = (offer: 'invite' | 'add') => () => captureEvent('subject_subscribe_shown', { offer, ...eventProps });
    const hide = () => {
        captureEvent('subject_action', { action: 'subscribe_hide', ...eventProps });
        setHidden(true);
    };

    if (!getsUpdates) {
        // The signup of a signed-out reader leaves no session, so the server
        // still sees a stranger here. The tab remembers that they signed up.
        if (signedUp || hidden) return null;
        return (
            <Card titleId={titleId} title={t('invite', { count: countOf(interest) })} topic={interest.topic} name={nameOf(interest)} onSeen={seen('invite')} onHide={hide}>
                <CtaButton
                    // One address per subject, for the same form: not for crawlers.
                    rel="nofollow"
                    href={`/${city.id}/notifications?step=2&subject=${subject.id}`}
                    event="subject_action"
                    eventProps={{ action: 'subscribe', ...eventProps }}
                    className="w-full"
                >
                    {tc('notisCta')}
                </CtaButton>
            </Card>
        );
    }

    const missing = missingInterest({ topics: preference.interests, locations: preference.locations }, interest, { saved: true });
    if (!missing.topic && !missing.location) {
        return (
            <div role="status" className="flex gap-2 text-sm leading-relaxed text-muted-foreground">
                <Check className="mt-1 h-4 w-4 shrink-0 text-emerald-600" aria-hidden />
                <p className="min-w-0">
                    {t.rich('following', { followed: nameOf(interest), b: chunks => <span className="text-foreground">{chunks}</span> })}{' '}
                    <Link
                        href={`/${city.id}/notifications?step=2`}
                        onClick={() => captureEvent('subject_action', { action: 'subscribe_change', ...eventProps })}
                        className="whitespace-nowrap underline underline-offset-4 hover:text-foreground"
                    >
                        {tc('changePreferences')}
                    </Link>
                </p>
            </div>
        );
    }

    if (hidden) return null;

    const add = async () => {
        captureEvent('subject_action', { action: 'subscribe_add', ...eventProps });
        setAdding(true);
        setFailed(false);
        const result = await followSubject(subject.id).catch(() => null);
        setAdding(false);
        if (!result?.success) captureEvent('subject_subscribe_failed', { code: result?.error ?? 'exception', ...eventProps });
        if (result?.success) {
            captureEvent('subject_subscribe_added', { topic: missing.topic !== null, place: missing.location !== null, ...eventProps });
            setNotificationPreference(result.data);
        }
        // Unsubscribed or signed out in another tab: the card becomes the invitation.
        else if (result?.error === 'not_subscribed') setNotificationPreference(null);
        else setFailed(true);
    };

    return (
        <Card
            titleId={titleId}
            title={t('add', { count: countOf(missing) })}
            topic={missing.topic}
            name={nameOf(missing)}
            onSeen={seen('add')}
            error={failed ? ts('errors.generic') : undefined}
            onHide={hide}
        >
            <CtaButton onClick={add} disabled={adding} arrow={false} className="w-full">
                {adding ? t('adding') : t('addAction')}
            </CtaButton>
        </Card>
    );
}

const countOf = ({ topic, location }: SubjectInterest) => (topic ? 1 : 0) + (location ? 1 : 0);

/** One row on a wide column. On a phone the action is a row of its own, full width under a thumb. */
function Card({ titleId, title, topic, name, error, onSeen, onHide, children }: {
    titleId: string;
    title: string;
    /** Without a topic, the place is what the card offers. */
    topic: Topic | null;
    name: string;
    error?: string;
    onSeen: () => void;
    onHide: () => void;
    children: ReactNode;
}) {
    const t = useTranslations('subjectSubscribe');
    const ref = useOnSeen<HTMLElement>(onSeen);
    return (
        <section ref={ref} aria-labelledby={titleId} className={cn(surfaceCardClass, '@container p-3.5')}>
            <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3 @lg:grid-cols-[auto_minmax(0,1fr)_auto_auto] @lg:items-center">
                {topic ? <TopicIcon color={topic.colorHex} icon={topic.icon} size="lg" /> : (
                    <span className="inline-flex items-center justify-center rounded-full border border-border p-2 text-muted-foreground">
                        <MapPin className="h-6 w-6" aria-hidden />
                    </span>
                )}
                <div className="min-w-0">
                    <h2 id={titleId} className="m-0! text-pretty text-left! text-[15px]! leading-snug!">{title}</h2>
                    <p className="mt-0.5 line-clamp-2 text-[13px] leading-snug text-muted-foreground">{name}</p>
                </div>
                <div className="col-span-3 row-start-2 @lg:col-span-1 @lg:row-start-auto">
                    {children}
                    {error && <p role="alert" className="mt-2 text-xs leading-snug text-destructive">{error}</p>}
                </div>
                <button
                    type="button"
                    onClick={onHide}
                    aria-label={t('hide')}
                    title={t('hide')}
                    className="col-start-3 row-start-1 -mr-2 -mt-2 inline-flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring @lg:col-start-4 @lg:mt-0"
                >
                    <X className="h-4 w-4" aria-hidden />
                </button>
            </div>
        </section>
    );
}
