/**
 * The text that a region page shows must not name a municipality (#993).
 * A paired message keeps the region text in its `region` leaf, and the
 * messages that only a region reads have "region" or "governor" in their own
 * key.
 *
 * A region leaf that copies the municipal text fails the pair check at the
 * end of this file, also when the copy has no municipal word (#994).
 */
import { loadLocaleStrings } from './catalogStrings';

// A key starts with the path of its file, `el/cityOverview.json.` or `el.json.`.
const messagePath = (key: string) => key.replace(/^[^.]*\.json\./, '');

/**
 * A segment `region` at any depth (`X.region`, `X.region.0`, `X.region.title`),
 * or a last segment that names a region or its head (`regionBodyType_council`,
 * `regionalGovernor`, `supportBadgeOfficialRegion`).
 */
const REGION_KEY = /(^|\.)region(\.|$)|(^|\.)[^.]*(region|governor)[^.]*$/i;
const isRegionKey = (key: string) => REGION_KEY.test(messagePath(key));

/** Lower case with no accent, and one form of the sigma: «ΔΗΜΟΣ», «Δήμος» and «δημος» read the same. */
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ς/g, 'σ');

// The catalogs on disk. `sr-Latn` has none: its texts come from `sr` at load time.
const CATALOG_LOCALES = ['el', 'en', 'fr', 'sr'] as const;
type Locale = (typeof CATALOG_LOCALES)[number];

// Each pattern reads the folded text: no accent, lower case.
const MUNICIPAL_WORDS: Record<Locale, RegExp> = {
    // δήμος and its cases, δήμαρχος, αντιδήμαρχος, δημαρχείο, δημοτικός, δημότης.
    // The cases of «δήμος» must end the word: «δημόσιος», «δημοσίευση» and «δημοκρατία» pass.
    el: /δημ(?:αρχ|οτ|(?:οσ|ου|ο|οι|ων|ουσ|ε)(?![α-ω]))/,
    en: /municipal|mayor|city council|city hall|town hall/,
    // commune, communal, municipal, municipalité, maire, mairie, hôtel de ville, ville.
    // «communauté» and «commission» pass.
    fr: /\bcommun(?:e|es|al|ale|aux|ales)\b|municip|\bmaires?\b|\bmairie|hotel de ville|\bvilles?\b/,
    // општина, градоначелник, градски, and «град» with its cases as a whole word.
    sr: /општин|градоначелни|градск|(?<!\p{L})град(?:а|у|ом|е|ови|ова|овима|ове)?(?!\p{L})/u,
};
/**
 * The name of an ICU argument is not text that a reader sees. The two leaves of
 * a pair share their arguments, so a region text can take `{mayor, select, …}`.
 */
const withoutArgumentNames = (text: string) => text.replace(/\{\s*[A-Za-z_][A-Za-z0-9_]*\s*([,}])/g, '{$1');
const hasMunicipalWord = (locale: Locale, text: string) => MUNICIPAL_WORDS[locale].test(fold(withoutArgumentNames(text)));

describe.each(CATALOG_LOCALES)('region texts of the %s catalog', locale => {
    const regionTexts = loadLocaleStrings(locale).filter(([key]) => isRegionKey(key));

    it('finds the region texts', () => {
        const keys = regionTexts.map(([key]) => key);
        expect(keys).toEqual(expect.arrayContaining([
            `${locale}/cityOverview.json.councilEyebrow.region`,
            `${locale}/metadata.json.people.keywords.region.0`,
            `${locale}.json.Common.regionBodyType_council`,
            `${locale}.json.Person.regionalGovernor`,
            `${locale}.json.Person.independentRegionalCouncilMember`,
            `${locale}.json.City.supportBadgeOfficialRegion`,
        ]));
    });

    it('has no municipal word', () => {
        const municipal = regionTexts
            .filter(([, text]) => hasMunicipalWord(locale, text))
            .map(([key, text]) => `${key}: ${text}`);
        expect(municipal).toEqual([]);
    });
});

describe('the region keys', () => {
    it.each([
        'el/body.json.aboutPrimary.region',
        'el/metadata.json.people.keywords.region.0',
        'el/x.json.card.region.title',
        'el.json.Common.regionBodyType_council',
        'el.json.Person.regionalGovernor',
        'el.json.Person.governor',
        'el.json.City.supportBadgeOfficialRegion',
    ])('reads %s as a region text', key => {
        expect(isRegionKey(key)).toBe(true);
    });

    it.each(['el/body.json.aboutPrimary.municipality', 'el.json.Person.mayor', 'el/region.json.title'])('reads %s as no region text', key => {
        expect(isRegionKey(key)).toBe(false);
    });
});

describe('the municipal words', () => {
    it.each([
        'Δήμος', 'του δήμου', 'στον δήμο', 'οι δήμοι', 'των δήμων', 'τους δήμους', 'ΔΗΜΟΣ ΑΘΗΝΑΙΩΝ', 'Δήμαρχος', 'Αντιδήμαρχος',
        'του δημάρχου', 'Δημαρχείο', 'Δημοτικό Συμβούλιο', 'ΔΗΜΟΤΙΚΟ ΣΥΜΒΟΥΛΙΟ', 'δημότες',
    ])('finds «%s»', word => {
        expect(hasMunicipalWord('el', word)).toBe(true);
    });

    it.each([
        'Δημόσια διαβούλευση', 'δημοσίευση', 'Ελληνική Δημοκρατία', 'δημιουργία', 'Περιφερειακό Συμβούλιο', 'Αντιπεριφερειάρχης',
    ])('passes «%s»', word => {
        expect(hasMunicipalWord('el', word)).toBe(false);
    });

    it.each(['Municipality', 'municipal council', 'Mayor', 'deputy mayors', 'City Council', 'Town Hall'])('finds "%s"', word => {
        expect(hasMunicipalWord('en', word)).toBe(true);
    });

    it.each(['Regional Council', 'the city', 'Regional Governor'])('passes "%s"', word => {
        expect(hasMunicipalWord('en', word)).toBe(false);
    });

    it.each(['Commune', 'les communes', 'conseil municipal', 'la municipalité', 'Maire :', 'adjoints au maire', 'Hôtel de ville', 'Ville'])(
        'finds «%s»',
        word => {
            expect(hasMunicipalWord('fr', word)).toBe(true);
        },
    );

    it.each(['Conseil régional', 'les communautés', 'Commissions', 'les collectivités', 'Gouverneur régional'])('passes «%s»', word => {
        expect(hasMunicipalWord('fr', word)).toBe(false);
    });

    it.each(['Општина', 'општине', 'Град', 'у граду', 'скупштина града', 'Градска скупштина', 'Градоначелник', 'градоначелнице'])(
        'finds «%s»',
        word => {
            expect(hasMunicipalWord('sr', word)).toBe(true);
        },
    );

    it.each(['Регионална скупштина', 'у региону', 'Гувернер региона', 'грађана', 'заједнице'])('passes «%s»', word => {
        expect(hasMunicipalWord('sr', word)).toBe(false);
    });

    it('reads the text of an argument and not its name', () => {
        expect(hasMunicipalWord('en', '{mayor, select, yes {, regional governor} other {}} {mayor}')).toBe(false);
        expect(hasMunicipalWord('en', '{mayor, select, yes {, mayor} other {}}')).toBe(true);
    });
});

/**
 * The code gives one set of values to both leaves of a pair. A leaf that takes
 * an argument that the code does not give prints the name of the argument.
 * So the two leaves take the same arguments, or the pair is in this list and
 * each call gives the values of both leaves.
 */
const PAIRS_WITH_OWN_ARGUMENTS = [
    // The municipality text takes the bare name, the region text takes the name with its article.
    'el/metadata.json.city.description', 'el/metadata.json.city.ogAlt', 'el/metadata.json.city.author',
    'el/metadata.json.meetings.description', 'el/metadata.json.meetings.ogAlt', 'el/metadata.json.meetings.author',
    'el/metadata.json.people.ogAlt', 'el/metadata.json.people.author',
    'el/metadata.json.parties.description',
    'el/metadata.json.party.description', 'el/metadata.json.party.ogAlt', 'el/metadata.json.party.author',
    'el/metadata.json.consultations.descriptionActive', 'el/metadata.json.consultations.descriptionPast',
    'el/metadata.json.consultations.descriptionNone', 'el/metadata.json.consultations.author',
];

const argumentsOf = (text: string) =>
    [...new Set([...text.matchAll(/\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*[,}]/g)].map(match => match[1]))].sort().join(', ');

describe('the two leaves of a pair', () => {
    const differing = CATALOG_LOCALES.flatMap(locale => {
        const texts = new Map(loadLocaleStrings(locale));
        return [...texts].flatMap(([key, municipal]) => {
            const pair = key.match(/^(.*)\.municipality((?:\.\d+)?)$/);
            if (!pair) return [];
            const region = texts.get(`${pair[1]}.region${pair[2]}`);
            if (region === undefined) return [];
            return argumentsOf(municipal) === argumentsOf(region) ? [] : [`${pair[1]}${pair[2]}`];
        });
    });

    it('take the same arguments', () => {
        expect(differing.sort()).toEqual([...PAIRS_WITH_OWN_ARGUMENTS].sort());
    });

    it('reads the arguments of a message', () => {
        expect(argumentsOf('{count, plural, one {# θέμα} other {# θέματα}} του {cityName}')).toBe('cityName, count');
    });
});

/**
 * A region leaf with the text of its municipal leaf is a text that nobody
 * wrote for a region. A pair can keep one text only when the text is correct
 * for the two kinds. Such a pair is in this list, with the locales where the
 * two leaves are the same. The key is the key of the pair after the locale.
 *
 * A member of a list of keywords is out of the check: `séances` and
 * `local government` are keywords of the two kinds.
 */
const PAIRS_WITH_ONE_TEXT: Record<string, readonly Locale[]> = {
    // The text gives the name of the authority and no word for its kind.
    '/cityOverview.json.searchSubjects': ['en'],
    '/cityOverview.json.subscribedTitle': ['en'],
    '/notificationSignup.json.introTitle': ['en'],
    '/notificationSignup.json.meanwhileMeetingHint': ['en'],
    '/notificationSignup.json.places.locateOutside': ['en'],
    '/notificationSignup.json.places.noResults': ['en'],
    '/notificationSignup.json.places.searchLabel': ['en'],
    '/petition.json.doneLead': ['en'],
    '/petition.json.introTitle': ['en'],
    '/team.json.dialog.wholeCity': ['en'],
    '/team.json.leadCity': ['en'],
    '.json.Common.locationSearchNoResults': ['en'],
    '.json.Common.searchAddressInMunicipality': ['en'],
    '.json.Common.searchAddressPlaceholder': ['en'],
    '.json.Header.canEditAuthority': ['en'],
    // The word is the word of the two kinds: "residents", "Council", "Governing group", "électeur".
    '/cityOverview.json.petitionCount': ['en', 'fr', 'sr'],
    '/cityOverview.json.scopeCouncil': ['en', 'fr', 'sr'],
    '/cityOverview.json.governingParty': ['en', 'sr'],
    '/petition.json.isCitizen': ['fr', 'sr'],
    // The text names the site of the reader, and not the authority.
    '.json.EmbedConfigurator.accentColorHint': ['en', 'sr'],
};

describe('a pair with one text for the two kinds', () => {
    const isKeyword = (pair: string) => /\.keywords\.\d+$/.test(pair);

    const sameText = CATALOG_LOCALES.flatMap(locale => {
        const texts = new Map(loadLocaleStrings(locale));
        return [...texts].flatMap(([key, municipal]) => {
            const pair = key.match(/^(.*)\.municipality((?:\.\d+)?)$/);
            if (!pair || texts.get(`${pair[1]}.region${pair[2]}`) !== municipal) return [];
            const name = `${pair[1]}${pair[2]}`;
            return isKeyword(name) ? [] : [name];
        });
    });

    it('is in the list', () => {
        const listed = Object.entries(PAIRS_WITH_ONE_TEXT).flatMap(([pair, locales]) => locales.map(locale => `${locale}${pair}`));
        expect(sameText.sort()).toEqual(listed.sort());
    });
});
