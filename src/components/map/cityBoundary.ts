import type { MapFeature } from '@/components/map/map';
import { smoothAreaCorners } from '@/lib/geo';

/**
 * The brand outline a covered δήμος wears on every subject map — the landing,
 * the city map tab, the meeting map, and the meeting page's decorative band.
 * One builder, because four hand-copies of this style had already drifted
 * (0.03 vs 0.04 fill) before it existed. 0.03 is the landing's shipped value.
 */
export function cityBoundaryFeature(id: string, geometry: MapFeature['geometry']): MapFeature {
    return {
        id,
        geometry,
        properties: { featureType: 'city', interactive: false },
        style: {
            fillColor: 'hsl(24, 100%, 50%)',
            fillOpacity: 0.03,
            strokeColor: 'hsl(24, 100%, 50%)',
            strokeWidth: 1.5,
            strokeOpacity: 0.9,
        },
    };
}

/** The colour of the markers of a region on a map: the ring and the badge. */
export const REGION_ACCENT = 'hsl(262, 45%, 45%)';

/** The colour of the outline of a region: a lighter tone of the municipality orange. */
export const REGION_OUTLINE = 'hsl(27, 100%, 68%)';

/** The outline where the map shows regions only: no municipality outline competes with it. */
const REGION_OUTLINE_STRONG = 'hsl(27, 100%, 58%)';

// The feature list is built again on each map state change. The smooth outline of a region has
// tens of thousands of points, so each stored geometry is smoothed one time only.
const smoothOutlines = new WeakMap<object, GeoJSON.Geometry>();

function smoothOutline(geometry: GeoJSON.Geometry): GeoJSON.Geometry {
    const known = smoothOutlines.get(geometry);
    if (known) return known;
    const smooth = smoothAreaCorners(geometry);
    smoothOutlines.set(geometry, smooth);
    return smooth;
}

/**
 * The outline of a region (περιφέρεια). A region covers its municipalities,
 * so the base map draws this feature type as a dotted line under every other
 * feature, with no fill: it must not hide a municipality and it must not take
 * the hover or the click that belongs to one. The corners are round, because the
 * stored boundary is a simplified one and its corners are sharp. `strong` is for
 * a map that shows regions only.
 */
export function regionBoundaryFeature(
    id: string,
    geometry: MapFeature['geometry'],
    { strong = false }: { strong?: boolean } = {},
): MapFeature {
    return {
        id,
        geometry: smoothOutline(geometry),
        properties: { featureType: 'region', interactive: false },
        style: {
            fillOpacity: 0,
            strokeColor: strong ? REGION_OUTLINE_STRONG : REGION_OUTLINE,
            strokeWidth: strong ? 2 : 1.4,
            strokeOpacity: strong ? 1 : 0.9,
        },
    };
}
