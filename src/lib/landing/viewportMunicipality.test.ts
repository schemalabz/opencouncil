import { barAuthority, isAuthorityOfKinds, pickViewportAuthorities, pickViewportMunicipality, pickViewportRegion } from './viewportMunicipality';
import type { MapViewport } from './landingData';

// An axis-aligned box polygon: [west, south, east, north].
const box = (w: number, s: number, e: number, n: number): GeoJSON.Polygon => ({
    type: 'Polygon',
    coordinates: [
        [
            [w, s],
            [e, s],
            [e, n],
            [w, n],
            [w, s],
        ],
    ],
});

const city = (id: string, geometry: GeoJSON.Geometry | null) => ({ id, geometry });

// A viewport centred on (clng, clat), `width` degrees wide and `height` degrees tall. The ring
// samples sit at ±20% of each span from the centre.
const viewport = (clng: number, clat: number, width: number, height: number): MapViewport => ({
    w: clng - width / 2,
    e: clng + width / 2,
    s: clat - height / 2,
    n: clat + height / 2,
    clng,
    clat,
});

describe('pickViewportMunicipality', () => {
    const a = city('a', box(0, 0, 10, 10));

    it('returns the δήμος under the centre when it is the only one in view', () => {
        expect(pickViewportMunicipality(viewport(5, 5, 4, 4), [a])?.id).toBe('a');
    });

    it('returns null when no boundary covers the middle of the view', () => {
        expect(pickViewportMunicipality(viewport(50, 50, 4, 4), [a])).toBeNull();
    });

    it('skips δήμοι without a boundary', () => {
        expect(pickViewportMunicipality(viewport(5, 5, 4, 4), [city('none', null), a])?.id).toBe('a');
    });

    it('keeps the δήμος under the centre when a neighbour covers only one ring column', () => {
        // Centre x=9.5 sits in a; the ring spreads ±1, so its right column (x=10.5) lands in b.
        // a: centre (3) + five ring points = 8; b: 3.
        const b = city('b', box(10, 0, 20, 10));
        expect(pickViewportMunicipality(viewport(9.5, 5, 5, 5), [a, b])?.id).toBe('a');
        expect(pickViewportMunicipality(viewport(9.5, 5, 5, 5), [b, a])?.id).toBe('a');
    });

    it('lets a δήμος that covers most of the ring win over a thin one under the centre', () => {
        // b is a 1-wide strip holding the centre and the middle ring column: 3 + 2 = 5.
        const b = city('b', box(10, 0, 11, 10));
        // a covers the left column only (3) — the centre rule holds.
        expect(pickViewportMunicipality(viewport(10.5, 5, 10, 5), [a, b])?.id).toBe('b');
        // wrap covers both outer columns (6) — it dominates the middle of the view.
        const wrap = city('wrap', {
            type: 'MultiPolygon',
            coordinates: [box(0, 0, 10, 10).coordinates, box(11, 0, 21, 10).coordinates],
        });
        expect(pickViewportMunicipality(viewport(10.5, 5, 10, 5), [b, wrap])?.id).toBe('wrap');
        // A view narrow enough for the whole ring to sit inside the strip belongs to the strip.
        expect(pickViewportMunicipality(viewport(10.5, 5, 2, 2), [wrap, b])?.id).toBe('b');
    });

    it('breaks a tie in favour of the δήμος under the centre', () => {
        // The ring spreads ±0.2 here. middle covers the centre alone (3); column covers exactly
        // the right ring column (3). Both take up a third of the view, so both are candidates.
        const middle = city('middle', box(-0.17, -0.17, 0.17, 0.17));
        const column = city('column', box(0.18, -0.4, 0.22, 0.4));
        expect(pickViewportMunicipality(viewport(0, 0, 1, 1), [column, middle])?.id).toBe('middle');
        expect(pickViewportMunicipality(viewport(0, 0, 1, 1), [middle, column])?.id).toBe('middle');
    });

    it('returns null for a δήμος that takes up too little of the view', () => {
        // The country-level framing: the centre sits in a, but a is a tenth of the view.
        expect(pickViewportMunicipality(viewport(5, 5, 100, 100), [a])).toBeNull();
    });

    it('names a δήμος that fills the view along one side only', () => {
        // A long, narrow δήμος fills the height of a much wider view — that still counts.
        const strip = city('strip', box(0, 0, 1, 10));
        expect(pickViewportMunicipality(viewport(0.5, 5, 30, 10), [strip])?.id).toBe('strip');
    });

    it('follows the view, not a fixed zoom: the same δήμος drops out as the view widens', () => {
        expect(pickViewportMunicipality(viewport(5, 5, 20, 20), [a])?.id).toBe('a');
        expect(pickViewportMunicipality(viewport(5, 5, 40, 40), [a])).toBeNull();
    });
});

describe('pickViewportRegion', () => {
    // Two islands on the equator, 0.2 degrees wide each, with a strait of 0.3 degrees between
    // them. One degree is about 111 km there, so the middle of the strait is about 17 km from
    // each island.
    const islands = city('islands', {
        type: 'MultiPolygon',
        coordinates: [box(0, 0, 0.2, 0.2).coordinates, box(0.5, 0, 0.7, 0.2).coordinates],
    });

    it('names the region when the centre is on its land', () => {
        expect(pickViewportRegion(viewport(0.1, 0.1, 1, 1), [islands])?.id).toBe('islands');
    });

    it('keeps the region for each step of a pan across the sea between its islands', () => {
        for (const lng of [0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5]) {
            expect(pickViewportRegion(viewport(lng, 0.1, 1, 1), [islands])?.id).toBe('islands');
        }
    });

    it('returns null when the centre is farther from the region than the reach', () => {
        // 0.5 degrees east of the east island: about 56 km.
        expect(pickViewportRegion(viewport(1.2, 0.1, 1, 1), [islands])).toBeNull();
    });

    it('returns null when the view is on open sea and shows no land of the region near the centre', () => {
        // The view is about 11 km on each side, so the reach is about 5.5 km. The islands are 17 km away.
        expect(pickViewportRegion(viewport(0.35, 0.1, 0.1, 0.1), [islands])).toBeNull();
    });

    it('returns null for a region that takes up too little of the view', () => {
        expect(pickViewportRegion(viewport(0.1, 0.1, 10, 10), [islands])).toBeNull();
    });

    it('names the nearer of two regions, in each order of the list', () => {
        // The centre is 0.05 degrees from `islands` and 0.15 degrees from `east`.
        const east = city('east', box(0.9, 0, 1.4, 0.2));
        expect(pickViewportRegion(viewport(0.75, 0.1, 1, 1), [islands, east])?.id).toBe('islands');
        expect(pickViewportRegion(viewport(0.75, 0.1, 1, 1), [east, islands])?.id).toBe('islands');
    });

    it('names the region that contains the centre, not a region that is near', () => {
        const east = city('east', box(0.72, 0, 1.4, 0.2));
        expect(pickViewportRegion(viewport(0.73, 0.1, 1, 1), [islands, east])?.id).toBe('east');
    });

    it('skips a region without a boundary', () => {
        expect(pickViewportRegion(viewport(0.1, 0.1, 1, 1), [city('none', null), islands])?.id).toBe('islands');
    });
});

describe('barAuthority', () => {
    const municipality = { ...city('municipality', box(0, 0, 10, 10)), authorityType: 'municipality' as const };
    // The region covers the municipality and a large area around it.
    const region = { ...city('region', box(-20, -20, 30, 30)), authorityType: 'region' as const };
    type Authority = typeof municipality | typeof region;
    const pickViewportAuthority = (view: ReturnType<typeof viewport>, authorities: Authority[]) =>
        barAuthority(pickViewportAuthorities(view, authorities));

    it('names the δήμος when the view is on a δήμος inside a region', () => {
        expect(pickViewportAuthority(viewport(5, 5, 4, 4), [region, municipality])?.id).toBe('municipality');
        expect(pickViewportAuthority(viewport(5, 5, 4, 4), [municipality, region])?.id).toBe('municipality');
    });

    it('names the region when the view is on a part of it with no covered δήμος', () => {
        expect(pickViewportAuthority(viewport(22, 22, 4, 4), [municipality, region])?.id).toBe('region');
    });

    it('names the region when the δήμος takes up too little of the view', () => {
        expect(pickViewportAuthority(viewport(5, 5, 40, 40), [municipality, region])?.id).toBe('region');
    });

    it('names the region when the centre is on the sea near it', () => {
        // 0.1 degrees east of the region: about 9 km at this latitude.
        expect(pickViewportAuthority(viewport(30.1, 5, 4, 4), [municipality, region])?.id).toBe('region');
    });

    it('returns null when the region also takes up too little of the view', () => {
        expect(pickViewportAuthority(viewport(5, 5, 400, 400), [municipality, region])).toBeNull();
    });

    it('names the region in a view of regions, also when the view is on a δήμος', () => {
        const picks = pickViewportAuthorities(viewport(5, 5, 4, 4), [municipality, region]);
        expect(barAuthority(picks, 'regions')?.id).toBe('region');
    });

    it('names no region in a view of municipalities', () => {
        const onMunicipality = pickViewportAuthorities(viewport(5, 5, 4, 4), [municipality, region]);
        expect(barAuthority(onMunicipality, 'municipalities')?.id).toBe('municipality');
        const onRegionOnly = pickViewportAuthorities(viewport(22, 22, 4, 4), [municipality, region]);
        expect(barAuthority(onRegionOnly, 'municipalities')).toBeNull();
    });
});

describe('isAuthorityOfKinds', () => {
    const municipality = { authorityType: 'municipality' as const };
    const region = { authorityType: 'region' as const };

    it('accepts the two kinds in a view that shows all', () => {
        expect(isAuthorityOfKinds('all', municipality)).toBe(true);
        expect(isAuthorityOfKinds('all', region)).toBe(true);
    });

    it('accepts only the kind of a view that shows one kind', () => {
        expect(isAuthorityOfKinds('municipalities', municipality)).toBe(true);
        expect(isAuthorityOfKinds('municipalities', region)).toBe(false);
        expect(isAuthorityOfKinds('regions', region)).toBe(true);
        expect(isAuthorityOfKinds('regions', municipality)).toBe(false);
    });
});
