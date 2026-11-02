import type { City, CityMessage as CityMessageType, Realm } from '@prisma/client';
import type { CityWithCounts } from '@/lib/db/cities';
import type { CityNotificationPreference } from '@/lib/db/notifications';
import { CityAdminTools } from '@/components/cities/CityAdminTools';
import { CityMeetingsModule, type MeetingBookends } from '@/components/cities/overview/CityMeetingsModule';
import { CityNotificationCard } from '@/components/cities/overview/CityNotificationCard';
import { CityPetitionCard } from '@/components/cities/overview/CityPetitionCard';
import { SecondaryBodiesCard } from '@/components/cities/overview/SecondaryBodiesCard';
import type { PublicAdministrativeBodyWithUpdates } from '@/lib/db/types';
import { bodyOffersFollow } from '@/lib/utils/bodyTier';
import type { PetitionBucket } from '@/lib/landing/petitions';

interface CityRailProps {
    city: CityWithCounts;
    cityMessage: CityMessageType | null;
    canEdit: boolean;
    isSuperAdmin: boolean;
    /** The realms for the city form: see CityForm's `realms`. */
    formRealms?: Realm[];
    notificationPreference: CityNotificationPreference | null;
    /** The reader's WhatsApp channel as Notis has it, still being asked; resolves false when nobody is signed in. */
    phoneChannel: Promise<boolean | null>;
    /** The public "N+" bucket of the city's petitions, for a city not covered yet. */
    petitionBucket: PetitionBucket | null;
    allMeetings: MeetingBookends;
    councilMeetings: MeetingBookends;
    /** The secondary bodies with a released meeting, and their bookends (#829). */
    secondaryBodies: PublicAdministrativeBodyWithUpdates[];
    secondaryMeetings: MeetingBookends;
    locale: string;
}

/**
 * The city's standing column: when it last met, how to hear about it next, and
 * the operator's tools.
 *
 * These are facts about the municipality rather than about the tab in front of
 * you, so they stay put while the tabs change beneath them — and, on a wide
 * screen, while the tab's own content scrolls past. They used to sit in
 * a band above the tabs, which meant the page could not start until the tallest
 * of them had finished — two cards there ran twice as tall as the identity
 * beside them and left a hole the width of the page.
 */
export function CityRail({
    city,
    cityMessage,
    canEdit,
    isSuperAdmin,
    formRealms,
    notificationPreference,
    phoneChannel,
    petitionBucket,
    allMeetings,
    councilMeetings,
    secondaryBodies,
    secondaryMeetings,
    locale,
}: CityRailProps) {
    return (
        // Sticky below lg is pointless — the rail is above the tabs there, not
        // beside them. top-24 clears the sticky header; the max-height keeps a
        // rail taller than the window reachable instead of pinning its top and
        // cutting off everything under the fold.
        //
        // On a phone the rail dissolves (`contents`) and its parts become grid
        // items the layout orders itself: the meetings module alone ran 257px,
        // which pushed the first subject 66px past the fold. Only Νότης keeps
        // its place above the tabs; the rest go below the tab's content. The
        // wrappers below carry that split, and `lg:contents` dissolves them in
        // turn so the desktop column is the same flat, evenly spaced stack it
        // has always been.
        <aside className="max-lg:contents lg:sticky lg:top-24 lg:flex lg:max-h-[calc(100vh-7rem)] lg:flex-col lg:gap-3 lg:overflow-y-auto">
            <div className="flex flex-col gap-3 max-lg:order-4 lg:contents">
                {/* Operator controls sit above everything a citizen is here for. */}
                <CityAdminTools
                    city={city as City}
                    // CityAdminTools is a client component, so anything passed here is serialised
                    // into the payload every visitor downloads. A message is a draft until it is
                    // active, and only an editor may read one — the client-side `canEdit` check
                    // inside runs long after delivery.
                    cityMessage={canEdit ? cityMessage : null}
                    canEdit={canEdit}
                    isSuperAdmin={isSuperAdmin}
                    formRealms={formRealms}
                />
                <CityMeetingsModule
                    all={allMeetings}
                    council={councilMeetings}
                    cityId={city.id}
                    authorityType={city.authorityType}
                    timezone={city.timezone}
                    locale={locale}
                />
                <SecondaryBodiesCard
                    bodies={secondaryBodies}
                    meetings={secondaryMeetings}
                    cityId={city.id}
                    timezone={city.timezone}
                    locale={locale}
                />
            </div>
            <div className="max-lg:order-2">
                <CityNotificationCard
                    city={city}
                    preference={notificationPreference}
                    phoneChannel={phoneChannel}
                    // Every body here has released a meeting.
                    followableBodies={secondaryBodies.filter(body => bodyOffersFollow(body, { hasReleasedMeeting: true }))}
                    locale={locale}
                />
            </div>
            <div className="max-lg:order-4 lg:contents">
                <CityPetitionCard city={city} bucket={petitionBucket} locale={locale} />
            </div>
        </aside>
    );
}
