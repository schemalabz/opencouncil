'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LngLatBounds, type Map as MapboxMap } from 'mapbox-gl';
import { useSession } from 'next-auth/react';
import { useMediaQuery } from '@/hooks/use-media-query';
import { useTopics } from '@/hooks/useTopics';
import Map from '@/components/map/map';
import { useMapFeatures } from './hooks/useMapFeatures';
import { useMapActions } from './hooks/useMapActions';
import { useFilteredSubjects } from './hooks/useFilteredSubjects';
import { useLandingData, type LandingInitialData } from './hooks/useLandingData';
import { applyDerivedFilters, useCommittedSearch } from './hooks/useCommittedSearch';
import { useNotifyPrompt } from './hooks/useNotifyPrompt';
import { useSubjectSelection } from './hooks/useSubjectSelection';
import {
    useGeneralCityMarkers,
    useMunicipalitiesViewMarkers,
    useMunicipalityCountMarkers,
    useSubjectMarkers,
} from './hooks/useMapMarkers';
import { useMapPopups } from './hooks/useMapPopups';
import { useSubjectMapState } from '@/components/map/subjects/useSubjectMapState';
import { captureLanding, captureLandingAction, setLandingContext } from '@/lib/landing/analytics';
import {
    aggregateMunicipalityCounts,
    detectMunicipalityQuery,
    type ClickedMunicipality,
    type LandingMapCity,
    type LandingPetitionedCity,
    type MunicipalityInterest,
} from '@/lib/landing/landingData';
import {
    DEFAULT_RANGE,
    EMPTY_FILTERS,
    MUNICIPALITY_COUNT_MAX_ZOOM,
    MUNICIPALITY_FOCUS_FALLBACK_ZOOM,
    layoutView,
    viewAuthorityKinds,
    flyToMunicipality,
    parseInitialUrlState,
    type DateRangeKey,
    type DisplayedMunicipality,
    type InfoSurface,
    type LandingView,
    type LayoutProps,
    type MapFilters,
} from '@/lib/landing/landingCore';
import { markInfoHintSeen, readInfoHintSeen, readSavedView, writeSavedView } from '@/lib/landing/savedView';
import { barAuthority, isAuthorityOfKinds } from '@/lib/landing/viewportMunicipality';
import { calculateGeometryBounds, isInSupportedMunicipality } from '@/lib/geo';
import { keepUtmParams } from '@/lib/utils/utmParams';
import { useRouter } from '@/i18n/routing';
import { hasExplainPage } from '@/lib/explain/availability';
import { isRegion } from '@/lib/utils/authority';
import type { Realm } from '@prisma/client';
import { NotifyPrompt } from './NotifyPrompt';
import { DesktopLayout } from './DesktopLayout';
import { MobileLayout } from './MobileLayout';

const NO_PETITIONED_CITIES: LandingPetitionedCity[] = [];

/**
 * The consolidated landing redesign (issue #208). Desktop (≥ lg): split-screen map + tabbed
 * side panel; mobile: immersive map-first layout. Only one <Map> is mounted at a time.
 *
 * Initial data is server-resolved in page.tsx (realm-scoped) and passed as typed props, so the
 * map renders real data on first paint. Only filter/geocode/cities-at lookups stay client-side.
 */
export type LandingV2Props = {
    /** the request's realm, resolved server-side — gates the /explain entry points */
    realm: Realm;
    /** realm-resolved initial map framing — server passes getRealmDefaultMapView(realm) */
    defaultView: { center: [number, number]; zoom: number };
    /** server-loaded initial data (see page.tsx / the db-layer finders) */
    initial: LandingInitialData;
};

export function LandingV2({ realm, defaultView, initial }: LandingV2Props) {
    const explainAvailable = hasExplainPage(realm);
    // Where the map opens. A view the visitor themselves left is better evidence of what they want
    // than the realm's generic framing, so it wins over `defaultView`.
    const [initialView] = useState(() => {
        // A `?subject=` link owns the camera — it flies to the subject on mount, so restoring a
        // saved view first would only add a detour on the way.
        if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('subject')) {
            return defaultView;
        }
        const saved = readSavedView();
        // Only restore a view over a δήμος we actually cover.
        if (!saved || !isInSupportedMunicipality(saved.center, initial.mapCities)) return defaultView;
        return saved;
    });
    // Selected topic ids — empty means "all".
    const [cats, setCats] = useState<string[]>([]);
    // Which panel/list is showing. The map is unaffected — it always shows subject pins; the Δήμοι
    // tab picks a δήμος to filter them by. Desktop has no 'home' (iteration 1); mobile keeps it
    // (restored on mount in the URL-init effect).
    const [view, setView] = useState<LandingView>('subjects');
    // The "?" info drawer — an overlay explaining the map, independent of `view` (map markers stay).
    const [infoOpen, setInfoOpen] = useState(false);
    // Whether the "?" guide has ever been opened (localStorage). Starts true (no hint) so the
    // server and first client render agree; the mount effect flips it for new visitors.
    const [infoHintSeen, setInfoHintSeen] = useState(true);
    useEffect(() => {
        setInfoHintSeen(readInfoHintSeen());
    }, []);
    // Mobile: the OpenCouncil badge shows a card preview (like a subject), not a tooltip.
    const [explainOpen, setExplainOpen] = useState(false);

    // The municipality the visitor seems interested in (filter, clicked subject, or "δήμος X"
    // search) → drives the delayed notification prompt.
    const { status: sessionStatus } = useSession();
    const [interested, setInterested] = useState<MunicipalityInterest | null>(null);

    // Default to desktop during SSR (matches=false until mounted) so desktop has no layout
    // flash; mobile flips in after hydration.
    const isMobile = useMediaQuery('(max-width: 1023px)');

    // On breakpoint cross, remap any stray 'home' (mobile-only leftover) to 'subjects' for
    // desktop; mobile keeps it. First run skipped — parseInitialUrlState already picked the view.
    const layoutSyncedRef = useRef(false);
    useEffect(() => {
        if (!layoutSyncedRef.current) {
            layoutSyncedRef.current = true;
            return;
        }
        setView((v) => (isMobile ? v : v === 'home' ? 'subjects' : v));
    }, [isMobile]);

    // Keep the analytics context in sync so every landing_* event carries device + view.
    useEffect(() => {
        setLandingContext({ device: isMobile ? 'mobile' : 'desktop', view });
    }, [isMobile, view]);

    // Subject pins are HTML markers added onto this (to carry the topic's lucide icon); the zoom
    // buttons drive it directly.
    const [mapInstance, setMapInstance] = useState<MapboxMap | null>(null);
    const handleMapReady = useCallback((m: MapboxMap) => setMapInstance(m), []);

    // Map camera actions and the state they own (geo dot, address point, fly-to, basemap, camera).
    const {
        geo,
        addressPoint,
        setAddressPoint,
        flyTo,
        setFlyTo,
        mapStyle,
        satellite,
        cameraRef,
        toggleMapStyle,
        locate,
        geoError,
        dismissGeoError,
        locateAddress,
        zoomIn,
        zoomOut,
        showExplainLocation,
    } = useMapActions({ mapInstance, isMobile, defaultView: initialView });

    // Selection, strip preview, viewport and the open cluster box — plus the moveend capture that
    // feeds them. Shared with the city pages' map tab (see useSubjectMapState).
    const {
        selectedId,
        setSelectedId,
        previewId,
        setPreviewId,
        mapView,
        mapZoom,
        coLocated,
        setCoLocated,
        generalBox,
        setGeneralBox,
        viewAuthorities,
        suppressViewCaptureRef,
        pendingCoLocatedRef,
        pendingGeneralRef,
        previewSubject: previewSubjectObject,
    } = useSubjectMapState({
        mapInstance,
        initialZoom: initialView.zoom,
        municipalities: initial.mapCities,
        // A clicked δήμος stays in the bar only until the user pans or zooms. Then the viewport
        // rule applies again, so the bar always matches the current view.
        onUserNavigate: () => setClickedCoveredCity(null),
    });

    // ---- real data ----
    const { topics } = useTopics();
    // Per-city boundary geometry, fetched lazily on municipality filter, cached by id (shades the
    // selected δήμος blue-gray).
    const [cityGeometries, setCityGeometries] = useState<Record<string, GeoJSON.Geometry>>({});
    // An out-of-network municipality the user clicked on the map — shaded orange.
    const [clickedMunicipality, setClickedMunicipality] = useState<ClickedMunicipality | null>(null);
    // A covered δήμος the user clicked on the map (inside its boundary, not on a marker). The page
    // bar shows it at any zoom, until the next pan/zoom or a click elsewhere. `barPulse` counts
    // those clicks, so the bar plays its animation once per click, also when it already shows that
    // δήμος.
    const [clickedCoveredCity, setClickedCoveredCity] = useState<LandingMapCity | null>(null);
    const [barPulse, setBarPulse] = useState(0);

    const [range, setRange] = useState<DateRangeKey>(DEFAULT_RANGE);
    const [filters, setFilters] = useState<MapFilters>(EMPTY_FILTERS);
    const [query, setQuery] = useState('');

    // A committed search replaces the map's own subjects with its results, so
    // the pins, the list and the counts all describe the search rather than the
    // last three months with the search filtered out of it.
    const {
        committed: committedSearch,
        pending: searchPending,
        failed: searchFailed,
        commit: commitSearch,
        clear: clearCommittedSearch,
        retry: retrySearch,
    } = useCommittedSearch({
        cats,
        range,
        filters,
        onDerivedFilters: useCallback(
            (derived) => setFilters((prev) => applyDerivedFilters(prev, derived)),
            [],
        ),
    });

    const { cities, upcoming, subjectCountByCity, mapCities, petitionedCities, petitionedBelowThreshold, mapSubjects, generalRows, loading } = useLandingData({
        range,
        filters,
        initial,
    });
    const activeMapSubjects = committedSearch ? committedSearch.located : mapSubjects;
    const activeGeneralRows = committedSearch ? committedSearch.general : generalRows;

    // ---- URL state sync ----
    // A subject id restored from the URL, pending a map fly-to once the data + map are ready.
    const restoreSubjectRef = useRef<string | null>(null);
    // Restore selection + filters from the URL on first mount (client-only, to avoid a hydration
    // mismatch).
    useEffect(() => {
        const init = parseInitialUrlState(window.location.search);
        setSelectedId(init.selectedId);
        if (init.selectedId) restoreSubjectRef.current = init.selectedId;
        setView(init.view);
        setInfoOpen(init.infoOpen);
        setCats(init.cats);
        setQuery(init.search || init.query);
        setRange(init.range);
        setFilters(init.filters);
        // A shared link carries the search, not its results — re-run it so the
        // map shows what the sender saw. Under the filters the link carried:
        // the state set two lines up is not readable until the next render.
        if (init.search) commitSearch(init.search, { cats: init.cats, range: init.range, filters: init.filters });
        setLandingContext({ view: init.view });
        captureLanding('viewed', {
            view: init.view,
            range: init.range,
            has_query: !!init.query.trim(),
            has_filters:
                init.cats.length > 0 ||
                init.filters.cityIds.length > 0 ||
                init.filters.bodyTypes.length > 0 ||
                init.filters.tier !== null ||
                init.filters.dateFrom != null ||
                init.filters.dateTo != null ||
                init.filters.minDuration != null,
            deep_linked_subject: !!init.selectedId,
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Reflect selection + filters in the URL (no navigation, so it's shareable and survives a
    // reload). First run skipped — the URL is the source then.
    const urlWroteOnceRef = useRef(false);
    useEffect(() => {
        if (!urlWroteOnceRef.current) {
            urlWroteOnceRef.current = true;
            return;
        }
        const p = new URLSearchParams();
        // The help drawer is encoded as view=help (over the subjects map); otherwise the real view.
        if (infoOpen) p.set('view', 'help');
        else if (view !== 'subjects') p.set('view', view);
        if (selectedId) p.set('subject', selectedId);
        if (cats.length) p.set('cat', cats.join(','));
        // `q` is only what is being typed. Once it has been committed it travels
        // as `search`, so a link does not carry the same string twice.
        if (query.trim() && query.trim() !== committedSearch?.query) p.set('q', query.trim());
        if (committedSearch) p.set('search', committedSearch.query);
        if (range !== DEFAULT_RANGE) p.set('range', range);
        if (filters.cityIds.length) p.set('city', filters.cityIds[0]);
        if (filters.bodyTypes.length) p.set('body', filters.bodyTypes.join(','));
        if (filters.tier) p.set('tier', filters.tier);
        if (filters.dateFrom) p.set('from', filters.dateFrom);
        if (filters.dateTo) p.set('to', filters.dateTo);
        const qs = p.toString();
        const href = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
        window.history.replaceState(null, '', keepUtmParams(href, window.location.search));
    }, [view, infoOpen, selectedId, cats, query, range, filters, committedSearch]);

    // All derived subject views (see useFilteredSubjects).
    const {
        allSubjects,
        visibleSubjects,
        generalCities,
        visibleGeneralCities,
        ordered,
        orderedAll,
        allGeneralSubjects,
        visibleGeneralSubjects,
        listSubjects,
        outsideViewCount,
        findSubject,
        selectedSubject,
    } = useFilteredSubjects({
        mapSubjects: activeMapSubjects,
        generalRows: activeGeneralRows,
        cats,
        filters,
        addressPoint,
        mapView,
        mapZoom,
        selectedId,
        previewId,
        relevanceOrder: committedSearch?.order ?? null,
    });

    // Total subjects per δήμος (located + non-located), from the same filtered sets the list uses.
    const municipalityCounts = useMemo(
        () => aggregateMunicipalityCounts(visibleSubjects, visibleGeneralCities, mapCities),
        [visibleSubjects, visibleGeneralCities, mapCities],
    );
    // Zoomed out, the map shows the per-δήμος count numbers instead of individual subject pins; past
    // MUNICIPALITY_COUNT_MAX_ZOOM the subjects (pins/dots) take over.
    const showMunicipalityCounts = mapZoom <= MUNICIPALITY_COUNT_MAX_ZOOM;
    // The view that the layout shows. It differs from `view` when the layout has no such tab.
    const hasRegions = useMemo(() => cities.some(isRegion), [cities]);
    const shownView = layoutView(view, { isMobile, hasRegions });
    // The Δήμοι view swaps the map to plain municipality bubbles (+ the petition layer) at every
    // zoom — the subject layers below all yield to it.
    const municipalitiesView = shownView === 'municipalities';
    // The Περιφέρειες view does the same with the regions only, and without the petition layer.
    const regionsView = shownView === 'regions';
    // …unless a city filter is active: picking a δήμος (card or logo bubble) means "show me this
    // δήμος", and the answer is its subjects — so the map hands back to the subject layers (the
    // count donuts included, if zoomed far out) instead of drawing one bubble in an empty
    // boundary. Clearing the filter returns the bubble map. The tab itself stays on Δήμοι.
    const municipalitiesMapMode = municipalitiesView && filters.cityIds.length === 0;
    const regionsMapMode = regionsView && filters.cityIds.length === 0;
    const authoritiesMapMode = municipalitiesMapMode || regionsMapMode;
    // The authorities of the view: their bubbles and their outlines.
    const viewKinds = viewAuthorityKinds(view, { isMobile, hasRegions });
    const viewCities = useMemo(
        () => (viewKinds === 'all' ? mapCities : mapCities.filter((city) => isAuthorityOfKinds(viewKinds, city))),
        [mapCities, viewKinds],
    );
    const viewMarkerPetitioned = regionsView ? NO_PETITIONED_CITIES : petitionedCities;

    const { selectSubject, clearSelection, onToggleCat, clearCats } = useSubjectSelection({
        mapInstance,
        isMobile,
        cities,
        findSubject,
        setSelectedId,
        setCats,
        setFlyTo,
        setInterested,
    });

    // Selecting a subject (map pin, search) closes the info drawer so its preview is visible, and
    // drops any strip-preview outline (the selected pin's own highlight takes over).
    useEffect(() => {
        if (selectedId) {
            setInfoOpen(false);
            setPreviewId(null);
        }
    }, [selectedId]);

    // Interest also follows the municipality filter (last selected) and "δήμος X" searches.
    useEffect(() => {
        if (!filters.cityIds.length) return;
        const id = filters.cityIds[filters.cityIds.length - 1];
        const city = cities.find((c) => c.id === id);
        if (city) setInterested({ kind: 'known', cityId: city.id, name: city.name, nameMunicipality: city.name_municipality });
    }, [filters.cityIds, cities]);
    useEffect(() => {
        const match = detectMunicipalityQuery(query, cities);
        if (match) setInterested(match);
    }, [query, cities]);
    // Emptying the box ends whatever the text had turned into. Both a geocoded
    // address and a committed search keep their text, so the box reading empty
    // while the map still shows their results would leave no way back.
    //
    // The first run is skipped, as in the URL-writing effect above: the box is
    // empty until the restore effect fills it, and clearing here would cancel
    // the search that same effect just committed from a shared link.
    const emptyBoxRanOnceRef = useRef(false);
    useEffect(() => {
        if (!emptyBoxRanOnceRef.current) {
            emptyBoxRanOnceRef.current = true;
            return;
        }
        if (query.trim()) return;
        setAddressPoint(null);
        clearCommittedSearch();
    }, [query, setAddressPoint, clearCommittedSearch]);

    // The municipality chosen in the filters (single-select) — drives the blue-gray overlay.
    const filterCityId = filters.cityIds[filters.cityIds.length - 1] ?? null;
    // The δήμος shown in the page bar. An active city filter has priority: the visitor chose it,
    // and the map shows its subjects wherever the camera is. Next comes a δήμος the visitor clicked
    // on the map, at any zoom. Otherwise it is the covered δήμος the view is looking at, or the
    // covered region when the view is on no covered δήμος, which the map resolves on every move.
    // A view of one kind names that kind only (see barAuthority), so the Περιφέρειες view names
    // the region also after a click on a δήμος.
    const displayedMunicipality = useMemo<DisplayedMunicipality | null>(() => {
        if (filterCityId) {
            const mapCity = mapCities.find((c) => c.id === filterCityId);
            if (mapCity) return mapCity;
            // A listed δήμος without a boundary is not on the map's city list — still a page to open.
            const listed = cities.find((c) => c.id === filterCityId);
            return listed
                ? {
                      id: listed.id,
                      name: listed.name,
                      nameMunicipality: listed.name_municipality,
                      logoImage: listed.logoImage,
                      authorityType: listed.authorityType,
                  }
                : null;
        }
        if (clickedCoveredCity && viewKinds !== 'regions') return clickedCoveredCity;
        return barAuthority(viewAuthorities, viewKinds);
    }, [filterCityId, mapCities, cities, clickedCoveredCity, viewAuthorities, viewKinds]);
    // Lazily fetch its boundary geometry the first time it's selected, then cache it.
    useEffect(() => {
        if (!filterCityId || cityGeometries[filterCityId]) return;
        let cancelled = false;
        fetch(`/api/cities/${filterCityId}`)
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null)
            .then((city: { geometry?: GeoJSON.Geometry } | null) => {
                if (!cancelled && city?.geometry) {
                    setCityGeometries((prev) => ({ ...prev, [filterCityId]: city.geometry! }));
                }
            });
        return () => {
            cancelled = true;
        };
    }, [filterCityId, cityGeometries]);

    // Bring the filtered municipality into view once its geometry is available (desktop shifts
    // it right of the floating list, like a subject focus).
    useEffect(() => {
        if (!filterCityId) return;
        const geom = cityGeometries[filterCityId];
        if (!geom) return;
        // floor the zoom past the count threshold so a large δήμος shows its subjects, not a count
        // bubble — the same floor the donut-click path uses (out-of-network clicks pass no floor).
        // A region gets no floor: the floor shows a part of a region only, and the reader asked to
        // see the region. The fit shows its whole outline, also when that zoom shows count bubbles.
        const minZoom = isRegion(mapCities.find((c) => c.id === filterCityId)) ? undefined : MUNICIPALITY_COUNT_MAX_ZOOM + 1;
        if (mapInstance) flyToMunicipality(mapInstance, geom, isMobile, minZoom);
        else setFlyTo(geom);
        // fit when the filter or its geometry changes — not on map remount (basemap toggle)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [filterCityId, cityGeometries]);

    // Delayed one-time "enable notifications" prompt for interested, not-logged-in visitors.
    const { showNotifyPrompt, nextMeeting: interestNextMeeting, onClose: onCloseNotify, onOptOut: optOutNotify } =
        useNotifyPrompt({ interested, upcoming, sessionStatus });

    // The map's feature layer (OC outlines, filter overlay, clicked-municipality shade, geo/address
    // dots). Subject pins are HTML markers (see the effect below).
    const features = useMapFeatures({
        geo,
        addressPoint,
        filterCityId,
        cityGeometries,
        clickedMunicipality,
        outlineCities: viewCities,
        strongRegionOutlines: regionsView,
        petitionedCities,
        showPetitioned: municipalitiesMapMode,
    });

    // A ref keeps the latest selectSubject for the deep-link effect without re-firing it.
    const router = useRouter();
    const selectSubjectRef = useRef(selectSubject);
    selectSubjectRef.current = selectSubject;
    // Closes the OpenCouncil badge popup — set by useMapPopups, read by the general-city markers.
    const closeExplainPopupRef = useRef<(() => void) | null>(null);

    // Deep link (?subject=…): once the map is ready and the subject is loaded, run the normal
    // selection (pans/zooms + scrolls into the list). Runs once — the ref is cleared after.
    useEffect(() => {
        const id = restoreSubjectRef.current;
        if (!id || !mapInstance) return;
        const found = allSubjects.some((s) => s.id === id) || allGeneralSubjects.some((s) => s.id === id);
        if (!found) return;
        restoreSubjectRef.current = null;
        selectSubjectRef.current(id);
    }, [mapInstance, allSubjects, allGeneralSubjects]);

    // Remember the camera so a return visit opens where this one ended. Written on every settled
    // move rather than on leave: moveend fires once per gesture (cheap), while leave-events are
    // unreliable — pagehide/unload are skipped by bfcache and can be missed entirely when a
    // mobile OS kills a backgrounded tab, losing the whole session's exploration.
    //
    // Deliberately every move, not just user gestures: flying to a subject or to "my location"
    // is equally "where they were last", and that's what they'd expect to come back to.
    //
    // Only saved when a covered δήμος is in the viewport, so panning off to empty areas (the sea,
    // abroad) doesn't overwrite the last useful view with one that would just be rejected on return.
    const mapCitiesRef = useRef(mapCities);
    mapCitiesRef.current = mapCities;
    useEffect(() => {
        if (!mapInstance) return;
        const save = () => {
            const b = mapInstance.getBounds();
            if (!b) return;
            const municipalityInView = mapCitiesRef.current.some(
                (city) =>
                    city.lng >= b.getWest() &&
                    city.lng <= b.getEast() &&
                    city.lat >= b.getSouth() &&
                    city.lat <= b.getNorth(),
            );
            if (!municipalityInView) return;
            const c = mapInstance.getCenter();
            writeSavedView({ center: [c.lng, c.lat], zoom: mapInstance.getZoom() });
        };
        mapInstance.on('moveend', save);
        return () => {
            mapInstance.off('moveend', save);
        };
    }, [mapInstance]);

    // Record where we actually landed. Without this a rejected saved view (uncovered δήμος, or
    // another country) would sit in storage being re-rejected on every future visit; writing the
    // view we fell back to retires it. From here the moveend handler above takes over.
    useEffect(() => {
        writeSavedView(initialView);
    }, [initialView]);

    // Selection funnel: every user-initiated selection fires subject_selected with where it came
    // from. NOT inside selectSubject itself — the deep-link effect also calls that, and a page
    // load must not count as the session's first action.
    const trackedSelectSubject = (id: string, source: 'list' | 'map_pin' | 'cluster' | 'city_hall') => {
        const s = findSubject(id);
        // Where in the results it sat, when a search produced them: a click at
        // rank 1 and a click at rank 40 say different things about the ranking.
        const searchPosition = committedSearch ? committedSearch.order.indexOf(id) : -1;
        captureLandingAction('subject_selected', {
            subject_id: id,
            city_id: s?.cityId ?? null,
            source,
            ...(committedSearch && {
                search_query_length: committedSearch.query.length,
                search_position: searchPosition >= 0 ? searchPosition : null,
            }),
        });
        selectSubject(id);
    };

    // Preview a subject (mobile): highlight its pin and navigate the map to it (like a selection,
    // but no box). The strip list order is unchanged — the strip just scrolls to it.
    const previewSubject = (id: string | null) => previewSubjectObject(id ? findSubject(id) ?? null : null);

    // A marker tap: mobile previews it (highlight + navigate, no box); desktop selects it (opens the
    // tooltip/preview) and reports the funnel source.
    const onMarkerClick = (id: string, source: 'map_pin' | 'cluster' | 'city_hall') => {
        if (isMobile) previewSubject(id);
        else trackedSelectSubject(id, source);
    };

    // Subject pins (+ "+N" co-located markers and donut clusters) for the current viewport. Yields
    // to the per-δήμος count bubbles while zoomed out.
    useSubjectMarkers({
        mapInstance,
        active: !showMunicipalityCounts && !authoritiesMapMode,
        visibleSubjects,
        selectedId,
        previewId,
        onSelect: (id) => onMarkerClick(id, 'map_pin'),
        onClearSelection: clearSelection,
        suppressViewCaptureRef,
        pendingCoLocatedRef,
        setCoLocated,
    });

    // City-hall markers for municipalities with non-located subjects in view. Also yields to the
    // count bubbles while zoomed out (their totals already include these non-located subjects).
    useGeneralCityMarkers({
        mapInstance,
        active: !showMunicipalityCounts && !authoritiesMapMode,
        visibleGeneralCities,
        isMobile,
        onClearSelection: clearSelection,
        closeExplainPopupRef,
        suppressViewCaptureRef,
        pendingGeneralRef,
        setExplainOpen,
        setClickedMunicipality,
        setCoLocated,
        setGeneralBox,
    });

    // Zoomed-out per-δήμος count bubbles — click frames the δήμος (past the count threshold, into
    // the pin/donut view). Falls back to a centroid ease when the δήμος has no boundary in the payload.
    useMunicipalityCountMarkers({
        mapInstance,
        active: showMunicipalityCounts && !authoritiesMapMode,
        municipalityCounts,
        onZoomToCity: (muni) => {
            if (!mapInstance) return;
            // cameraForBounds gives the fit zoom for the boundary (large δήμος → lower, small → higher);
            // floor it one past MUNICIPALITY_COUNT_MAX_ZOOM so the δήμος's subjects always show (mobile
            // goes a touch closer still). Desktop offsets the δήμος to the right ~2/3 of the screen, so
            // it sits clear of the floating list on the left rather than under it.
            const offset: [number, number] = isMobile ? [0, 0] : [mapInstance.getContainer().clientWidth / 6, 0];
            const { bounds } = muni.geometry ? calculateGeometryBounds(muni.geometry) : { bounds: null };
            const fit = bounds
                ? mapInstance.cameraForBounds(
                      [
                          [bounds.minLng, bounds.minLat],
                          [bounds.maxLng, bounds.maxLat],
                      ],
                      { padding: isMobile ? 40 : 50 },
                  )
                : null;
            const zoom =
                fit?.zoom != null
                    ? Math.max(fit.zoom + (isMobile ? 1 : 0), MUNICIPALITY_COUNT_MAX_ZOOM + 1)
                    : MUNICIPALITY_FOCUS_FALLBACK_ZOOM;
            mapInstance.easeTo({ center: [muni.lng, muni.lat], zoom, offset, duration: 600 });
        },
    });

    // The map shows at most ONE focus at a time — a selected subject, the OpenCouncil card, a
    // co-located/general box, or a focused municipality. Every path that opens or switches focus
    // clears through here first, so a previous focus can never leak into the next view or stack
    // under a new one (petition previews used to survive tab switches and subject selections).
    const clearMapFocus = () => {
        clearSelection();
        closeExplainPopupRef.current?.();
        setExplainOpen(false);
        setClickedMunicipality(null);
        setClickedCoveredCity(null);
        setCoLocated(null);
        setGeneralBox(null);
    };

    // Focus a petitioned δήμος: shaded boundary + the "request it" preview (which says how many
    // petitions it already has). Shared by its map bubble and its Δήμοι-tab leaderboard row.
    const openPetitioned = (city: LandingPetitionedCity, source: 'map_marker' | 'list') => {
        // A boundary-less δήμος can't be focused (nothing to shade or fly to) — its leaderboard
        // row is disabled, so this is only a type guard in practice. Checked before the analytics
        // fire, so a dead click never counts as an open.
        if (!city.geometry || city.lng == null || city.lat == null) return;
        captureLandingAction('petitioned_municipality_opened', { city_id: city.id, bucket: city.bucket, source });
        clearMapFocus();
        setClickedMunicipality({
            id: city.id,
            name: city.name,
            geometry: city.geometry,
            lng: city.lng,
            lat: city.lat,
            petitionBucket: city.bucket,
        });
        if (mapInstance) flyToMunicipality(mapInstance, city.geometry, isMobile);
    };

    // Δήμοι view: plain logo bubbles for cooperating municipalities plus the brand-blue petition
    // layer. A logo click filters the map to that δήμος (exactly like picking it in the list).
    useMunicipalitiesViewMarkers({
        mapInstance,
        active: authoritiesMapMode,
        mapCities: viewCities,
        petitionedCities: viewMarkerPetitioned,
        subjectCountByCity,
        onOpenCity: (city) => {
            captureLandingAction('municipality_marker_opened', { city_id: city.id });
            clearMapFocus();
            setFilters({ ...filters, cityIds: filters.cityIds[0] === city.id ? [] : [city.id] });
        },
        onOpenPetitioned: (city) => openPetitioned(city, 'map_marker'),
    });

    // Map overlays: desktop subject tooltip, OpenCouncil badge + popup, and the clicked
    // out-of-network municipality preview (Mapbox popups rendered via createRoot).
    useMapPopups({
        mapInstance,
        isMobile,
        selectedId,
        selectedSubject,
        clickedMunicipality,
        mapCities,
        // A click inside a covered δήμος's boundary: the bar shows that δήμος and plays its
        // animation once. The animation draws attention to the bar as the link to the δήμος page.
        onMunicipalityClick: (city) => {
            setClickedCoveredCity(city);
            if (!city) return;
            setBarPulse((n) => n + 1);
            captureLandingAction('municipality_clicked', { city_id: city.id, source: 'map_boundary' });
        },
        // Hide the office badge in the zoomed-out count view (it would pile onto Athens' number) and
        // while the Δήμοι or the Περιφέρειες tab is open, where the map is about the authorities themselves. Its popup's only
        // action is a link to /explain, so it is pointless where that page doesn't exist.
        showExplainMarker: explainAvailable && !showMunicipalityCounts && !municipalitiesView && !regionsView,
        navigate: (path) => router.push(path),
        onClearSelection: clearSelection,
        onShowExplainLocation: showExplainLocation,
        setExplainOpen,
        setClickedMunicipality,
        setGeneralBox,
        closeExplainPopupRef,
        petitionBucketFor: (cityId) => petitionedCities.find((c) => c.id === cityId)?.bucket ?? null,
    });

    const mapNode = (
        <Map
            // remount on basemap switch; the camera is restored from cameraRef
            key={mapStyle}
            // The map of every city has no kind of its own. It keeps the name that it had.
            authorityType="municipality"
            mapStyle={mapStyle}
            className="absolute inset-0 h-full w-full"
            center={cameraRef.current.center}
            zoom={cameraRef.current.zoom}
            pitch={0}
            features={features}
            onMapReady={handleMapReady}
            showStreetLabels={!satellite}
            showPois={!satellite}
            // the landing is a fixed full-screen map (no page scroll), so a plain wheel zooms
            cooperativeGestures={false}
            zoomToGeometry={flyTo}
            zoomPadding={isMobile ? 120 : 80}
        />
    );

    /**
     * Frame every result of the committed search.
     *
     * The map deliberately stays put when a search is committed — a reader who
     * zoomed somewhere keeps their place, and the list says how much sits
     * outside it. This is the way out of that, for when the answer is elsewhere.
     */
    const fitSearchResults = useCallback(() => {
        if (!mapInstance || orderedAll.length === 0) return;
        const bounds = new LngLatBounds();
        for (const subject of orderedAll) bounds.extend([subject.lng, subject.lat]);
        mapInstance.fitBounds(bounds, { padding: isMobile ? 48 : 96, maxZoom: 14, duration: 600 });
    }, [mapInstance, orderedAll, isMobile]);

    // Analytics-tracked wrappers — used ONLY in layoutProps, so the internal setState calls above
    // stay untracked; only user actions fire.
    const trackedSetView = (v: LandingView) => {
        if (v !== view) {
            captureLandingAction('view_changed', { to: v });
            // A view switch drops whatever the map was focused on — a petition preview or subject
            // card from the old view means nothing over the new one's layers.
            clearMapFocus();
            // A tab that lists one kind of authority has no card for a chosen authority of the
            // other kind, and no control that clears the choice. The choice ends with the tab.
            const kinds = viewAuthorityKinds(v, { isMobile, hasRegions });
            const cityIds = filters.cityIds.filter((id) => {
                const chosen = cities.find((city) => city.id === id);
                return !chosen || isAuthorityOfKinds(kinds, chosen);
            });
            if (cityIds.length !== filters.cityIds.length) setFilters({ ...filters, cityIds });
        }
        setInfoOpen(false); // switching to a real tab closes the info drawer
        setView(v);
    };
    // `surface` records which entry point opened the drawer — the always-visible "?" (the desktop
    // rail button or the mobile floating one) vs the "Τι είναι αυτό;" item in a nav menu. Only the
    // open leg is tracked, so the close call sites (drawer header ×) pass nothing.
    const toggleInfo = (surface?: InfoSurface) => {
        if (!infoOpen) {
            captureLandingAction('info_opened', { surface: surface ?? null });
            // The drawer explains the subjects map, so anchor it to that view (e.g. opening it from
            // the municipalities tab): the legend and the map underneath always agree.
            setView('subjects');
            // First open retires the "Τι είναι αυτό;" hint for good.
            if (!infoHintSeen) {
                setInfoHintSeen(true);
                markInfoHintSeen();
            }
        }
        setInfoOpen((o) => !o);
    };
    const trackedToggleCat = (id: string) => {
        // topic_name rides along so "which category" is legible in PostHog without an id→name join.
        const topic = topics.find((t) => t.id === id);
        captureLandingAction('filter', {
            type: 'topic',
            topic_id: id,
            topic_name: topic?.name ?? null,
            active: !cats.includes(id),
        });
        onToggleCat(id);
    };
    const trackedSetRange = (v: DateRangeKey) => {
        captureLandingAction('filter', { type: 'range', value: v });
        setRange(v);
    };
    const trackedSetFilters = (next: MapFilters) => {
        captureLandingAction('filter', {
            type: 'pane',
            city_count: next.cityIds.length,
            body_types: next.bodyTypes,
            tier: next.tier,
            date_from: next.dateFrom ?? null,
            date_to: next.dateTo ?? null,
            min_duration: next.minDuration ?? null,
        });
        setFilters(next);
    };
    const trackedZoomIn = () => {
        captureLandingAction('map_zoom', { direction: 'in', method: 'button' });
        zoomIn();
    };
    const trackedZoomOut = () => {
        captureLandingAction('map_zoom', { direction: 'out', method: 'button' });
        zoomOut();
    };
    const trackedToggleMapStyle = () => {
        captureLandingAction('map_style_changed', { to: satellite ? 'map' : 'satellite' });
        toggleMapStyle();
    };

    const layoutProps: LayoutProps = {
        view: shownView,
        setView: trackedSetView,
        infoOpen,
        onToggleInfo: toggleInfo,
        // Hint the "?" guide only to signed-out visitors who have never opened it.
        infoHint: !infoHintSeen && sessionStatus === 'unauthenticated',
        cats,
        onToggleCat: trackedToggleCat,
        setCats,
        onClearCats: clearCats,
        range,
        setRange: trackedSetRange,
        filters,
        setFilters: trackedSetFilters,
        query,
        setQuery,
        topics,
        cities,
        hotSubjects: initial.hotSubjects,
        subjectCountByCity,
        petitionedCities,
        petitionedBelowThreshold,
        onOpenPetitioned: (city: LandingPetitionedCity) => openPetitioned(city, 'list'),
        upcoming,
        // A committed search fetches its own results; the panel's loading state
        // covers both, since either way the list is about to change under the reader.
        loading: loading || searchPending,
        selectedId,
        selectSubject: (id: string, source: 'list' = 'list') => trackedSelectSubject(id, source),
        clearSelection,
        selectedSubject,
        ordered: listSubjects,
        trending: listSubjects,
        count: listSubjects.length,
        coLocated,
        // mobile: a co-located / general subject opens the preview (not the full selection)
        onCoLocatedSelect: (id: string) => {
            onMarkerClick(id, 'cluster');
            setCoLocated(null);
        },
        onCoLocatedClose: () => setCoLocated(null),
        generalBox,
        onGeneralSelect: (id: string) => {
            onMarkerClick(id, 'city_hall');
            setGeneralBox(null);
        },
        onGeneralBoxClose: () => setGeneralBox(null),
        satellite,
        toggleMapStyle: trackedToggleMapStyle,
        locate,
        geoError,
        onDismissGeoError: dismissGeoError,
        onLocateAddress: locateAddress,
        onCommitSearch: commitSearch,
        committedSearch,
        // Clears the search only. Anything it derived is a real filter now, with
        // a chip of its own to clear — dropping those here would take away
        // narrowing the reader can see, without being asked to.
        onClearSearch: clearCommittedSearch,
        searchFailed,
        onRetrySearch: retrySearch,
        outsideViewCount,
        onFitSearchResults: fitSearchResults,
        zoomIn: trackedZoomIn,
        zoomOut: trackedZoomOut,
        overviewActive: showMunicipalityCounts,
        previewId,
        previewSubject,
        explainOpen,
        explainAvailable,
        realm,
        onCloseExplain: () => setExplainOpen(false),
        displayedMunicipality,
        municipalityBarPulse: barPulse,
        mapNode,
    };

    return (
        <>
            {isMobile ? (
                <MobileLayout {...layoutProps} />
            ) : (
                // SSR + first client render default to desktop (isMobile false until mounted).
                // `hidden lg:contents` keeps the desktop tree unpainted below lg, so a phone never
                // flashes the split layout before hydration swaps in MobileLayout.
                <div className="hidden lg:contents">
                    <DesktopLayout {...layoutProps} />
                </div>
            )}
            {showNotifyPrompt && interested && (
                <NotifyPrompt
                    interest={interested}
                    logoImage={
                        interested.kind === 'known'
                            ? cities.find((c) => c.id === interested.cityId)?.logoImage ?? null
                            : null
                    }
                    nextMeeting={interestNextMeeting}
                    onClose={onCloseNotify}
                    onOptOut={optOutNotify}
                />
            )}
        </>
    );
}
