'use client';

import Image from 'next/image';
import { CalendarDays, Check, CornerUpLeft, ExternalLink, FileText, Settings2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { authorityKey } from '@/lib/utils/authority';
import { OsektutuBanner } from '@/components/onboarding/OsektutuBanner';
import { MeanwhileLinks, type MeanwhileLink } from '@/components/signup/MeanwhileLinks';
import { StepHeading } from '@/components/signup/SignupChrome';
import { maskPhone } from '@/components/signup/signup-shared';
import { useCelebration } from '@/components/signup/useCelebration';
import { surfaceCardClass } from '@/components/ui/surface-card';
import { useLocalizeText } from '@/hooks/useLocalizeText';
import type { CityWithGeometry } from '@/lib/db/cities';
import type { NotificationRegion } from '@/lib/db/cityRegion';
import type { RequestedSubject } from '@/lib/db/subjectInterest';
import { getLocalizedMunicipalityName, getMunicipalityQualifier } from '@/lib/formatters/name';
import { findOsektutuNeighbourhood } from '@/lib/osektutu';
import type { Location } from '@/lib/types/onboarding';
import { CHAT_SURFACE } from '@/lib/notis/chat';
import { cn } from '@/lib/utils';

/**
 * Done. What happens next, honestly: the first message comes in minutes —
 * or in the morning, because enrollment holds through the quiet hours —
 * and here is what it will say, because the intro shell is fixed text.
 * A reader Νότης already knows gets no intro: for them the next message
 * is the next meeting that concerns them, and the screen says so.
 * The "meanwhile" links sit under it on a phone and beside it on a desktop
 * (CompleteAside).
 */
export function CompleteScreen({
    city,
    region = null,
    subject,
    locations,
    phone,
    email,
    phoneChannel,
    known,
    signedIn,
}: {
    city: CityWithGeometry;
    /** The region the reader ticked (#994): the screen says that its updates come too. */
    region?: NotificationRegion | null;
    /** The subject whose page the reader came from: the first way out leads back to it. */
    subject: RequestedSubject | null;
    locations: Location[];
    phone: string;
    email: string;
    phoneChannel: boolean;
    /** Νότης has a subscription for this reader already: nothing new is sent. */
    known: boolean;
    signedIn: boolean;
}) {
    const t = useTranslations('notificationSignup');
    const ts = useTranslations('signup');
    const tc = useTranslations('cityOverview');
    const locale = useLocale();
    useCelebration();
    const osektutuNeighbourhood = findOsektutuNeighbourhood(locations);
    const maskedPhone = phone ? maskPhone(phone) : t('yourPhone');
    const intro = phoneChannel && !known;

    return (
        <div>
            <StepHeading
                className="pt-6 lg:pt-10"
                leading={<DoneCheck />}
                title={!phoneChannel ? t('doneTitleEmailOnly') : known ? t('doneTitleKnown') : t('doneTitle')}
                lead={
                    !phoneChannel
                        ? t('doneLeadEmailOnly', { email })
                        : known
                          ? t('doneLeadKnown', { phone: maskedPhone })
                          : t('doneLead', { phone: maskedPhone })
                }
            />

            {region && (
                <p className="mt-3 text-[14px] leading-[1.45] text-foreground/80">
                    {t('regionOffer.done', { region: getLocalizedMunicipalityName(region, locale) })}
                </p>
            )}

            {intro && (
                <section className={cn(surfaceCardClass, 'mt-5 overflow-hidden lg:mt-7')} aria-label={t('firstMessageLabel')}>
                    <div className="flex items-center gap-3 border-b border-border px-3.5 py-2.5">
                        <Image
                            src="/logo.png"
                            alt=""
                            width={30}
                            height={30}
                            className="h-[30px] w-[30px] shrink-0 rounded-full bg-muted object-contain p-0.5"
                        />
                        <span className="min-w-0 flex-1">
                            <span className="block text-[15px] leading-tight">{tc('notisName')}</span>
                            <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
                                {tc(authorityKey('notisIntro', city))}
                            </span>
                        </span>
                    </div>
                    <div className="flex flex-col gap-1 p-3" style={CHAT_SURFACE}>
                        <span className="mb-1 self-center rounded-lg bg-white px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-[.08em] text-[#54656f] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]">
                            {t('firstMessageLabel')}
                        </span>
                        <div className="relative max-w-[88%] self-start rounded-[10px] rounded-tl-[2px] bg-white px-2.5 pb-1.5 pt-2 text-[13.5px] leading-[1.4] text-[#111b21] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]">
                            {t(authorityKey('firstMessageBody', city))}
                            <span className="mt-1.5 block text-xs text-[#8696a0]">{t('firstMessageFooter')}</span>
                        </div>
                        <span className="flex w-[88%] items-center justify-center gap-1.5 rounded-[10px] bg-white py-2 text-[13.5px] text-[#027eb5] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]">
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                            {t('firstMessageMore')}
                        </span>
                        <span className="flex w-[88%] items-center justify-center gap-1.5 rounded-[10px] bg-white py-2 text-[13.5px] text-[#027eb5] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]">
                            <CornerUpLeft className="h-3.5 w-3.5" aria-hidden />
                            {t('firstMessageReply')}
                        </span>
                    </div>
                </section>
            )}

            <MeanwhileLinks className="mt-7 lg:hidden" eyebrow={t('meanwhileEyebrow')} items={useMeanwhile(city, signedIn, subject)} />

            {osektutuNeighbourhood && (
                <div className="mt-6">
                    <OsektutuBanner neighbourhood={osektutuNeighbourhood} cityId={city.id} />
                </div>
            )}

            <p className="mt-4 pb-8 text-[11px] leading-[1.45] text-muted-foreground lg:mt-6 lg:text-xs lg:leading-4">
                {!signedIn && <>{ts('doneMagicLink')} </>}
                {t('doneStop')}
            </p>
        </div>
    );
}

/**
 * After a reader stopped following the bodies of a municipality (#829): what
 * happened, and where to go next, as the completion screen gives it.
 */
export function UnfollowedScreen({ city, signedIn }: { city: CityWithGeometry; signedIn: boolean }) {
    const t = useTranslations('notificationSignup');
    return (
        <div>
            <StepHeading title={t('bodiesScope.unfollowedTitle')} lead={t('bodiesScope.unfollowedLead')} className="pt-5 lg:pt-6" />
            <MeanwhileLinks className="mt-7 lg:hidden" eyebrow={t('meanwhileEyebrow')} items={useMeanwhile(city, signedIn)} />
        </div>
    );
}

/** The green check a completion screen opens with. */
export function DoneCheck() {
    return (
        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-emerald-600" aria-hidden>
            <Check className="h-5 w-5 text-white" strokeWidth={2.6} />
        </span>
    );
}

/** Beside the completion screen on a desktop: where to go in the meantime. */
export function CompleteAside({ city, signedIn, subject = null }: {
    city: CityWithGeometry;
    signedIn: boolean;
    subject?: RequestedSubject | null;
}) {
    const t = useTranslations('notificationSignup');
    return <MeanwhileLinks eyebrow={t('meanwhileEyebrow')} items={useMeanwhile(city, signedIn, subject)} />;
}

function useMeanwhile(city: CityWithGeometry, signedIn: boolean, subject: RequestedSubject | null = null): MeanwhileLink[] {
    const t = useTranslations('notificationSignup');
    const locale = useLocale();
    const localize = useLocalizeText();
    const qualifier = getMunicipalityQualifier(city, locale);
    return [
        ...(subject ? [{
            href: `/${city.id}/${subject.meetingId}/subjects/${subject.id}`,
            icon: FileText,
            title: t('meanwhileSubject'),
            hint: localize(subject.name),
        }] : []),
        {
            href: `/${city.id}`,
            icon: CalendarDays,
            title: t('meanwhileMeeting'),
            hint: t(authorityKey('meanwhileMeetingHint', city), { qualifier }),
        },
        {
            href: signedIn ? '/profile?tab=notifications' : '/sign-in?callbackUrl=%2Fprofile%3Ftab%3Dnotifications',
            icon: Settings2,
            title: t('meanwhilePreferences'),
            hint: t('meanwhilePreferencesHint'),
        },
    ];
}
