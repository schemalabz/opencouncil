import { notFound } from "next/navigation";
import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { Loader2 } from "lucide-react";
import { CityIdentityBand } from "@/components/cities/CityIdentityBand";
import { CityRail } from "@/components/cities/CityRail";
import { CityNavigation } from "@/components/cities/CityNavigation";
import type { DatedMeeting, MeetingBookends } from "@/components/cities/overview/CityMeetingsModule";
import { stageChipDetail } from "@/components/meetings/stage/stageDetail";
import { getAdministrativeBodiesWithPublicMeetingsCached, getCityCached, getCityMessageCached, getCityPetitionBucketCached, getCityPublicThroughSecondaryCached, getCouncilMeetingsPreviewPublicCached, getSubjectCountForCityCached } from "@/lib/cache";
import { isOutOfNetwork, isPetitionable } from "@/lib/cityStatus";
import { isSecondaryBody } from "@/lib/utils/bodyTier";
import { canManageTeam, getCurrentUser, hasRight, isUserAuthorizedToEdit } from "@/lib/auth";
import type { CouncilMeetingWithSubjectPreview } from "@/lib/db/meetings";
import { getNotificationPreferenceForCity } from "@/lib/db/notifications";
import { countOpenConsultationsForCity } from "@/lib/db/consultations";
import { stageSignalsFromPreview } from "@/lib/meetingStage";
import { presentationKey, publicMeetingPresentation } from "@/lib/meetingPresentation";
import { readerPhoneChannel } from "@/lib/notis/reader";

export default async function TabsLayout(
    props: {
        children: React.ReactNode,
        params: Promise<{ locale: string, cityId: string }>
    }
) {
    const params = await props.params;

    const {
        locale,
        cityId
    } = params;

    const {
        children
    } = props;

    // The two bookend meetings are queried separately rather than sliced from one
    // list: 'upcoming' sorts ascending and 'past' descending, so a single ordering
    // cannot put both at the front.
    //
    // Both scopes are fetched up front so the band's scope switch is instant. All
    // four are cached and narrow (limit 1), and the council-only pair is what the
    // page shows for cities whose committees meet far more often than the council.
    // Both bookends take place: a postponed or cancelled meeting is neither the
    // next nor the latest one, as /latest also skips it.
    // The petition bucket chains on the city: the rail's petition card reads it
    // on a city we do not cover yet, and a supported city has no card to read it.
    const cityPromise = getCityCached(cityId);
    const currentUserPromise = getCurrentUser();
    // The secondary tier (#829) gets its own pair and its own card: the two
    // scopes above never include it.
    const [city, cityMessage, currentUser, canEdit, showTeam, upcoming, past, councilUpcoming, councilPast, secondaryUpcoming, secondaryPast, publicBodies, subjectCount, petitionBucket, publicThroughSecondary, tStage, notificationPreference, openConsultations] = await Promise.all([
        cityPromise,
        getCityMessageCached(cityId),
        currentUserPromise,
        isUserAuthorizedToEdit({ cityId }),
        // The Team tab, for the admins of the city and of its bodies (#875).
        canManageTeam(cityId),
        getCouncilMeetingsPreviewPublicCached(cityId, { timeFilter: 'upcoming', limit: 1, takesPlace: true }),
        getCouncilMeetingsPreviewPublicCached(cityId, { timeFilter: 'past', limit: 1, takesPlace: true }),
        getCouncilMeetingsPreviewPublicCached(cityId, { timeFilter: 'upcoming', limit: 1, scope: { types: ['council'] }, takesPlace: true }),
        getCouncilMeetingsPreviewPublicCached(cityId, { timeFilter: 'past', limit: 1, scope: { types: ['council'] }, takesPlace: true }),
        getCouncilMeetingsPreviewPublicCached(cityId, { timeFilter: 'upcoming', limit: 1, scope: { tier: 'secondary' }, takesPlace: true }),
        getCouncilMeetingsPreviewPublicCached(cityId, { timeFilter: 'past', limit: 1, scope: { tier: 'secondary' }, takesPlace: true }),
        getAdministrativeBodiesWithPublicMeetingsCached(cityId),
        getSubjectCountForCityCached(cityId),
        cityPromise.then(found => found && isPetitionable(found.status) ? getCityPetitionBucketCached(cityId) : null),
        // Only a city that is not public by status can be public through a
        // secondary body alone (#829); the others need no lookup.
        cityPromise.then(found => found && isOutOfNetwork(found.status) ? getCityPublicThroughSecondaryCached(cityId) : false),
        getTranslations({ locale, namespace: 'meetingStage' }),
        // The whole preference, not just whether one exists: the notification
        // card shows the reader which topics and places they signed up for.
        // Depends on the user id, so it chains off currentUserPromise rather
        // than sitting as a plain sibling.
        currentUserPromise.then(user => user ? getNotificationPreferenceForCity(user.id, cityId) : null),
        // Not cached: it turns with the clock at each end date, and a city has a handful at most.
        cityPromise.then(found => found?.consultationsEnabled ? countOpenConsultationsForCity(cityId) : 0),
    ]);
    if (!city) {
        notFound();
    }

    // Only the subscribed card reads this, so only that card pays for it: an
    // unread answer would still cost a request to a second service on every
    // city page a signed-in reader opens. Not awaited — it streams into the
    // card behind a Suspense boundary rather than holding the page.
    const phoneChannel =
        currentUser && notificationPreference && city.supportsNotifications
            ? readerPhoneChannel(currentUser)
            : Promise.resolve<boolean | null>(false);

    // The rail is a Client Component, so the two clock-dependent facts of a row
    // — the stage and the chip's relative time — are read here, against one
    // instant. Read at render they would be read a second time at hydration,
    // and a meeting crossing a boundary between the two passes would mismatch.
    const now = new Date();
    const dated = (meeting: CouncilMeetingWithSubjectPreview | undefined): DatedMeeting | null => {
        if (!meeting) return null;
        const stage = presentationKey(publicMeetingPresentation(meeting, stageSignalsFromPreview(meeting), now));
        return { meeting, stage, detail: stageChipDetail(tStage, stage, meeting.dateTime, city.timezone, locale, now) };
    };

    // A meeting that has started is no longer the next one, whatever the cache
    // says: the four lists are separately revalidated entries with a 15-minute
    // window, so one that began since the upcoming entry was written would head
    // the rail as "next" wearing a live chip — and appear again as the latest
    // one held once the past entry catches up.
    const bookends = (
        next: CouncilMeetingWithSubjectPreview | undefined,
        latest: CouncilMeetingWithSubjectPreview | undefined,
    ): MeetingBookends => {
        const scheduled = dated(next);
        return { next: scheduled?.stage === 'upcoming' ? scheduled : null, latest: dated(latest) };
    };

    // The message editor follows the `admin` right on the city, as the save
    // route does. The prop keeps its old name.
    const isSuperAdmin = canEdit;
    // The city form shows the status and the language to the admin of the
    // city's realm, as the save route checks. A superadmin's form reads every
    // realm from the session.
    const formRealms = currentUser?.isSuperAdmin
        ? undefined
        : canEdit && await hasRight('admin', { realm: city.realm }) ? [city.realm] : [];
    // An inactive message is a draft: only the admins of the city see it, to preview it.
    const showMessage = !!cityMessage && (cityMessage.isActive || isSuperAdmin);

    return (
        <div className="relative md:container md:mx-auto py-8 px-4 md:px-8 z-0">
            {/* The rail is placed explicitly into the second column across both
                rows. Its own column means the tabs below start immediately
                rather than after the tallest thing in a band above them.
                On a phone there is one column, and the rail breaks itself up
                (see CityRail) so the order reads identity → Νότης → tabs →
                content → the rest of the rail. The `order` values below are
                what the phone follows; at lg they all fall away and the grid
                placement takes over. */}
            <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(300px,360px)] lg:gap-10">
                <CityIdentityBand
                    city={city}
                    cityMessage={cityMessage}
                    showMessage={showMessage}
                    subjectCount={subjectCount}
                    publicThroughSecondary={publicThroughSecondary}
                    locale={locale}
                />

                {/* self-stretch is what gives the rail inside room to stick: the grid
                    is items-start, so without it this wrapper would be exactly as tall
                    as its contents and there would be nothing to travel through.
                    `contents` on a phone hands the rail's own parts to the grid. */}
                <div className="max-lg:contents lg:col-start-2 lg:row-start-1 lg:row-span-2 lg:self-stretch">
                    <CityRail
                        city={city}
                        cityMessage={cityMessage}
                        canEdit={canEdit}
                        isSuperAdmin={isSuperAdmin}
                        formRealms={formRealms}
                        notificationPreference={notificationPreference}
                        phoneChannel={phoneChannel}
                        petitionBucket={petitionBucket}
                        allMeetings={bookends(upcoming[0], past[0])}
                        councilMeetings={bookends(councilUpcoming[0], councilPast[0])}
                        secondaryBodies={publicBodies.filter(isSecondaryBody)}
                        secondaryMeetings={bookends(secondaryUpcoming[0], secondaryPast[0])}
                        locale={locale}
                    />
                </div>

                <div className="min-w-0 space-y-8 max-lg:order-3 lg:col-start-1 lg:row-start-2">
                    <CityNavigation cityId={cityId} city={city} openConsultations={openConsultations} showTeam={showTeam} />

                    {/* The fallback is as tall as the screen: a short one shows the
                        footer, and the content then pushes it down (CLS). */}
                    <Suspense fallback={
                        <div className="flex h-screen items-start justify-center pt-12">
                            <Loader2 className="w-6 h-6 animate-spin" />
                        </div>
                    }>
                        <div className="space-y-4 md:space-y-6">
                            {children}
                        </div>
                    </Suspense>
                </div>
            </div>
        </div>
    );
}
