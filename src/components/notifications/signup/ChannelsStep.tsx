'use client';

import Image from 'next/image';
import { Landmark, Loader2, Mail } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Link } from '@/i18n/routing';
import { CheckboxCard } from '@/components/ui/checkbox-card';
import { Label } from '@/components/ui/label';
import { PhoneField, type PhoneFieldValidity } from '@/components/ui/phone-field';
import { AccountFields } from '@/components/signup/AccountFields';
import { IssuesAlert, signInHrefFor } from '@/components/signup/IssuesAlert';
import { StepHeading } from '@/components/signup/SignupChrome';
import type { CityWithGeometry } from '@/lib/db/cities';
import type { NotificationRegion } from '@/lib/db/cityRegion';
import { getLocalizedMunicipalityName } from '@/lib/formatters/name';
import { SignupCityCard } from './SignupCityCard';
import type { SignupIssue } from '@/components/signup/signup-shared';
import type { SignupState } from './signup-state';

/**
 * Step 3: where Νότης writes. WhatsApp/SMS is the recommended channel and
 * carries the phone field inside its card; the email summary is the smaller
 * second card. A signed-out reader also gives the name and the email that
 * make the account — the email is always needed, WhatsApp or not.
 *
 * The card names the municipality here too: this is the step that saves, and
 * the picker can land a reader on step 2 without them ever passing step 1.
 *
 * A municipality with a region that readers can follow also offers that
 * region here, behind a tick that starts off (#994): the region is a second
 * subscription, with the same places and topics.
 */
export function ChannelsStep({
    city,
    region,
    pickerQuery,
    dirty,
    submitting,
    state,
    signedIn,
    googleAvailable,
    onGoogleStart,
    phoneChannelLocked,
    phoneChannelPending,
    issues,
    saveError,
    failures,
    onChange,
    onPhoneValidity,
}: {
    city: CityWithGeometry;
    /** The region on offer, or null when the page offers none. */
    region: NotificationRegion | null;
    /** The search the picker row carried here, so «Αλλαγή» returns to that list. */
    pickerQuery: string;
    /** The reader has answered something that leaving would discard. */
    dirty: boolean;
    submitting: boolean;
    state: SignupState;
    signedIn: boolean;
    googleAvailable: boolean;
    onGoogleStart: () => void;
    /**
     * Notis has not answered, so the card shows what it last knew and takes no
     * change: the signup neither activates nor releases a channel it cannot read.
     */
    phoneChannelLocked: boolean;
    /** Notis is still being asked; the wait is a spinner rather than a state. */
    phoneChannelPending: boolean;
    /** Shown once the reader has tried to submit. */
    issues: SignupIssue[];
    /** The save action's answer, as a key under `signup.errors`. */
    saveError: string | null;
    /** Failed presses of submit on this step; each one scrolls the alert into view. */
    failures: number;
    onChange: (patch: Partial<SignupState>) => void;
    onPhoneValidity: (validity: PhoneFieldValidity) => void;
}) {
    const t = useTranslations('notificationSignup');
    const ts = useTranslations('signup');
    const locale = useLocale();

    return (
        <div>
            <StepHeading title={t('channelsTitle')} lead={t('channelsLead')} />

            <SignupCityCard
                city={city}
                pickerQuery={pickerQuery}
                dirty={dirty}
                submitting={submitting}
                className="mt-5 lg:mt-7"
            />

            <IssuesAlert saveError={saveError} issues={issues} failures={failures} signInHref={signInHrefFor(state.email)} />

            <div className="mt-5 flex flex-col gap-3">
                <CheckboxCard
                    checked={state.phoneChannel && !phoneChannelPending}
                    disabled={phoneChannelLocked}
                    onCheckedChange={(phoneChannel) => onChange({ phoneChannel })}
                    label={t('phoneChannel')}
                    badge={t('recommended')}
                    icon={
                        phoneChannelPending ? (
                            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
                        ) : undefined
                    }
                >
                    <div className="flex items-center gap-2.5 pb-3">
                        <Image
                            src="/logo.png"
                            alt=""
                            width={28}
                            height={28}
                            className="h-7 w-7 shrink-0 rounded-full bg-muted object-contain p-0.5"
                        />
                        <p className="text-[13.5px] leading-[1.45] text-foreground/80">{t('phoneChannelBlurb')}</p>
                    </div>
                    <Label htmlFor="signup-phone" className="text-[13px] font-medium">
                        {ts('phone.label')}
                    </Label>
                    <div className="mt-1.5">
                        <PhoneField
                            id="signup-phone"
                            value={state.phone}
                            onChange={(phone) => onChange({ phone })}
                            onValidityChange={onPhoneValidity}
                            placeholder={ts('phone.placeholder')}
                            activePlaceholder={ts('phone.placeholder')}
                            invalidMessage={ts('errors.phoneInvalid')}
                            notMobileMessage={ts('errors.phoneNotMobile')}
                        />
                    </div>
                    <p className="mt-1.5 text-xs leading-[1.4] text-muted-foreground">
                        {t.rich('phoneHint', { free: (chunks) => <span className="text-foreground">{chunks}</span> })}
                    </p>
                </CheckboxCard>

                <CheckboxCard
                    checked={state.emailChannel}
                    onCheckedChange={(emailChannel) => onChange({ emailChannel })}
                    label={t('emailChannel')}
                    description={t('emailChannelBlurb')}
                    icon={<Mail className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />}
                />
            </div>

            {region && (
                <div className="mt-5">
                    <CheckboxCard
                        checked={state.alsoRegion}
                        onCheckedChange={(alsoRegion) => onChange({ alsoRegion })}
                        label={t('regionOffer.label', { region: getLocalizedMunicipalityName(region, locale) })}
                        description={t('regionOffer.description')}
                        icon={<Landmark className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />}
                    />
                </div>
            )}

            {!signedIn && (
                <AccountFields
                    name={state.name}
                    email={state.email}
                    hint={t('accountHint')}
                    onChange={onChange}
                    googleAvailable={googleAvailable}
                    onGoogleStart={onGoogleStart}
                />
            )}

            <p className="mt-4 text-[11px] leading-[1.45] text-muted-foreground">
                {t('consent')}{' '}
                <Link href="/privacy" className="text-muted-foreground underline">
                    {ts('privacy')}
                </Link>
            </p>
        </div>
    );
}
