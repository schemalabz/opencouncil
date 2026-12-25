import { Prisma } from '@prisma/client';

/** How coarsely a boundary is drawn. A δήμος polygon runs to ~100KB at full resolution and to a
 *  few KB at this tolerance — finer than the line the map draws it as, at any zoom we draw it. */
const BOUNDARY_SIMPLIFY_TOLERANCE = 0.001;

/** A region is drawn as context under its municipalities, and its outline is many times longer:
 *  with islands it stays near 40KB at the municipality tolerance. About 500 m is enough for it. */
const REGION_BOUNDARY_SIMPLIFY_TOLERANCE = 0.005;

/** A "City" column reference, qualified when the query gives the table an alias. `alias` and
 *  `column` come from this codebase, never from input. */
function cityColumn(alias: string | undefined, column: string): string {
    return alias ? `${alias}.${column}` : column;
}

/** A city boundary as GeoJSON, simplified for drawing. Shared by every reader that ships a
 *  boundary to a client, so none of them can go back to sending the raw polygon. */
export function simplifiedBoundarySql(alias?: string): Prisma.Sql {
    const geometry = cityColumn(alias, 'geometry');
    const tolerance = `CASE WHEN ${cityColumn(alias, '"authorityType"')} = 'region' THEN ${REGION_BOUNDARY_SIMPLIFY_TOLERANCE} ELSE ${BOUNDARY_SIMPLIFY_TOLERANCE} END`;
    return Prisma.raw(`ST_AsGeoJSON(ST_SimplifyPreserveTopology(${geometry}, ${tolerance}))`);
}

/**
 * The point that stands for a city on a map, as a PostGIS geometry. A municipality uses its
 * centroid. A region uses a point on its surface: the centroid of a region with islands, or of
 * one that bends around a gulf, can be in the sea or in the next region.
 */
export function cityAnchorSql(alias?: string): Prisma.Sql {
    const geometry = cityColumn(alias, 'geometry');
    return Prisma.raw(
        `(CASE WHEN ${cityColumn(alias, '"authorityType"')} = 'region' THEN ST_PointOnSurface(${geometry}) ELSE ST_Centroid(${geometry}) END)`,
    );
}
