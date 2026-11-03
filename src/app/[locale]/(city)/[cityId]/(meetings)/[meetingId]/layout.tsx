"use server";
import { notFound } from 'next/navigation';
import { PlaybackBar } from '@/components/meetings/bar/PlaybackBar';
import { getCurrentUser, rightsFor } from '@/lib/auth';
import CouncilMeetingWrapper from '@/components/meetings/CouncilMeetingWrapper';
import { SidebarProvider } from '@/components/ui/sidebar';
import MeetingSidebar from '@/components/meetings/sidebar';
import { MeetingHeaderStage } from '@/components/meetings/stage/MeetingHeaderStage';
import { Suspense } from 'react'
import Header from '@/components/layout/Header';
import EditButton from '@/components/meetings/EditButton';
import { SegmentOnly } from '@/components/meetings/SegmentOnly';
import PresentationViewButton from '@/components/meetings/PresentationViewButton';
import ShareDropdown from '@/components/meetings/ShareDropdown';
import { getMeetingDataCached } from '@/lib/getMeetingData';
import { getAdjacentMeetingsCached } from '@/lib/cache';
import { isCityOfRealm } from '@/lib/db/cityRealm';
import { getNotificationPreferenceForCity } from '@/lib/db/notifications';
import { NavigationEvents } from '@/components/meetings/NavigationEvents';

import { HighlightModeBar } from '@/components/meetings/HighlightModeBar';
import { ShareProvider } from '@/contexts/ShareContext';
import { CreateHighlightButton } from '@/components/meetings/CreateHighlightButton';
import { EditingModeBar } from '@/components/meetings/EditingModeBar';
import { HighlightCreationPermission } from '@prisma/client';
import { SubjectHeaderProvider } from '@/contexts/SubjectHeaderContext';
import { NotificationPreferenceProvider } from '@/contexts/NotificationPreferenceContext';
import { getTranslations } from 'next-intl/server';
import { buildCanonicalAlternates } from '@/lib/utils/hreflang';
import { getLocalizedName } from '@/lib/formatters/name';
import { buildOgImageUrl } from '@/lib/og/locale';
import { getRealm } from '@/lib/realm.server';
import { hasExplainPage } from '@/lib/explain/availability';
import { meetingDisplayName, meetingLabel } from '@/lib/meetingName';
import { getBodyTypeLabel } from '@/lib/utils/administrativeBodies';
import { authorityKey } from '@/lib/utils/authority';

export async function generateImageMetadata(
    props: {
        params: Promise<{ meetingId: string; cityId: string; locale: string }>
    }
) {
    const { meetingId, cityId, locale } = await props.params;

    const data = await getMeetingDataCached(cityId, meetingId);

    if (!data || !data.city) {
        return [];
    }

    const meetingName = meetingDisplayName(data.meeting, locale, data.city.timezone);

    return [
        {
            contentType: 'image/png',
            size: { width: 1200, height: 630 },
            id: 'og',
            alt: meetingName,
            url: buildOgImageUrl(locale, { meetingId, cityId })
        },
        {
            contentType: 'image/png',
            size: { width: 32, height: 32 },
            id: 'icon',
            alt: meetingName,
            url: `/api/icon?meetingId=${meetingId}&cityId=${cityId}`
        }
    ];
}

export async function generateMetadata(
    props: {
        params: Promise<{ meetingId: string; cityId: string; locale: string }>
    }
) {
    const params = await props.params;

    const {
        meetingId,
        cityId,
        locale
    } = params;

    const data = await getMeetingDataCached(cityId, meetingId);

    if (!data || !data.city) {
        // Thrown here (not just in the body below) so crawlers, which get
        // blocking metadata via htmlLimitedBots, receive a real HTTP 404.
        notFound();
    }

    // Create an optimized title between 30-60 characters
    const optimizedTitle = `${getLocalizedName(data.city, locale)} - ${meetingLabel(data.meeting, locale, data.city.timezone)} | OpenCouncil`;

    const tMetadata = await getTranslations({ locale, namespace: 'metadata.meeting' });
    const description = tMetadata(authorityKey('description', data.city));

    const imageUrl = buildOgImageUrl(locale, { meetingId, cityId });

    // The meeting, its transcript, map and highlights take this metadata, with
    // or without a ?t= timestamp. A layout cannot read the query, so it states
    // no og:url, and Facebook keys a share on the URL that was shared.
    return {
        title: optimizedTitle,
        description,
        alternates: await buildCanonicalAlternates(`/${cityId}/${meetingId}`),
        openGraph: {
            title: optimizedTitle,
            description,
            images: [{
                url: imageUrl,
                width: 1200,
                height: 630,
                alt: `${meetingLabel(data.meeting, locale, data.city.timezone)} - ${getLocalizedName(data.city, locale)}`
            }]
        },
        twitter: {
            card: 'summary_large_image',
            title: optimizedTitle,
            description,
            images: [imageUrl],
            creator: '@opencouncil',
            site: '@opencouncil'
        }
    };
}

export default async function CouncilMeetingPage(
    props: {
        params: Promise<{ meetingId: string; cityId: string, locale: string }>,
        children: React.ReactNode
    }
) {
    const params = await props.params;

    const {
        meetingId,
        cityId,
        locale
    } = params;

    const {
        children
    } = props;

    const currentUserPromise = getCurrentUser();
    // The client shows its controls by right; every role reads the drafts,
    // only `admin` edits the transcript.
    const rightsPromise = rightsFor({ cityId, councilMeetingId: meetingId });
    const draftsPromise = rightsPromise.then((rights) => rights.includes('drafts.read'));
    const realmPromise = getRealm();
    const [currentUser, rights, data, notificationPreference, realm, adjacent, tMeeting] = await Promise.all([
        currentUserPromise,
        rightsPromise,
        getMeetingDataCached(cityId, meetingId),
        currentUserPromise.then(user =>
            user ? getNotificationPreferenceForCity(user.id, cityId) : null
        ),
        realmPromise,
        // Who reads the drafts steps through unreleased meetings too. Behind
        // the same known-city check as the meeting data (#358): this segment
        // renders before the [cityId] layout 404s, and an unknown slug must
        // not write a per-city cache entry.
        Promise.all([realmPromise, draftsPromise]).then(async ([currentRealm, canSeeDrafts]) =>
            (await isCityOfRealm(cityId, currentRealm))
                ? getAdjacentMeetingsCached(cityId, meetingId, canSeeDrafts)
                : { previous: null, next: null }
        ),
        getTranslations({ locale, namespace: 'CouncilMeeting' }),
    ]);

    if (!data || !data.city) {
        notFound();
    }

    console.log(`Got meeting data for ${cityId} ${meetingId}: ${data.meeting.updatedAt}`);

    const editable = rights.includes('admin');
    const meetingData = (data.transcriptHiddenForReview && !rights.includes('drafts.read'))
        ? { ...data, transcript: [], speakerTags: [] }
        : data;

    const highlightCreationAllowed = editable || rights.includes('highlight.manage') || (
        !!currentUser &&
        data.city.highlightCreationPermission === HighlightCreationPermission.EVERYONE
    );

    // Build admin body breadcrumb link with proper filter params
    const adminBody = data.meeting.administrativeBody;
    const tCommon = await getTranslations({ locale, namespace: 'Common' });
    // Display name is localized; the `body` query param stays canonical — it
    // filters against stored values.
    const adminBodyPath = adminBody ? {
        name: getLocalizedName(adminBody, locale),
        link: `/${cityId}/meetings?filters=${encodeURIComponent(getBodyTypeLabel(adminBody.type, data.city, tCommon))}&body=${encodeURIComponent(adminBody.name)}`
    } : null;

    const hasPlayback = Boolean(data.meeting.muxPlaybackId || data.meeting.videoUrl || data.meeting.audioUrl);


    return (
        <ShareProvider>
            <NotificationPreferenceProvider notificationPreference={notificationPreference}>
            <CouncilMeetingWrapper
                meetingData={meetingData}
                rights={rights}
                canCreateHighlights={highlightCreationAllowed}
            >
                <SubjectHeaderProvider>
                        <SidebarProvider>
                            <NavigationEvents />
                            {/* The nav owns the left column top to bottom, so its
                                edge is the page's one vertical rule and the header
                                sits beside it rather than above it. */}
                            <div className="h-screen w-full flex overflow-hidden">
                                <MeetingSidebar />
                                <div className="flex min-w-0 flex-1 flex-col">
                                <Header
                                    path={[
                                        {
                                            name: getLocalizedName(data.city, locale),
                                            link: `/${cityId}`,
                                            city: data.city
                                        },
                                        ...(adminBodyPath ? [adminBodyPath] : []),
                                        {
                                            name: meetingDisplayName(data.meeting, locale, data.city.timezone),
                                            link: `/${cityId}/${meetingId}`,
                                            addon: <MeetingHeaderStage />
                                        }
                                    ]}
                                    neighbours={{
                                        previous: adjacent.previous && { href: `/${cityId}/${adjacent.previous.id}`, label: `${tMeeting('previousMeeting')}: ${meetingLabel(adjacent.previous, locale, data.city.timezone)}` },
                                        next: adjacent.next && { href: `/${cityId}/${adjacent.next.id}`, label: `${tMeeting('nextMeeting')}: ${meetingLabel(adjacent.next, locale, data.city.timezone)}` },
                                    }}
                                    showSidebarTrigger={true}
                                    inset={true}
                                    currentEntity={{ cityId: data.city.id, authorityType: data.city.authorityType }}
                                    noContainer={true}
                                    showExplain={hasExplainPage(realm)}
                                    className="relative z-10 bg-white dark:bg-gray-950"
                                >
                                    <div className="flex items-center space-x-2">
                                        {/* Each action shows where it acts: editing belongs to the
                                            transcript, presenting to the overview. */}
                                        <SegmentOnly segment="transcript">
                                            <EditButton />
                                        </SegmentOnly>
                                        <CreateHighlightButton />
                                        {editable && (
                                            <SegmentOnly segment={null}>
                                                <PresentationViewButton cityId={cityId} meetingId={meetingId} />
                                            </SegmentOnly>
                                        )}
                                        <ShareDropdown meetingId={meetingId} cityId={cityId} />
                                    </div>
                                </Header>
                                <HighlightModeBar />
                                <EditingModeBar />
                                <div className="relative flex-1 overflow-auto" data-scroll-container>
                                    {/* Reserve the dock's height only when a dock renders; the
                                        phone dock also grows by the home-indicator inset. The
                                        transcript's reveal reads this padding as the dock's cover. */}
                                    <div data-scroll-content className={hasPlayback ? 'pb-[var(--playback-dock-clearance)] max-md:pb-[calc(var(--playback-dock-clearance-mobile)+env(safe-area-inset-bottom))]' : undefined}>
                                        <Suspense>
                                            {children}
                                        </Suspense>
                                    </div>
                                    {hasPlayback && <PlaybackBar />}
                                </div>
                                </div>
                            </div>
                        </SidebarProvider>
                </SubjectHeaderProvider>
            </CouncilMeetingWrapper>
            </NotificationPreferenceProvider>
        </ShareProvider>
    );
}