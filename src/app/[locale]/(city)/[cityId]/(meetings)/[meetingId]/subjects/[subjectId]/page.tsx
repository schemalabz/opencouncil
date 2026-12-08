import { Metadata } from "next";
import { cache, Suspense } from "react";
import Subject from "@/components/meetings/subject/subject";
import { RelatedSubjectsSection } from "@/components/meetings/subject/RelatedSubjectsSection";
import { RelatedRecurrenceStrip } from "@/components/meetings/subject/RelatedRecurrenceStrip";
import { OptionalSectionBoundary } from "@/components/ui/OptionalSectionBoundary";
import SubjectReadTracker from "@/components/analytics/SubjectReadTracker";
import { getMeetingDataCached, getSubjectFromMeetingCached } from "@/lib/getMeetingData";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { isAutomatedClient } from "@/lib/crawler.server";
import { withCanonicalUrl } from "@/lib/utils/hreflang";
import { getLocalizedName } from "@/lib/formatters/name";
import { localizeText } from "@/lib/serbian";
import { compactMetadataDescription } from "@/lib/seo/metadataDescription";
import { getRealm, getRealmBaseUrlFromRequest } from "@/lib/realm.server";
import { buildSubjectStructuredData, serializeStructuredData } from "@/lib/seo/subjectStructuredData";
import { formatNumericDate } from '@/lib/formatters/time';
import { getPublicContribution } from '@/lib/sharing/contributions';
import { contributionMetadata } from '@/lib/sharing/contributionMetadata';
import type { QueryParams } from '@/lib/sharing/excerptSelector';
import { meetingLabel } from '@/lib/meetingName';
import type { RelatedSubjectSeed } from '@/lib/search/related';

interface SubjectPageProps {
    params: Promise<{ cityId: string; meetingId: string; subjectId: string; locale: string }>;
    searchParams?: Promise<QueryParams>;
}
const resolveSharedContribution = cache(async (id: string, cityId: string, meetingId: string, subjectId: string, locale: string) => {
    const contribution = await getPublicContribution(id, await getRealm(), locale);
    return contribution?.meeting.cityId === cityId && contribution.meeting.id === meetingId && contribution.subject.id === subjectId ? contribution : null;
});
async function selectedContribution(props: SubjectPageProps) {
    const [{ contribution }, params] = await Promise.all([props.searchParams ?? Promise.resolve({} as QueryParams), props.params]);
    return typeof contribution === 'string' ? resolveSharedContribution(contribution, params.cityId, params.meetingId, params.subjectId, params.locale) : null;
}

export async function generateMetadata(
    props: SubjectPageProps
): Promise<Metadata> {
    const params = await props.params;
    // First try to get the subject from the cached meeting data
    const subject = await getSubjectFromMeetingCached(params.cityId, params.meetingId, params.subjectId);

    if (!subject) {
        // Dead subject IDs (subjects are regenerated when a meeting is
        // reprocessed) can't produce a real 404: the page renders below the
        // meeting loading.tsx Suspense boundary, so the 200 shell is already
        // flushed when notFound() throws. Explicit noindex metadata is the
        // reliable signal — htmlLimitedBots (next.config.mjs) puts it in the
        // blocking <head> for crawlers. The page body still calls notFound()
        // for the UI. The nulls clear the meeting layout's inherited
        // canonical/OG/Twitter tags, which would otherwise describe the parent
        // meeting on a noindex URL (and risk the noindex signal being applied
        // to the canonical target).
        return {
            title: 'Not Found',
            robots: { index: false, follow: false },
            alternates: null,
            openGraph: null,
            twitter: null,
        };
    }

    // Get the full meeting data for city information
    const meetingData = await getMeetingDataCached(params.cityId, params.meetingId);

    const subjectName = localizeText(subject.name, params.locale);

    if (!meetingData) {
        return { title: subjectName };
    }

    // Create a concise title
    const cityName = getLocalizedName(meetingData.city, params.locale);
    const title = `${cityName} - ${subjectName} | OpenCouncil`;

    // Create a meaningful description
    const description = subject.description
        ? compactMetadataDescription(localizeText(subject.description, params.locale))
        : `Θέμα που συζητήθηκε | ${cityName} | ${formatNumericDate(new Date(meetingData.meeting.dateTime), meetingData.city.timezone)}`;

    const [shared, { t }] = await Promise.all([selectedContribution(props), props.searchParams ?? Promise.resolve({} as QueryParams)]);
    const sharedMetadata = shared ? await contributionMetadata(shared, params.locale) : {};
    const shareState = { contribution: shared?.id, t: typeof t === 'string' && /^\d+$/.test(t) ? t : undefined };
    return withCanonicalUrl(`/${params.cityId}/${params.meetingId}/subjects/${params.subjectId}`, {
        title,
        description,
        openGraph: {
            title,
            description,
        },
        twitter: {
            card: "summary_large_image",
            title,
            description,
        },
        ...sharedMetadata,
    }, shareState);
}

// Server component that renders the Subject component
export default async function SubjectPage(
    props: SubjectPageProps
) {
    const params = await props.params;

    // Also checked in generateMetadata, but the 404 must not depend on the
    // metadata path alone (metadata streams for regular browsers).
    const subject = await getSubjectFromMeetingCached(params.cityId, params.meetingId, params.subjectId);
    if (!subject) {
        notFound();
    }

    const [meetingData, baseUrl, shared] = await Promise.all([
        getMeetingDataCached(params.cityId, params.meetingId),
        getRealmBaseUrlFromRequest(),
        selectedContribution(props),
    ]);
    if (!meetingData) {
        notFound();
    }

    // Crawlers walk thousands of distinct subject pages, and every page
    // that misses the related cache costs two index queries. A program gets
    // the subject without the related sections: nothing there is content the
    // page needs indexed.
    const isBot = isAutomatedClient(await headers());

    const structuredData = buildSubjectStructuredData({
        canonicalUrl: `${baseUrl}/${params.cityId}/${params.meetingId}/subjects/${params.subjectId}`,
        siteUrl: baseUrl,
        locale: params.locale,
        subjectName: localizeText(subject.name, params.locale),
        subjectDescription: compactMetadataDescription(
            localizeText(subject.description, params.locale),
            500
        ),
        subjectCreatedAt: subject.createdAt,
        subjectUpdatedAt: subject.updatedAt,
        cityName: getLocalizedName(meetingData.city, params.locale),
        meetingName: meetingLabel(meetingData.meeting, params.locale, meetingData.city.timezone),
        meetingDate: meetingData.meeting.dateTime,
        administrativeBodyName: meetingData.meeting.administrativeBody
            ? getLocalizedName(meetingData.meeting.administrativeBody, params.locale)
            : null,
        topicName: subject.topic ? getLocalizedName(subject.topic, params.locale) : null,
        citations: [...new Set(subject.contextCitationUrls)],
    });

    const seed = {
        id: subject.id,
        name: subject.name,
        cityId: subject.cityId,
        councilMeetingId: subject.councilMeetingId,
        administrativeBodyType: meetingData.meeting.administrativeBody?.type ?? null,
        tier: meetingData.meeting.administrativeBody?.tier ?? 'primary',
    } satisfies RelatedSubjectSeed;
    const meetingDate = new Date(meetingData.meeting.dateTime).toISOString();

    return (
        <>
            <script
                type="application/ld+json"
                dangerouslySetInnerHTML={{ __html: serializeStructuredData(structuredData) }}
            />
            <SubjectReadTracker
                cityId={params.cityId}
                meetingId={params.meetingId}
                subjectId={params.subjectId}
            />
            <Subject
                subjectId={params.subjectId}
                highlightedContributionId={shared?.id}
                related={isBot ? undefined : (
                    // Its own boundaries: two index queries and a hydration
                    // must neither hold back the page they decorate (the
                    // Suspense) nor take it down when one of them throws
                    // (the error boundary — Suspense catches promises only).
                    <OptionalSectionBoundary label="Related subjects">
                        <Suspense fallback={null}>
                            <RelatedSubjectsSection
                                seed={seed}
                                current={{
                                    dateTime: meetingDate,
                                    administrativeBodyName: meetingData.meeting.administrativeBody
                                        ? getLocalizedName(meetingData.meeting.administrativeBody, params.locale)
                                        : null,
                                    timezone: meetingData.city.timezone,
                                    authorityType: meetingData.city.authorityType,
                                }}
                            />
                        </Suspense>
                    </OptionalSectionBoundary>
                )}
                relatedStrip={isBot ? undefined : (
                    // Reads the section's lookup — one request, one set of
                    // index queries — so it only waits, never adds; its own
                    // boundaries keep the header from waiting with it.
                    <OptionalSectionBoundary label="Related recurrence">
                        <Suspense fallback={null}>
                            <RelatedRecurrenceStrip seed={seed} meetingDate={meetingDate} />
                        </Suspense>
                    </OptionalSectionBoundary>
                )}
            />
        </>
    );
}
