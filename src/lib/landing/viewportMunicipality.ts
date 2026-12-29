import type { AuthorityType } from '@prisma/client';
import { calculateGeometryBounds, distanceToGeometry, isPointInGeometry, type GeometryBounds } from '@/lib/geo';
import { isRegion } from '@/lib/utils/authority';
import type { MapViewport } from './landingData';

/** How far from the centre the ring samples sit, as a fraction of the viewport's span. */
const RING_SPREAD = 0.2;

/** The centre sample's weight. The eight ring samples weigh one each, so a neighbour has to cover
 *  most of the ring before it can outweigh the δήμος under the centre. */
const CENTER_WEIGHT = 3;

/**
 * How much of the view a δήμος must take up before the view counts as looking at it. The width or
 * the height is enough on its own, because a δήμος that is long in one direction still fills the
 * screen. A δήμος under this share is something the view contains, not something the view is on.
 *
 * A fixed zoom cannot do this job. Δήμος Σπάρτης fills a desktop screen at zoom 9.7 and Δήμος
 * Βριλησσίων at zoom 13.9, and a phone screen fits both about two levels lower.
 */
const MIN_VIEW_SHARE = 1 / 3;

/**
 * How far from the centre of the view a region still counts, in metres. The sea between two
 * islands of a region belongs to that region: the widest strait inside one region is about 47 km
 * (Κάρπαθος to Ρόδος), so its middle is in reach.
 */
const REGION_REACH_METERS = 25_000;

const METERS_PER_DEGREE = 111_320;

/** Boundary boxes, kept per geometry object. The boundaries stay the same for the whole session,
 *  and this runs on every map move. */
const boundsCache = new WeakMap<GeoJSON.Geometry, GeometryBounds['bounds']>();

function boundsOf(geometry: GeoJSON.Geometry): GeometryBounds['bounds'] {
    const cached = boundsCache.get(geometry);
    if (cached !== undefined) return cached;
    const { bounds } = calculateGeometryBounds(geometry);
    boundsCache.set(geometry, bounds);
    return bounds;
}

/** Whether the δήμος covers MIN_VIEW_SHARE of the view, along the width or along the height. */
function fillsView(view: MapViewport, geometry: GeoJSON.Geometry): boolean {
    const bounds = boundsOf(geometry);
    if (!bounds) return false;
    const lngShare = (bounds.maxLng - bounds.minLng) / (view.e - view.w);
    const latShare = (bounds.maxLat - bounds.minLat) / (view.n - view.s);
    return Math.max(lngShare, latShare) >= MIN_VIEW_SHARE;
}

/**
 * The covered δήμος the viewport is looking at, resolved from the boundaries the map already holds.
 *
 * Runs on the client on every move, so the result needs no request and is never stale after a
 * pan. Only a δήμος that fills MIN_VIEW_SHARE of the view is a candidate, which keeps the
 * country-level view from naming the one δήμος under the middle of the screen.
 *
 * Between the candidates, samples the centre and a ring of eight points around it. The centre has
 * the highest weight, because it is the point the user looks at. The ring lets a δήμος that covers
 * most of the middle of the view win over a neighbour that contains only the centre. On a tie, the
 * δήμος under the centre wins. Returns null when no candidate contains any sample.
 */
export function pickViewportMunicipality<T extends { geometry: GeoJSON.Geometry | null }>(
    view: MapViewport,
    municipalities: T[],
): T | null {
    const dx = (view.e - view.w) * RING_SPREAD;
    const dy = (view.n - view.s) * RING_SPREAD;
    const center: [number, number] = [view.clng, view.clat];
    const ring: [number, number][] = [];
    for (const i of [-1, 0, 1]) {
        for (const j of [-1, 0, 1]) {
            if (i !== 0 || j !== 0) ring.push([view.clng + i * dx, view.clat + j * dy]);
        }
    }

    let best: T | null = null;
    let bestScore = 0;
    let bestHasCenter = false;
    for (const municipality of municipalities) {
        const geometry = municipality.geometry;
        if (!geometry || !fillsView(view, geometry)) continue;
        const hasCenter = isPointInGeometry(center, geometry);
        let score = hasCenter ? CENTER_WEIGHT : 0;
        for (const point of ring) if (isPointInGeometry(point, geometry)) score += 1;
        if (score > bestScore || (score === bestScore && hasCenter && !bestHasCenter)) {
            best = municipality;
            bestScore = score;
            bestHasCenter = hasCenter;
        }
    }
    return best;
}

/**
 * How far from the centre a region can be and still be the region of the view. The limit is half
 * of the shorter side of the view, so the nearest land of the region is in the view, and
 * REGION_REACH_METERS at most.
 */
function regionReachMeters(view: MapViewport): number {
    const heightMeters = (view.n - view.s) * METERS_PER_DEGREE;
    const widthMeters = (view.e - view.w) * METERS_PER_DEGREE * Math.cos((view.clat * Math.PI) / 180);
    return Math.min(REGION_REACH_METERS, Math.min(heightMeters, widthMeters) / 2);
}

/**
 * The region the viewport is looking at: the region nearest to the centre of the view, when it
 * is in reach.
 *
 * A region does not use the samples of `pickViewportMunicipality`. A real region outline follows
 * the coast, and an island region is more sea than land. A sample is in the sea as often as it is
 * on land, so the answer changed with each small pan between the islands. The distance changes
 * continuously, and a region that contains the centre is at distance 0, so it always wins.
 */
export function pickViewportRegion<T extends { geometry: GeoJSON.Geometry | null }>(
    view: MapViewport,
    regions: T[],
): T | null {
    const center: [number, number] = [view.clng, view.clat];
    const reach = regionReachMeters(view);
    const latMargin = reach / METERS_PER_DEGREE;
    const lngMargin = latMargin / Math.cos((view.clat * Math.PI) / 180);

    let best: T | null = null;
    let bestDistance = Infinity;
    for (const region of regions) {
        const geometry = region.geometry;
        if (!geometry || !fillsView(view, geometry)) continue;
        // The box of the outline is a cheap first test. The distance walks every edge.
        const bounds = boundsOf(geometry);
        if (
            !bounds ||
            center[0] < bounds.minLng - lngMargin ||
            center[0] > bounds.maxLng + lngMargin ||
            center[1] < bounds.minLat - latMargin ||
            center[1] > bounds.maxLat + latMargin
        ) {
            continue;
        }
        const distance = distanceToGeometry(center, geometry);
        if (distance <= reach && distance < bestDistance) {
            best = region;
            bestDistance = distance;
        }
    }
    return best;
}

/** The covered authorities the viewport is looking at: one answer for each kind. */
export type ViewportAuthorities<T> = { municipality: T | null; region: T | null };

/** The kinds of authority that a view of the map shows. */
export type AuthorityKinds = 'all' | 'municipalities' | 'regions';

/** Whether a view that shows `kinds` shows this authority. */
export function isAuthorityOfKinds(kinds: AuthorityKinds, authority: { authorityType: AuthorityType }): boolean {
    return kinds === 'all' || isRegion(authority) === (kinds === 'regions');
}

/**
 * The covered δήμος and the covered region the viewport is looking at. Each kind has its own
 * rule, see `pickViewportMunicipality` and `pickViewportRegion`.
 */
export function pickViewportAuthorities<T extends { geometry: GeoJSON.Geometry | null; authorityType: AuthorityType }>(
    view: MapViewport,
    authorities: T[],
): ViewportAuthorities<T> {
    return {
        municipality: pickViewportMunicipality(view, authorities.filter((authority) => !isRegion(authority))),
        region: pickViewportRegion(view, authorities.filter(isRegion)),
    };
}

/**
 * The authority for the page bar. A region covers its municipalities, so the two never compete: a
 * δήμος that the view is on wins, and the region is the answer only when the view is on no covered
 * δήμος. A view that shows one kind only names that kind only.
 */
export function barAuthority<T>({ municipality, region }: ViewportAuthorities<T>, kinds: AuthorityKinds = 'all'): T | null {
    if (kinds === 'municipalities') return municipality;
    if (kinds === 'regions') return region;
    return municipality ?? region;
}
