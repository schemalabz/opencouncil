import { bodyTypesPhrase, coveredBodyTypesByCity, toBrochurePartners } from "../brochure";
import type { CoverageRow } from "../db/coverage";

describe("bodyTypesPhrase", () => {
    it("names a single covered body", () => {
        expect(bodyTypesPhrase(["council"])).toEqual({
            subject: "Δημοτικά συμβούλια",
            feminine: false,
        });
    });

    it("joins two bodies with και", () => {
        expect(bodyTypesPhrase(["council", "community"])).toEqual({
            subject: "Δημοτικά συμβούλια και κοινότητες",
            feminine: false,
        });
    });

    it("lists all three like the generic phrase", () => {
        expect(bodyTypesPhrase(["council", "committee", "community"]).subject).toBe(
            "Δημοτικά συμβούλια, επιτροπές και κοινότητες"
        );
    });

    it("orders bodies canonically regardless of input order", () => {
        expect(bodyTypesPhrase(["community", "council"]).subject).toBe(
            "Δημοτικά συμβούλια και κοινότητες"
        );
    });

    it("is feminine (Δημοτικές) when συμβούλια are not covered", () => {
        expect(bodyTypesPhrase(["committee", "community"])).toEqual({
            subject: "Δημοτικές επιτροπές και κοινότητες",
            feminine: true,
        });
        expect(bodyTypesPhrase(["community"])).toEqual({
            subject: "Δημοτικές κοινότητες",
            feminine: true,
        });
    });
});

describe("coveredBodyTypesByCity", () => {
    it("groups and orders coverage rows per city", () => {
        const row = (cityId: string, bodyType: CoverageRow["bodyType"]): CoverageRow => ({
            cityId,
            cityName: cityId,
            cityTimezone: "Europe/Athens",
            bodyType,
            fromDate: "2026-01-01T00:00:00.000Z",
        });
        expect(
            coveredBodyTypesByCity([
                row("athens", "community"),
                row("athens", "council"),
                row("chania", "council"),
            ])
        ).toEqual({
            athens: ["council", "community"],
            chania: ["council"],
        });
    });
});

describe("toBrochurePartners", () => {
    const names = (...cities: Array<[string, string | null]>) =>
        toBrochurePartners(
            cities.map(([name_municipality, logoImage]) => ({ name_municipality, logoImage }))
        ).map(partner => partner.name);

    it("drops the leading Δήμος and keeps the name of another authority", () => {
        expect(names(["Δήμος Χανίων", "a.png"], ["Περιφέρεια Κρήτης", "b.png"])).toEqual([
            "Χανίων",
            "Περιφέρεια Κρήτης",
        ]);
    });

    it("puts spaces around the hyphen, so that a compound name can wrap", () => {
        expect(
            names(["Δήμος Παπάγου-Χολαργού", "a.png"], ["Δήμος Άργους - Μυκηνών", "b.png"])
        ).toEqual(["Παπάγου\u00A0- Χολαργού", "Άργους\u00A0- Μυκηνών"]);
    });

    it("skips a city without a raster logo", () => {
        expect(names(["Δήμος Χανίων", null], ["Δήμος Ρόδου", "rhodes.SVG"])).toEqual([]);
    });
});
