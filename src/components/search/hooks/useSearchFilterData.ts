import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { format, subMonths } from "date-fns";
import { AdministrativeBodyType, AuthorityType, BodyTier, City, Party } from "@prisma/client";
import type { PublicAdministrativeBody } from "@/lib/db/types";
import { DateRange } from "react-day-picker";

import { getCitiesForRequestRealm } from "@/lib/db/cities";
import { getPartiesForCity } from "@/lib/db/parties";
import { getAdministrativeBodiesWithPublicMeetings } from "@/lib/actions/administrativeBodies";
import { getPerson, listPeopleOfCity, PersonWithRelations } from "@/lib/db/people";
import { getLocalizedName, getLocalizedShortName } from "@/lib/formatters/name";
import { getDateFnsLocale, getIntlLocale } from "@/lib/formatters/time";
import { useTopics } from "@/hooks/useTopics";
import { getPartyFromRoles } from "@/lib/utils";
import { ADMIN_BODY_TYPE_ORDER, getBodyTypeLabel, toAdministrativeBodyType } from "@/lib/utils/administrativeBodies";
import { AUTHORITY_TYPES, authorityKey, isRegion, toAuthorityType } from "@/lib/utils/authority";
import {
    formatFilterDate,
    parseFilterDate,
    type FilterPatch,
    type SearchFilterParams,
} from "../searchFilterTypes";

/** Administrative bodies of one type, under that type's display label. */
export type AdminBodyGroup = {
    type: AdministrativeBodyType;
    typeLabel: string;
    /** The tier, so that a pick of every body of the type can widen to it (#829). */
    bodies: { value: string; label: string; tier: BodyTier }[];
};

/** The cities of one kind of authority. */
export type CityGroup = {
    authorityType: AuthorityType;
    /** The heading and the "all of this kind" row. Absent when the realm's list holds one kind only. */
    heading?: string;
    allLabel?: string;
    cities: { id: string; label: string }[];
};

export const DATE_PRESET_MONTHS = [3, 6, 12] as const;

/** The filters that belong to one city. A change of the city, or of the kind of authority, clears them. */
const CITY_SCOPED_RESET = {
    partyId: undefined,
    personId: undefined,
    adminBodyType: undefined,
    adminBodyId: undefined,
    tier: undefined,
} satisfies FilterPatch;

/** Everything `useSearchFilterData` hands to the two filter surfaces. */
export type SearchFilterData = ReturnType<typeof useSearchFilterData>;

/**
 * All the data-fetching and derived state behind the /search filters — city, administrative
 * body, party, person, topic and date range — shared by the desktop pill row (SearchFilters)
 * and the mobile full-screen panel (SearchFilterSections), which only differ in how they
 * present this same state.
 *
 * Called ONCE, by SearchPage, and passed to both surfaces as a prop. Both are mounted at the
 * same time — the desktop bar is hidden with CSS rather than unmounted — so a hook instance
 * per surface would fetch every city, party, administrative body, person and topic twice.
 */
export function useSearchFilterData(filters: SearchFilterParams, setFilters: (patch: FilterPatch) => void) {
    const tCommon = useTranslations("Common");
    const tFilters = useTranslations("search.filters");
    const locale = useLocale();

    const [cities, setCities] = useState<City[]>([]);
    const [parties, setParties] = useState<Party[]>([]);
    const [adminBodies, setAdminBodies] = useState<PublicAdministrativeBody[]>([]);
    const [people, setPeople] = useState<PersonWithRelations[]>([]);
    const [person, setPerson] = useState<PersonWithRelations | null>(null);
    const { topics, isLoading: topicsLoading, error: topicsError } = useTopics();

    // The realm's own municipalities only: the city pill must offer what the
    // search can actually return, and search results are capped to the realm the
    // request arrived on. The realm is resolved on the server from the request
    // Host, so the list cannot be widened from here.
    useEffect(() => {
        let live = true;
        getCitiesForRequestRealm()
            .then(result => { if (live) setCities(result); })
            .catch(error => console.error("Error fetching cities:", error));
        return () => { live = false; };
    }, []);

    // Parties, administrative bodies and people are city-scoped, so they reload
    // whenever the city changes and empty out when it is cleared.
    //
    // The lists are emptied up front on every change, not only when the city is
    // cleared. Holding the previous city's data until the new response lands
    // left the Party and Person pills offering members of a municipality the
    // City pill no longer named, and picking one wrote a party of the wrong city
    // into the URL. An empty list for the length of one round trip is the honest
    // state; `live` then discards a response whose city is already stale, so two
    // quick changes cannot land in reverse order.
    useEffect(() => {
        setParties([]);
        setAdminBodies([]);
        setPeople([]);
        if (!filters.cityId) return;
        let live = true;
        const cityId = filters.cityId;
        getPartiesForCity(cityId)
            .then(result => { if (live) setParties(result); })
            .catch(error => console.error("Error fetching parties:", error));
        getAdministrativeBodiesWithPublicMeetings(cityId)
            .then(result => { if (live) setAdminBodies(result); })
            .catch(error => console.error("Error fetching administrative bodies:", error));
        listPeopleOfCity(cityId)
            .then(result => { if (live) setPeople(result); })
            .catch(error => console.error("Error fetching people:", error));
        return () => { live = false; };
    }, [filters.cityId]);

    // A person page deep link (`/search?personId=`) can arrive before the city it
    // implies is in the URL, so the pill has no `people` list to read the name
    // from yet. Fetched on its own to keep the pill labelled meanwhile.
    //
    // Cleared up front rather than left in place while the new person loads:
    // this is the fallback the pill label reads, so holding the previous
    // person's record would label the pill with the person the user just
    // navigated away from.
    useEffect(() => {
        setPerson(null);
        if (!filters.personId) return;
        let live = true;
        getPerson(filters.personId)
            .then(result => { if (live) setPerson(result); })
            .catch(error => console.error("Error fetching person:", error));
        return () => { live = false; };
    }, [filters.personId]);

    const selectedTopicIds = useMemo(
        () => (filters.topicIds ? filters.topicIds.split(",").filter(Boolean) : []),
        [filters.topicIds]
    );
    const selectedTopics = useMemo(
        () => topics.filter(topic => selectedTopicIds.includes(topic.id)),
        [topics, selectedTopicIds]
    );

    const selectedCity = cities.find(c => c.id === filters.cityId) ?? null;
    // The bodies load for a picked city only, so the kind of that city words
    // their types: «Περιφερειακό Συμβούλιο» for a region.
    const selectedCityKind = selectedCity?.authorityType ?? 'municipality';

    // A region has the name of an area that holds municipalities of the list
    // ("Αττική" beside "Αθήνα"), so a list with both kinds names the kind of
    // each row in a heading, and offers every authority of one kind as a row.
    // A realm with no public region keeps the plain list.
    const hasRegions = cities.some(isRegion);
    const cityGroups = useMemo<CityGroup[]>(() => {
        const kinds = AUTHORITY_TYPES.filter(authorityType => cities.some(city => city.authorityType === authorityType));
        const mixed = kinds.length > 1;
        return kinds.map(authorityType => ({
            authorityType,
            heading: mixed ? tFilters(authorityKey('cityGroup', { authorityType })) : undefined,
            allLabel: mixed ? tFilters(authorityKey('allOfKind', { authorityType })) : undefined,
            cities: cities
                .filter(city => city.authorityType === authorityType)
                .map(city => ({ id: city.id, label: getLocalizedName(city, locale) })),
        }));
    }, [cities, tFilters, locale]);

    // A picked city wins over the kind: the search then sends the city alone.
    const selectedAuthorityType = filters.cityId ? undefined : toAuthorityType(filters.authorityType);
    const cityLabel = selectedCity
        ? getLocalizedName(selectedCity, locale)
        : selectedAuthorityType
            ? tFilters(authorityKey('allOfKind', { authorityType: selectedAuthorityType }))
            : null;
    const cityFieldLabel = hasRegions ? tFilters("authority") : tFilters("city");
    const cityFieldPlaceholder = hasRegions ? tFilters("authorityPlaceholder") : tFilters("cityPlaceholder");
    const selectedParty = parties.find(p => p.id === filters.partyId) ?? null;
    const selectedAdminBody = adminBodies.find(b => b.id === filters.adminBodyId) ?? null;

    // Members of the selected party, by their currently active role. Unfiltered
    // when no party is chosen — the pill then offers the whole city.
    const availablePeople = useMemo(() => {
        if (!filters.partyId) return people;
        return people.filter(p => getPartyFromRoles(p.roles)?.id === filters.partyId);
    }, [people, filters.partyId]);

    // Prefer the city list, fall back to the separately fetched person so a deep
    // link is labelled before the city list arrives.
    const selectedPerson = people.find(p => p.id === filters.personId) ?? person;
    const personLabel = filters.personId && selectedPerson
        ? getLocalizedShortName(selectedPerson, locale)
        : filters.personId
            ? "…"
            : null;

    // Body names go through getLocalizedName, like every other name on the page
    // — SubjectRow renders the same body that way, so a raw `.name` here would
    // put two different names for one body on one screen. The sort collates
    // under the active locale for the same reason.
    const bodyGroups = useMemo<AdminBodyGroup[]>(() => {
        const present = new Set(adminBodies.map(b => b.type));
        const collator = new Intl.Collator(getIntlLocale(locale));
        return ADMIN_BODY_TYPE_ORDER.filter(type => present.has(type)).map(type => ({
            type,
            typeLabel: getBodyTypeLabel(type, { authorityType: selectedCityKind }, tCommon),
            bodies: adminBodies
                .filter(b => b.type === type)
                .map(b => ({ value: b.id, label: getLocalizedName(b, locale), tier: b.tier }))
                .sort((a, b) => collator.compare(a.label, b.label)),
        }));
    }, [adminBodies, selectedCityKind, tCommon, locale]);

    const selectedBodyType = toAdministrativeBodyType(filters.adminBodyType);
    const adminBodyLabel = selectedAdminBody
        ? getLocalizedName(selectedAdminBody, locale)
        : selectedBodyType
            ? getBodyTypeLabel(selectedBodyType, { authorityType: selectedCityKind }, tCommon)
            : null;

    const dateRange = useMemo<DateRange | undefined>(() => {
        const from = parseFilterDate(filters.dateFrom);
        if (!from) return undefined;
        return { from, to: parseFilterDate(filters.dateTo) };
    }, [filters.dateFrom, filters.dateTo]);

    // Which preset (if any) the current range matches, so its button can show
    // as selected instead of leaving every preset looking equally inert.
    const activePresetMonths = useMemo(() => {
        if (!dateRange?.from || !dateRange?.to) return null;
        const now = Date.now();
        const DAY_MS = 24 * 60 * 60 * 1000;
        if (Math.abs(dateRange.to.getTime() - now) > DAY_MS) return null;
        return DATE_PRESET_MONTHS.find(
            months => Math.abs(dateRange.from!.getTime() - subMonths(new Date(), months).getTime()) < DAY_MS
        ) ?? null;
    }, [dateRange]);

    // Abbreviated month rather than formatDate's `dateStyle: 'long'`: the pill is
    // ~13rem wide and has to hold two of these plus a dash. The locale comes from
    // getDateFnsLocale (src/lib/formatters/time.ts) — hardcoding the Greek locale
    // here printed Greek month names on the English and French sites.
    const dateFnsLocale = useMemo(() => getDateFnsLocale(locale), [locale]);
    const dateLabel = useMemo(() => {
        if (!dateRange?.from) return null;
        // A range that matches a preset reads as the preset, not as two dates —
        // "last 3 months" is what the user picked and is far shorter.
        if (activePresetMonths) return tFilters("dateLastMonths", { count: activePresetMonths });
        const from = format(dateRange.from, "d MMM yyyy", { locale: dateFnsLocale });
        if (!dateRange.to) return from;
        return `${from} – ${format(dateRange.to, "d MMM yyyy", { locale: dateFnsLocale })}`;
    }, [dateRange, activePresetMonths, tFilters, dateFnsLocale]);

    // A city and a kind of authority are two answers to one question, so
    // each replaces the other.
    const onCityChange = useCallback((cityId: string) => {
        setFilters({ cityId, authorityType: undefined, ...CITY_SCOPED_RESET });
    }, [setFilters]);

    const onAuthorityTypeChange = useCallback((authorityType: AuthorityType) => {
        setFilters({ cityId: undefined, authorityType, ...CITY_SCOPED_RESET });
    }, [setFilters]);

    // The clear control removes what the field shows. A city can come from
    // the words of the query while the URL holds a kind that the reader
    // picked: the clear then removes the city and the field shows the kind.
    const hasCity = Boolean(filters.cityId);
    const onCityClear = useCallback(() => {
        setFilters(hasCity ? { cityId: undefined, ...CITY_SCOPED_RESET } : { authorityType: undefined });
    }, [setFilters, hasCity]);

    const applyDateRange = useCallback((range: DateRange | undefined) => {
        setFilters({
            dateFrom: range?.from ? formatFilterDate(range.from) : undefined,
            dateTo: range?.to ? formatFilterDate(range.to) : undefined,
        });
    }, [setFilters]);

    const clearAll = useCallback(() => {
        setFilters({
            cityId: undefined,
            authorityType: undefined,
            ...CITY_SCOPED_RESET,
            topicIds: undefined,
            dateFrom: undefined,
            dateTo: undefined,
        });
    }, [setFilters]);

    return {
        locale,
        cities,
        parties,
        adminBodies,
        people,
        topics,
        topicsLoading,
        topicsError,
        selectedTopicIds,
        selectedTopics,
        selectedCity,
        cityGroups,
        selectedAuthorityType,
        cityLabel,
        cityFieldLabel,
        cityFieldPlaceholder,
        selectedParty,
        selectedAdminBody,
        availablePeople,
        personLabel,
        bodyGroups,
        adminBodyLabel,
        dateRange,
        activePresetMonths,
        dateLabel,
        onCityChange,
        onCityClear,
        onAuthorityTypeChange,
        applyDateRange,
        clearAll,
    };
}
