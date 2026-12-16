/**
 * Shared helpers for the trifold brochure.
 */
import type { AdministrativeBodyType } from "@prisma/client";
import type { CoverageRow } from "@/lib/db/coverage";
import { ADMIN_BODY_TYPE_ORDER as BODY_TYPE_ORDER } from "@/lib/utils/administrativeBodies";
import { TEAM_MEMBERS } from "@/components/about/config";
import elAbout from "../../messages/el/about.json";

/**
 * Team roster for the brochure's back panel — ids and photos from the shared
 * about-page config, Greek names from the el messages (the brochure is
 * Greek-only) — so the brochure can't drift from the /about page.
 */
const memberNames: Record<string, string> = elAbout.team.members;
export const BROCHURE_TEAM: Array<{ name: string; image: string }> = TEAM_MEMBERS.map(
    member => ({ name: memberNames[member.id], image: member.image })
);

/**
 * Administrative body types with at least one released past meeting, per
 * city — derived from the same coverage rows as the /explain "Κάλυψη"
 * section (getCityCoverage), so the two surfaces can't drift.
 */
export function coveredBodyTypesByCity(
    rows: CoverageRow[]
): Record<string, AdministrativeBodyType[]> {
    const byCity: Record<string, AdministrativeBodyType[]> = {};
    for (const row of rows) {
        (byCity[row.cityId] ??= []).push(row.bodyType);
    }
    for (const types of Object.values(byCity)) {
        types.sort((a, b) => BODY_TYPE_ORDER.indexOf(a) - BODY_TYPE_ORDER.indexOf(b));
    }
    return byCity;
}

/**
 * The cover-subtitle subject for the covered body types, with correct Greek
 * agreement, e.g.:
 *   [council]                      → "Δημοτικά συμβούλια … πιο ανοιχτά"
 *   [council, committee]           → "Δημοτικά συμβούλια και επιτροπές"
 *   [council, committee, community]→ "Δημοτικά συμβούλια, επιτροπές και κοινότητες"
 *   [committee, community]         → "Δημοτικές επιτροπές και κοινότητες … πιο ανοιχτές"
 *   [council, youthCouncil]        → "Δημοτικά συμβούλια και συμβούλια νέων"
 * Mixed-gender lists take the neuter adjective (standard Greek); a list
 * without συμβούλια (of either kind) is feminine-only.
 */
export function bodyTypesPhrase(types: AdministrativeBodyType[]): {
    subject: string;
    feminine: boolean;
} {
    const ordered = BODY_TYPE_ORDER.filter(t => types.includes(t));
    const feminine = !ordered.some(t => t === "council" || t === "youthCouncil");
    const labels = ordered.map((t, i) => {
        if (t === "council") return "Δημοτικά συμβούλια";
        if (t === "youthCouncil") return i === 0 ? "Δημοτικά συμβούλια νέων" : "συμβούλια νέων";
        const bare = t === "committee" ? "επιτροπές" : "κοινότητες";
        return i === 0 ? `Δημοτικές ${bare}` : bare;
    });
    const subject =
        labels.length <= 1
            ? labels.join("")
            : `${labels.slice(0, -1).join(", ")} και ${labels[labels.length - 1]}`;
    return { subject, feminine };
}

/**
 * Map supported cities to brochure partner entries (name + logo URL).
 *
 * react-pdf can only draw raster images — the upload side enforces this via
 * ALLOWED_LOGO_CONTENT_TYPES in @/types/upload — so legacy SVG logos that
 * predate the restriction are skipped. Re-uploading the logo (the crop step
 * converts to PNG) brings the municipality back into the grid.
 *
 * The flap heading already says "δήμους", so the names drop the "Δήμος". The
 * hyphen of a compound name gets spaces around it, because react-pdf breaks a
 * line only at a space. The first space does not break, so no line starts with
 * the hyphen.
 */
export function toBrochurePartners(
    cities: Array<{ logoImage: string | null; name_municipality: string }>
): Array<{ name: string; logo: string }> {
    return cities
        .filter(
            (city): city is { logoImage: string; name_municipality: string } =>
                !!city.logoImage && !city.logoImage.toLowerCase().endsWith(".svg")
        )
        .map(city => ({
            name: city.name_municipality.replace(/^Δήμος\s+/, "").replace(/\s*-\s*/g, "\u00A0- "),
            logo: city.logoImage,
        }));
}
