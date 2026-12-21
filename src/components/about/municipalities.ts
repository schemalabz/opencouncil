import { normalizeText } from '@/lib/utils'

export interface Municipality {
    id: string
    /** The name without the word for "municipality", in the language of the page. */
    name: string
    /** The words of every name that a visitor may type, normalized: both languages, and both "Βόλος" and "Δήμος Βόλου". */
    searchWords: string[]
    population: number
    /** A point inside the municipality, on the map. */
    x: number
    y: number
    path: string
}

/**
 * `[id, Greek name, English name, Greek place, English place, population, x, y, SVG path]`,
 * the rows of public/about/greece-municipalities.json. The Greek name is the
 * genitive after "Δήμος" ("Βόλου"), and the place is the name in use ("Βόλος").
 */
type MunicipalityRow = [string, string, string, string, string, number, number, number, string]

export const MUNICIPALITIES_URL = '/about/greece-municipalities.json'

const words = (text: string) => text.split(/[\s-]+/).filter(Boolean)

/** Greek names on the Greek site; every other locale uses the English name. */
export function readMunicipalities(rows: MunicipalityRow[], locale: string): Municipality[] {
    const greek = locale === 'el'
    return rows
        .map(([id, nameEl, nameEn, placeEl, placeEn, population, x, y, path]) => ({
            id,
            name: greek ? nameEl : nameEn,
            searchWords: [...new Set([nameEl, nameEn, placeEl, placeEn].flatMap((name) => words(normalizeText(name))))],
            population,
            x,
            y,
            path,
        }))
        .sort((a, b) => a.name.localeCompare(b.name, greek ? 'el' : 'en'))
}

/** The word for "municipality" in the languages of the page, which the field itself puts before a name. */
const PREFIX = /^(δημοσ|δημος|δημου|municipality of|commune de|општина)(\s+|$)/

/**
 * The municipalities whose words start with the words of the query, with no
 * regard to case, accents or order: "αγια π" and "παρασκευη αγια" both find
 * Αγία Παρασκευή.
 */
export function searchMunicipalities(municipalities: Municipality[], query: string): Municipality[] {
    const wanted = words(normalizeText(query.trim()).replace(PREFIX, ''))
    return municipalities.filter(({ searchWords }) => wanted.every((part) => searchWords.some((word) => word.startsWith(part))))
}
