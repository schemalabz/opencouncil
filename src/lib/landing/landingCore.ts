import type mapboxgl from 'mapbox-gl';
import type { Realm, Topic } from '@prisma/client';
import { cn } from '@/lib/utils';
import { calculateGeometryBounds } from '@/lib/geo';
import { topicStyle } from '@/lib/topicStyle';
import { isRegion } from '@/lib/utils/authority';
import { readTier, type TierScope } from '@/lib/utils/bodyTier';
import type { AuthorityKinds } from './viewportMunicipality';
import type {
    LandingHotSubject,
    LandingListCity,
    LandingMapCity,
    LandingPetitionedCity,
    LandingSubject,
    LandingGeneralCity,
    MapViewport,
    UpcomingMeeting,
} from './landingData';
import type { ReactNode } from 'react';
import type { CommittedSearch } from '@/components/landing/v2/hooks/useCommittedSearch';

// OpenCouncil location ([lng, lat]) — Κων/νου Σμολένσκη 22, Αθήνα 114 72.
export const EXPLAIN_LNGLAT: [number, number] = [23.740061, 37.986179];

// Selecting a subject nudges zoom up to this level, but only when more zoomed-out than it.
export const SUBJECT_FOCUS_ZOOM = 14;

// Where the camera goes when it must frame a δήμος that has no boundary to fit — δήμος-level
// framing, close enough to show the δήμος and its surroundings.
export const MUNICIPALITY_FOCUS_FALLBACK_ZOOM = 12;

// At or below this zoom the map shows the per-δήμος count numbers; above it, subject pins take over.
export const MUNICIPALITY_COUNT_MAX_ZOOM = 9;

export const SEARCH_FIELD_STYLE = {
    borderColor: 'hsl(var(--orange))',
    backgroundColor: '#ffffff',
};

// A point (geolocation / selected subject) or a polygon (a filtered municipality's bounds).
export type FlyTarget = GeoJSON.Geometry | null;

/** Date-range options for subject filtering — days first, months for the long view. */
export const DATE_RANGES = [
    { key: '14d', label: '14 ημέρες', menuLabel: 'Τελευταίες 14 ημέρες', query: 'daysBack=14' },
    { key: '30d', label: '30 ημέρες', menuLabel: 'Τελευταίες 30 ημέρες', query: 'daysBack=30' },
    { key: '3m', label: '3 μήνες', menuLabel: 'Τελευταίοι 3 μήνες', query: 'monthsBack=3' },
    { key: '6m', label: '6 μήνες', menuLabel: 'Τελευταίοι 6 μήνες', query: 'monthsBack=6' },
    { key: '12m', label: '12 μήνες', menuLabel: 'Τελευταίοι 12 μήνες', query: 'monthsBack=12' },
    { key: 'all', label: 'Όλο το διάστημα', menuLabel: 'Όλο το διάστημα', query: 'allTime=true' },
] as const;
export type DateRangeKey = (typeof DATE_RANGES)[number]['key'];
export const DEFAULT_RANGE: DateRangeKey = '3m';

/** The "?" drawer's much-discussed subjects: how far back they are drawn from, and how many. A
 *  year rather than the map's default window, so a recess or a slow release never empties the door.
 *  The query is realm-wide and runs on the home page's first paint whenever the landing cache
 *  (15 min) is cold — the same order of work as the map's own "12 months" range. */
export const HOT_SUBJECTS_MONTHS = 12;
export const HOT_SUBJECTS_LIMIT = 12;

/**
 * A range key as the fields the subject finders take (monthsBack / daysBack / allTime), so the
 * server initial load requests the same window the client would. Mirrors each DATE_RANGES `query`.
 */
export function rangeToSubjectFilters(range: DateRangeKey): { monthsBack?: number; daysBack?: number; allTime?: boolean } {
    const { query } = DATE_RANGES.find((r) => r.key === range) ?? DATE_RANGES[0];
    const [key, value] = query.split('=');
    if (key === 'allTime') return { allTime: true };
    if (key === 'daysBack') return { daysBack: Number(value) };
    return { monthsBack: Number(value) };
}

/**
 * The date window of a map request, as the query parameters the map endpoints read: the explicit
 * from/to dates when the reader set either, else the quick-range pill. Shared by the subjects
 * fetch and the search, so a search runs under the same window as the listing it replaces.
 */
export function setDateWindowParams(
    params: URLSearchParams,
    range: DateRangeKey,
    filters: Pick<MapFilters, 'dateFrom' | 'dateTo'>,
): void {
    if (filters.dateFrom || filters.dateTo) {
        if (filters.dateFrom) params.set('dateFrom', filters.dateFrom);
        if (filters.dateTo) params.set('dateTo', filters.dateTo);
        return;
    }
    for (const [key, value] of Object.entries(rangeToSubjectFilters(range))) params.set(key, String(value));
}

/** Widen the quick date range by two steps (14d → 3m, 30d → 6m, …), clamped at the widest. */
export function widenRange(current: DateRangeKey): DateRangeKey {
    const i = DATE_RANGES.findIndex((r) => r.key === current);
    const next = Math.min((i < 0 ? 0 : i) + 2, DATE_RANGES.length - 1);
    return DATE_RANGES[next].key;
}
/** Whether there's a wider range to widen into (false once at "Όλο το διάστημα"). */
export function canWidenRange(current: DateRangeKey): boolean {
    const i = DATE_RANGES.findIndex((r) => r.key === current);
    return i >= 0 && i < DATE_RANGES.length - 1;
}

/**
 * Search-dropdown filters. cityIds / bodyTypes / dates are server-applied (/api/map/subjects);
 * minDuration is client-applied since discussion time is computed per subject after the query.
 */
export type MapFilters = {
    cityIds: string[];
    /** Narrow inside the tier. */
    bodyTypes: string[];
    /** `secondary` when the reader asked for the secondary tier (#829); null for the default. */
    tier: TierScope | null;
    dateFrom: string | null;
    dateTo: string | null;
    /** minimum discussion minutes (client-side); null = any */
    minDuration: number | null;
};
export const EMPTY_FILTERS: MapFilters = { cityIds: [], bodyTypes: [], tier: null, dateFrom: null, dateTo: null, minDuration: null };

/**
 * Administrative body types of the primary tier's chips (matches the
 * AdministrativeBodyType enum). The youth council is the secondary tier's chip
 * instead (see MapFilters.tier): a type narrows and never widens.
 */
export const BODY_TYPES = [
    { key: 'council', label: 'Συμβούλιο' },
    { key: 'committee', label: 'Επιτροπή' },
    { key: 'community', label: 'Κοινότητα' },
] as const;

/** Quick "minimum discussion time" presets for the search-dropdown filter. */
export const DURATION_FILTERS: { key: string; label: string; minMinutes: number | null }[] = [
    { key: 'any', label: 'Όλα', minMinutes: null },
    { key: 'discussed', label: 'Με συζήτηση', minMinutes: 1 },
    { key: '5', label: '5′+', minMinutes: 5 },
    { key: '15', label: '15′+', minMinutes: 15 },
    { key: '30', label: '30′+', minMinutes: 30 },
];

export function toggleValue(list: string[], value: string): string[] {
    return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}
export function hasActiveFilters(f: MapFilters): boolean {
    return f.cityIds.length > 0 || f.bodyTypes.length > 0 || f.tier !== null || !!f.dateFrom || !!f.dateTo || f.minDuration != null;
}

/**
 * Subjects in view at or above which pins drop to plain topic-coloured dots. Fewer than this and the
 * map keeps the icon badges; past it the icons are touching anyway, so the badge shape stops
 * carrying information and only costs legibility (and a React root each) — the colour still reads.
 */
export const SUBJECT_DOT_THRESHOLD = 150;

/**
 * Fraction of SUBJECT_DOT_THRESHOLD the in-view count must drop back below before dots grow back
 * into badges. The mode is re-evaluated every frame of a pan/zoom, so a count hovering right at the
 * threshold would otherwise flap the whole layer between shapes mid-gesture.
 */
export const SUBJECT_DOT_EXIT_RATIO = 0.85;

/**
 * The dot-mode decision for the subject-pin layer: enter dots at SUBJECT_DOT_THRESHOLD subjects in
 * view, leave them only once the count drops below the exit ratio of it. Pure so the asymmetric
 * thresholds are unit-testable; the marker layer re-evaluates this every frame of a pan/zoom.
 */
export function nextDotMode(inView: number, dot: boolean): boolean {
    return dot ? inView >= SUBJECT_DOT_THRESHOLD * SUBJECT_DOT_EXIT_RATIO : inView >= SUBJECT_DOT_THRESHOLD;
}

/**
 * How far past the viewport the pin layer keeps markers, as a fraction of the viewport's width
 * and height on each side. Half a viewport each way makes the pin window four times the
 * viewport's area, so a pan or a step of zoom mostly finds its pins already in place; the layer
 * reconciles the set as the map moves (see useSubjectMarkers).
 */
export const PIN_WINDOW_PADDING = 0.5;

export type ViewportBounds = Pick<MapViewport, 'w' | 's' | 'e' | 'n'>;

/** The map's current bounds as the plain west/south/east/north the viewport helpers take, or
 *  null before the map has any. */
export function mapBounds(map: Pick<mapboxgl.Map, 'getBounds'>): ViewportBounds | null {
    const b = map.getBounds();
    return b ? { w: b.getWest(), s: b.getSouth(), e: b.getEast(), n: b.getNorth() } : null;
}

/** The viewport grown by `padding` of its own width and height on every side. */
export function padViewport(v: ViewportBounds, padding: number): ViewportBounds {
    const dx = (v.e - v.w) * padding;
    const dy = (v.n - v.s) * padding;
    return { w: v.w - dx, s: v.s - dy, e: v.e + dx, n: v.n + dy };
}

/**
 * Whether a point sits inside a window whose longitudes may be unwrapped. The map renders world
 * copies, so a view dragged around the globe reports Greece at 383°, while a subject keeps its
 * stored longitude in -180..180. The test runs modulo 360, which also covers a window that
 * crosses the antimeridian.
 */
export function pointInWindow(lng: number, lat: number, v: ViewportBounds): boolean {
    if (lat < v.s || lat > v.n) return false;
    const span = v.e - v.w;
    if (span >= 360) return true;
    const offset = (((lng - v.w) % 360) + 360) % 360;
    return offset <= span;
}

/**
 * The location groups the pin layer keeps as markers: the ones inside the pin window, plus the
 * group of any subject in `keepIds` wherever it sits — the selected and previewed subjects need
 * a pin to highlight. A group shares one point, so its first member places it.
 */
export function selectPinGroups(
    groups: LandingSubject[][],
    pinWindow: ViewportBounds,
    keepIds: (string | null)[],
): LandingSubject[][] {
    const keep = new Set(keepIds.filter((id): id is string => !!id));
    return groups.filter((g) => pointInWindow(g[0].lng, g[0].lat, pinWindow) || (keep.size > 0 && g.some((s) => keep.has(s.id))));
}

/**
 * How a pin is highlighted: `selected` when its group holds the selected subject, `intense` (the
 * filled category style) for the selected subject and for the mobile strip's previewed one. A
 * "+N" pin carries a whole group, so the rule reads the group, never one subject.
 */
export function pinHighlight(
    group: LandingSubject[],
    selectedId: string | null,
    previewId: string | null,
): { selected: boolean; intense: boolean } {
    const selected = !!selectedId && group.some((s) => s.id === selectedId);
    const intense = selected || (!!previewId && group.some((s) => s.id === previewId));
    return { selected, intense };
}

/** An HTML map marker handle: a subject icon badge (`subject` set) or a cluster count circle (null). */
export type SubjectPin = {
    el: HTMLButtonElement;
    rootEl: HTMLDivElement;
    marker: mapboxgl.Marker;
    subject: LandingSubject | null;
    /** drawn as a bare dot (dense viewport) — kept so the selection restyle keeps the same shape */
    dot: boolean;
    /** morph between dot and icon badge in place (CSS-transitioned, no marker rebuild). Takes the
     *  current selection/preview ids — the pin resolves its own highlight, because only it knows
     *  its members ("+N" pins carry a whole group and `subject` is null). */
    setDot: (dot: boolean, selectedId: string | null, previewId: string | null) => void;
    /** restyle in place for a new selection or mobile preview (see pinHighlight), keeping the shape */
    setSelection: (selectedId: string | null, previewId: string | null) => void;
};

/**
 * The z-index of each marker that can share the map with the subject pins, lowest first. No two
 * layers share a value: on a tie the later DOM node paints on top, and the pin layer adds its
 * markers as the map moves (see useSubjectMarkers), so a tie would stack by how the user got there.
 */
export const MARKER_Z = {
    pin: 0,
    explainBadge: 1,
    hotPin: 2,
    cityHall: 3,
    selectedPin: 4,
    coLocatedPin: 5,
} as const;

/**
 * Styles a map pin like the TopicPill badge, minus the label. Styling goes on the inner button
 * (Mapbox owns the root's transform); only z-index touches the root.
 *
 * `dot` is the dense-viewport shape: the same circle, minus the icon and at a fraction of the size.
 * Only the size differs — the fill, ring and selected treatment all come from the shared colour
 * block below, so a dot reads as a small pin rather than a different kind of marker. It has to live
 * here rather than only in the factory so the selection restyle keeps a dot a dot: a dot that
 * restyled into a full badge would have no icon inside it.
 */
export function stylePin(
    { el, rootEl }: { el: HTMLButtonElement; rootEl: HTMLDivElement },
    subject: LandingSubject,
    selected: boolean,
    /** the "intense" fill (category colour bg + white icon) — the mobile preview and mobile
     *  selected pins both use it (the pin icon is rendered with currentColor, so el.style.color
     *  drives it). */
    intense = false,
    dot = false,
) {
    // Same recipe as <TopicIcon> — see @/lib/topicStyle for why the soft icon is darkened.
    const { background, border, icon } = topicStyle(subject.topic.color, intense ? 'solid' : 'soft');
    el.className = cn(
        // transition-all: the dot↔badge morph is a live size + colour change on the same element
        // (see SubjectPin.setDot), so the box glides between shapes instead of snapping.
        'flex cursor-pointer items-center justify-center overflow-hidden border shadow-md transition-all duration-200',
        // The colour of a pin is its topic, so the shape tells the authority: a circle for a
        // subject of a δήμος, a rounded square for a subject of a region.
        !isRegion(subject) ? 'rounded-full' : dot ? 'rounded-[3px]' : 'rounded-md',
        // A dot ignores `hot` — at this density the extra size would just read as noise.
        dot ? (intense ? 'h-4 w-4' : 'h-3 w-3') : subject.hot ? 'h-9 w-9' : 'h-7 w-7',
        (selected || intense) && 'scale-110',
    );
    // the pin icon renders with currentColor, so `el.style.color` drives it
    el.style.color = icon;
    el.style.backgroundColor = background;
    el.style.borderColor = border;
    el.style.borderWidth = intense ? '2px' : '1px';
    rootEl.style.zIndex = String(selected || intense ? MARKER_Z.selectedPin : subject.hot ? MARKER_Z.hotPin : MARKER_Z.pin);
}

/**
 * Center the map on a municipality's geometry, offset right of center to clear the desktop
 * floating list. Fits the whole δήμος when it has bounds; falls back to easeTo for a bare Point.
 */
export function flyToMunicipality(map: mapboxgl.Map, geometry: GeoJSON.Geometry, isMobile: boolean, minZoom?: number) {
    const { bounds, center } = calculateGeometryBounds(geometry);
    // desktop: shift right of center, but less than a subject focus (which uses 210)
    const offset: [number, number] = isMobile ? [0, 0] : [120, 0];
    if (bounds) {
        if (minZoom != null) {
            const fit = map.cameraForBounds(
                [
                    [bounds.minLng, bounds.minLat],
                    [bounds.maxLng, bounds.maxLat],
                ],
                { padding: isMobile ? 40 : 80, maxZoom: 17 },
            );
            map.easeTo({ center, zoom: fit?.zoom != null ? Math.max(fit.zoom, minZoom) : minZoom, offset, duration: 600 });
            return;
        }
        map.fitBounds(
            [
                [bounds.minLng, bounds.minLat],
                [bounds.maxLng, bounds.maxLat],
            ],
            { padding: isMobile ? 40 : 80, maxZoom: 17, offset },
        );
    } else if (geometry.type === 'Point') {
        map.easeTo({ center: geometry.coordinates as [number, number], zoom: 16, offset });
    }
}

/** The δήμος, or the region, shown in the page bar. `nameMunicipality` is the genitive form (e.g. "Δήμος Χανίων"). */
export type DisplayedMunicipality = Pick<LandingMapCity, 'id' | 'name' | 'nameMunicipality' | 'logoImage' | 'authorityType'>;

/** View mode — drives the aside panel content and the map's marker layer.
 *  'home' = intro panel; 'subjects' = subjects list + pins; 'municipalities' = δήμοι + logo markers;
 *  'regions' = regions + logo markers. */
export type LandingView = 'home' | 'subjects' | 'municipalities' | 'regions';

/** Where the "?" info drawer was opened from: the desktop rail button, the mobile floating button,
 *  or a nav menu item (either viewport — the event's `device` context tells them apart). Passed only
 *  when opening; the drawer's own × close passes nothing. */
export type InfoSurface = 'rail' | 'float' | 'menu';

/**
 * Map the shared view onto the tab set of the layout.
 * - Desktop has no 'home', so it collapses to 'subjects'.
 * - 'regions' is a tab of the desktop rail only, and only when a region is public. Everywhere
 *   else the regions are a group in the Δήμοι tab, so 'regions' collapses to 'municipalities'.
 */
export function layoutView(view: LandingView, { isMobile, hasRegions }: { isMobile: boolean; hasRegions: boolean }): LandingView {
    if (view === 'regions') return isMobile || !hasRegions ? 'municipalities' : 'regions';
    if (view === 'home') return isMobile ? 'home' : 'subjects';
    return view;
}

/**
 * The kinds of authority that the view shows: their bubbles, their outlines and their cards. Where
 * the Περιφέρειες tab exists, the Δήμοι view shows the δήμοι only and the Περιφέρειες view the
 * regions only. Elsewhere the Δήμοι view shows the regions too, as its list does. The other views
 * show the two kinds together.
 */
export function viewAuthorityKinds(view: LandingView, layout: { isMobile: boolean; hasRegions: boolean }): AuthorityKinds {
    const shown = layoutView(view, layout);
    if (shown === 'regions') return 'regions';
    return shown === 'municipalities' && layout.hasRegions && !layout.isMobile ? 'municipalities' : 'all';
}

/** The selection + filters restored from the URL on first mount. */
export type InitialUrlState = {
    selectedId: string | null;
    view: LandingView;
    /** the "?" help drawer is open — encoded as `?view=help` (over the subjects map). */
    infoOpen: boolean;
    cats: string[];
    query: string;
    /** A committed search, carried so a shared link re-runs it. Distinct from
     *  `query`, which is only whatever is being typed at the moment. */
    search: string;
    range: DateRangeKey;
    filters: MapFilters;
};

/**
 * Resolve the initial landing state from the URL (run once on mount). `?subject=` forces the
 * 'subjects' view; `?view=help` opens the help drawer over the subjects map; range defaults to
 * DEFAULT_RANGE (so a shared subject older than 3 months won't pre-select) unless the URL pins one.
 */
export function parseInitialUrlState(search: string): InitialUrlState {
    const p = new URLSearchParams(search);
    const subject = p.get('subject');

    const viewParam = p.get('view');
    // `view=help` isn't a map view — it opens the help drawer over the subjects map.
    const infoOpen = !subject && viewParam === 'help';
    let view: LandingView;
    if (subject) view = 'subjects';
    else if (viewParam === 'home' || viewParam === 'subjects' || viewParam === 'municipalities' || viewParam === 'regions') view = viewParam;
    else view = 'subjects';

    const catParam = p.get('cat');
    const cats = catParam ? catParam.split(',').filter(Boolean) : [];
    const query = p.get('q') ?? '';
    const committedSearch = p.get('search') ?? '';

    const r = p.get('range');
    const range: DateRangeKey = r && DATE_RANGES.some((d) => d.key === r) ? (r as DateRangeKey) : DEFAULT_RANGE;

    const city = p.get('city');
    const body = p.get('body');
    const tier = readTier(p.get('tier'));
    const from = p.get('from');
    const to = p.get('to');
    // The discussion-duration filter has no UI anymore; ignore a legacy `dur=` param so it can't
    // silently apply an invisible, unclearable constraint from a shared/restored URL.
    const filters: MapFilters =
        city || body || tier || from || to
            ? {
                  cityIds: city ? [city] : [],
                  bodyTypes: body ? body.split(',').filter(Boolean) : [],
                  tier,
                  dateFrom: from || null,
                  dateTo: to || null,
                  minDuration: null,
              }
            : EMPTY_FILTERS;

    return { selectedId: subject, view, infoOpen, cats, query, search: committedSearch, range, filters };
}

/** Props shared by the desktop and mobile layouts. */
export type LayoutProps = {
    /** desktop view mode (drives the aside nav/body and the map's marker layer) */
    view: LandingView;
    setView: (v: LandingView) => void;
    /** the "?" info/help drawer is open — independent of the map view (doesn't change markers) */
    infoOpen: boolean;
    onToggleInfo: (surface?: InfoSurface) => void;
    /** show the one-time "Τι είναι αυτό;" hint on the "?" guide button (signed-out visitors who
     *  have never opened the guide) */
    infoHint: boolean;
    /** selected category (topic) ids — empty means "all" */
    cats: string[];
    /** toggle a category in/out of the selection (also clears any selected subject) */
    onToggleCat: (id: string) => void;
    /** replace the whole category selection (mobile filter sheet "apply") */
    setCats: (ids: string[]) => void;
    /** clear the category selection */
    onClearCats: () => void;
    range: DateRangeKey;
    setRange: (v: DateRangeKey) => void;
    filters: MapFilters;
    setFilters: (v: MapFilters) => void;
    query: string;
    setQuery: (v: string) => void;
    topics: Topic[];
    cities: LandingListCity[];
    /** the realm's most-discussed subjects lately (server-loaded, see HOT_SUBJECTS_MONTHS) — the "?"
     *  drawer's "see a subject" door rotates through them, whatever the range pill says */
    hotSubjects: LandingHotSubject[];
    /** unfiltered total subjects per cityId (for the Δήμοι tab stats) */
    subjectCountByCity: Record<string, number>;
    /** out-of-network δήμοι with enough petitions — the Δήμοι tab's leaderboard */
    petitionedCities: LandingPetitionedCity[];
    /** δήμοι with petitions under the display threshold — an aggregate count, never a list */
    petitionedBelowThreshold: number;
    /** focus a petitioned δήμος on the map (shade + "request it" preview), as its bubble does */
    onOpenPetitioned: (city: LandingPetitionedCity) => void;
    upcoming: UpcomingMeeting[];
    loading: boolean;
    selectedId: string | null;
    /** `source` feeds the subject_selected analytics event; defaults to 'list' */
    selectSubject: (id: string, source?: 'list') => void;
    clearSelection: () => void;
    selectedSubject: LandingSubject | null;
    /** in-view subjects for the desktop panel (sorted), with nearest-N fallback */
    ordered: LandingSubject[];
    /** in-view subjects for the mobile sheet */
    trending: LandingSubject[];
    count: number;
    /** open co-located-subjects box (subjects at one point + screen position), or null */
    coLocated: { subjects: LandingSubject[]; x: number; y: number } | null;
    onCoLocatedSelect: (id: string) => void;
    onCoLocatedClose: () => void;
    /** open "general subjects" box (a municipality's non-located subjects + screen position) */
    generalBox: { city: LandingGeneralCity; x: number; y: number } | null;
    /** select a non-located subject from the box → bring it into the Θέματα list like the rest */
    onGeneralSelect: (id: string) => void;
    onGeneralBoxClose: () => void;
    /** true when the satellite basemap is active */
    satellite: boolean;
    toggleMapStyle: () => void;
    locate: () => void;
    /** the last "locate me" attempt failed → show an error tooltip by the locate control */
    geoError: boolean;
    /** dismiss the geolocation error tooltip */
    onDismissGeoError: () => void;
    /** geocode a typed address query and fly the map to it */
    onLocateAddress: (q: string) => void;
    /** commit the text as a search over the councils' discussions, replacing the
     *  map's subjects with the results */
    onCommitSearch: (q: string) => void;
    /** the search currently committed, or null */
    committedSearch: CommittedSearch | null;
    /** drop the committed search and go back to the map's own subjects */
    onClearSearch: () => void;
    /** the last search request did not answer; `committedSearch`, if set, is what
     *  the last successful one produced and is now one filter out of date */
    searchFailed: boolean;
    /** run the last query again, under the filters as they stand now */
    onRetrySearch: () => void;
    /** matches whose pin sits outside the current viewport */
    outsideViewCount: number;
    /** fit the map to every result of the committed search */
    onFitSearchResults: () => void;
    zoomIn: () => void;
    zoomOut: () => void;
    /** the map is in the zoomed-out municipality overview (cluster numbers, no subject detail) — mobile
     *  keeps the subjects list collapsed while true and opens it on drilling into a δήμος */
    overviewActive: boolean;
    /** mobile: the previewed subject (tapped on the map) — highlighted + brought to the strip's front */
    previewId: string | null;
    /** mobile: set the previewed subject (first tap on a strip card previews; null clears) */
    previewSubject: (id: string | null) => void;
    /** Mobile: the OpenCouncil badge's card preview is open. */
    explainOpen: boolean;
    /** whether this realm has an /explain page to link to at all */
    explainAvailable: boolean;
    /** the request's realm, resolved server-side — picks the contact number */
    realm: Realm;
    onCloseExplain: () => void;
    /** The δήμος shown in the page bar — the filtered one, else a clicked one, else the covered
     *  δήμος under the middle of a zoomed-in view. Shown on every view and both layouts. */
    displayedMunicipality: DisplayedMunicipality | null;
    /** a counter, incremented by a click inside a covered δήμος's boundary; each increment plays
     *  the bar's attention animation once */
    municipalityBarPulse: number;
    mapNode: ReactNode;
};
