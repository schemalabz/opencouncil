import type { MapFeature } from '@/components/map/map';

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

/** The colour of a region on a map: its outline, and the ring of its markers. */
export const REGION_ACCENT = 'hsl(262, 45%, 45%)';

/**
 * The outline of a region (περιφέρεια). A region covers its municipalities,
 * so the base map draws this feature type as a dashed line under every other
 * feature, with no fill: it must not hide a municipality and it must not take
 * the hover or the click that belongs to one.
 */
export function regionBoundaryFeature(id: string, geometry: MapFeature['geometry']): MapFeature {
    return {
        id,
        geometry,
        properties: { featureType: 'region', interactive: false },
        style: {
            fillOpacity: 0,
            strokeColor: REGION_ACCENT,
            strokeWidth: 1.5,
            strokeOpacity: 0.75,
        },
    };
}
