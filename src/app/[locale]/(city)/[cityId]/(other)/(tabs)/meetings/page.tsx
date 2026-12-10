import { notFound } from "next/navigation";
import type { BodyTier } from "@prisma/client";
import { Metadata } from "next";
import { getUnreleasedScope, heldScope } from "@/lib/auth";
import { DEFAULT_MEETING_PAGE_SIZE, findMeetingIdsMatching } from "@/lib/db/meetingsList";
import { isSecondaryBody, readTier, tabTier, type BodyScope } from "@/lib/utils/bodyTier";
import CityMeetings from "@/components/cities/CityMeetings";
import {
    getCityCached,
    getCouncilMeetingsPreviewCached,
    getCouncilMeetingPreviewsByIds,
    countCouncilMeetingsCached,
    getAdministrativeBodiesWithPublicMeetingsCached,
    getPublicAdministrativeBodiesForCityCached,
} from "@/lib/cache";
import { withCanonicalUrl } from "@/lib/utils/hreflang";
import { getLocalizedName, getMunicipalityQualifier } from "@/lib/formatters/name";
import { authorityKey } from "@/lib/utils/authority";
import { getOgLocale } from '@/i18n/config';
import { getTranslations } from 'next-intl/server';
import { buildOgImageUrl } from '@/lib/og/locale';
import { parseCollectionParams, toURLSearchParams } from '@/lib/utils/filterURL';
import { meetingBodyFilter, meetingsTabFilters } from '@/lib/meetingsTab';
import { clampPage, pageSlice } from '@/lib/zod-schemas/listQuery';

export async function generateMetadata(
    props: {
        params: Promise<{ cityId: string; locale: string }>
    }
): Promise<Metadata> {
    const params = await props.params;

    const {
        cityId,
        locale
    } = params;

    const city = await getCityCached(cityId);
    const t = await getTranslations({ locale, namespace: 'metadata.meetings' });

    if (!city) {
        return withCanonicalUrl(`/${cityId}/meetings`, {
            title: t('notFoundTitle'),
            description: t('notFoundDescription'),
        });
    }

    const cityName = getLocalizedName(city, locale);
    const title = t('title', { cityName });
    const names = { cityName, qualifier: getMunicipalityQualifier(city, locale) };
    const description = t(authorityKey('description', city), { ...names, meetingsCount: city._count.councilMeetings });
    const ogImageUrl = buildOgImageUrl(locale, { cityId });

    return withCanonicalUrl(`/${cityId}/meetings`, {
        title,
        description,
        keywords: [cityName, ...(t.raw(authorityKey('keywords', city)) as string[]), "OpenCouncil"],
        authors: [{ name: t(authorityKey('author', city), names) }],
        openGraph: {
            title,
            description,
            type: "website",
            siteName: "OpenCouncil",
            images: [
                {
                    url: ogImageUrl,
                    width: 1200,
                    height: 630,
                    alt: t(authorityKey('ogAlt', city), names),
                },
            ],
            locale: getOgLocale(locale),
        },
        twitter: {
            card: "summary_large_image",
            title,
            description,
            images: [ogImageUrl],
        },
    });
}

/**
 * One page of the list and its total. The count comes first, so only a page
 * that exists is queried and cached: an arbitrary ?page= would otherwise reach
 * the database as an offset, and leave a cache entry for every number tried.
 */
async function loadListPage(cityId: string, scope: BodyScope, requestedPage: number, pageSize: number) {
    const total = await countCouncilMeetingsCached(cityId, { scope });
    const page = clampPage(requestedPage, total, pageSize);
    const rows = total > 0 ? await getCouncilMeetingsPreviewCached(cityId, { scope, page, pageSize }) : [];
    return { rows, total, page };
}

/** One page of the meetings whose ids the search found. */
async function loadSearchPage(cityId: string, ids: string[], requestedPage: number, pageSize: number) {
    const page = clampPage(requestedPage, ids.length, pageSize);
    const pageIds = pageSlice(ids, page, pageSize);
    const rows = pageIds.length > 0 ? await getCouncilMeetingPreviewsByIds(cityId, pageIds) : [];
    return { rows, total: ids.length, page };
}

/**
 * The meetings tab. It reads the view from the URL and loads only the page on
 * screen and the total, so every meeting of the city is reachable through the
 * pages and the payload does not grow with the archive.
 */
export default async function MeetingsPage(
    props: {
        params: Promise<{ cityId: string; locale: string }>;
        searchParams: Promise<Record<string, string | string[] | undefined>>;
    }
) {
    const [{ cityId, locale }, searchParams] = await Promise.all([props.params, props.searchParams]);

    const [city, publicBodies, allBodies, unreleased, manages, tCommon] = await Promise.all([
        getCityCached(cityId),
        // The picker's own source. Deriving it from the listed rows hid every
        // body whose last meeting fell outside them.
        getAdministrativeBodiesWithPublicMeetingsCached(cityId),
        // Every body, unreleased-only ones included, for the type-to-ids filter.
        getPublicAdministrativeBodiesForCityCached(cityId),
        // Every role sees the drafts of its scope.
        getUnreleasedScope(cityId),
        // Only a holder of meeting.manage adds a meeting: in every body for a
        // city scope, in the own bodies for a body scope.
        heldScope('meeting.manage', cityId),
        getTranslations({ locale, namespace: 'Common' }),
    ]);
    const seesDrafts = unreleased.all || unreleased.bodyIds.length > 0;
    // The picker offers the bodies with a released meeting. The bodies the
    // editor administers join it, every body for a city admin and their own
    // for a body admin: the drafts of a body with no released meeting yet
    // would otherwise hide behind the default chip with no chip to reach them.
    const editorBodies = !seesDrafts
        ? []
        : allBodies.filter(body => unreleased.all || unreleased.bodyIds.includes(body.id));
    const everyBody = [...publicBodies, ...editorBodies.filter(body => !publicBodies.some(known => known.id === body.id))];

    if (!city) {
        notFound();
    }

    // A city admin keeps the primary tier and the checkbox.
    const secondaryAvailable = everyBody.some(isSecondaryBody);
    const tier = tabTier({
        requested: readTier(searchParams.tier),
        secondaryAvailable,
        administersSecondary: !unreleased.all && editorBodies.some(isSecondaryBody),
        primaryEmpty: city._count.councilMeetings === 0,
    });
    const showSecondary = tier !== 'primary';
    const onShow = <T extends { tier: BodyTier }>(body: T) => tier === 'all' || body.tier === tier;
    const administrativeBodies = everyBody.filter(onShow);

    const pageSize = DEFAULT_MEETING_PAGE_SIZE;
    const view = parseCollectionParams(toURLSearchParams(searchParams), meetingsTabFilters(administrativeBodies, city, tCommon, { widened: showSecondary }));
    // A type chip names the bodies of the tiers on show: an unticked tab must
    // not reach a secondary body through the chip of its type.
    const bodyFilter = meetingBodyFilter(view, allBodies.filter(onShow));
    const scope: BodyScope | null = bodyFilter && { tier, ...bodyFilter };
    const matchingIds = scope && view.query.trim()
        ? await findMeetingIdsMatching(cityId, view.query, { scope, unreleased }, locale, city.timezone)
        : null;

    const { rows, total, page } = !scope
        ? { rows: [], total: 0, page: 1 }
        : matchingIds
            ? await loadSearchPage(cityId, matchingIds, view.page, pageSize)
            : await loadListPage(cityId, scope, view.page, pageSize);

    return (
        <CityMeetings
            rows={rows}
            total={total}
            page={page}
            pageSize={pageSize}
            cityId={cityId}
            realm={city.realm}
            authorityType={city.authorityType}
            timezone={city.timezone}
            canEdit={manages.all || manages.bodyIds.length > 0}
            editableBodyIds={manages.all ? undefined : manages.bodyIds}
            administrativeBodies={administrativeBodies}
            secondaryTier={{ available: secondaryAvailable, shown: showSecondary }}
            now={new Date()}
        />
    );
}
