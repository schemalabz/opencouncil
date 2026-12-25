import { AdministrativeBodyType, AuthorityType } from '@prisma/client';
import {
    authorityAllowsBodyType, authorityHasDocument, authorityKey, authorityMeetingKindNeedsReview,
    authorityRequiresMeetingBody, isRegion,
    proposedOfficialName, proposedOfficialNameEn, REGION_BODY_TYPES, AUTHORITY_TYPES, toAuthorityType,
    AUTHORITY_FORMS_EL, authorityNounEl, authorityWithShortNameEl, officialNameEl, toAuthorityEl, withCapital,
} from '../authority';

describe('the kind of a local authority (#993)', () => {
    it.each([
        ['a municipality', false, { authorityType: AuthorityType.municipality }],
        ['a region', true, { authorityType: AuthorityType.region }],
    ])('%s: is a region %s', (_name, region, city) => {
        expect(isRegion(city)).toBe(region);
    });

    it('reads no city as not a region', () => {
        expect(isRegion(null)).toBe(false);
        expect(isRegion(undefined)).toBe(false);
    });

    it.each(Object.values(AuthorityType))('picks the %s variant of a message', authorityType => {
        expect(authorityKey('introTitle', { authorityType })).toBe(`introTitle.${authorityType}`);
    });

    it('lists every kind, the municipality first', () => {
        expect([...AUTHORITY_TYPES].sort()).toEqual(Object.values(AuthorityType).sort());
        expect(AUTHORITY_TYPES[0]).toBe('municipality');
    });

    it.each(Object.values(AuthorityType))('reads the URL value %s as a kind', authorityType => {
        expect(toAuthorityType(authorityType)).toBe(authorityType);
    });

    it.each([undefined, '', 'prefecture', 'toString'])('reads the URL value %p as no kind', value => {
        expect(toAuthorityType(value)).toBeUndefined();
    });

    it.each(Object.values(AdministrativeBodyType))('lets a municipality have a %s', type => {
        expect(authorityAllowsBodyType({ authorityType: 'municipality' }, type)).toBe(true);
    });

    it.each([
        ['council', true],
        ['committee', true],
        ['community', false],
        ['youthCouncil', false],
    ] as const)('a region and a %s: allowed %s', (type, allowed) => {
        expect(authorityAllowsBodyType({ authorityType: 'region' }, type)).toBe(allowed);
    });

    it('covers every body type in the two cases above', () => {
        expect(Object.values(AdministrativeBodyType).sort()).toEqual(['committee', 'community', 'council', 'youthCouncil']);
        expect([...REGION_BODY_TYPES]).toEqual(['council', 'committee']);
    });
});

describe('the documents of a local authority (#993)', () => {
    it('gives a municipality every document', () => {
        expect(authorityHasDocument({ authorityType: 'municipality' }, 'minutes')).toBe(true);
        expect(authorityHasDocument({ authorityType: 'municipality' }, 'transcript')).toBe(true);
    });

    it('gives a region its transcript and no minutes', () => {
        expect(authorityHasDocument({ authorityType: 'region' }, 'transcript')).toBe(true);
        expect(authorityHasDocument({ authorityType: 'region' }, 'minutes')).toBe(false);
    });
});

describe('the body of a meeting of a local authority (#993)', () => {
    it.each([
        ['a municipality', false, { authorityType: AuthorityType.municipality }],
        ['a region', true, { authorityType: AuthorityType.region }],
    ])('%s: each meeting must name its body %s', (_name, required, city) => {
        expect(authorityRequiresMeetingBody(city)).toBe(required);
    });
});

describe('the kind of a meeting of a local authority (#993)', () => {
    it.each([
        ['a municipality', false, { authorityType: AuthorityType.municipality }],
        ['a region', true, { authorityType: AuthorityType.region }],
    ])('%s: a person must review the kind from the invitation %s', (_name, review, city) => {
        expect(authorityMeetingKindNeedsReview(city)).toBe(review);
    });
});

describe('the official name that the city form proposes (#993)', () => {
    it('keeps the proposal of a municipality as it was', () => {
        expect(proposedOfficialName('municipality', 'Χανιά')).toBe('Δήμος Χανιά');
        expect(proposedOfficialNameEn('municipality', 'Chania')).toBe('Municipality of Chania');
    });

    it('names a region a region', () => {
        // The form gives the short name, which is in the nominative. A person corrects the case.
        expect(proposedOfficialName('region', 'Θεσσαλία')).toBe('Περιφέρεια Θεσσαλία');
        expect(proposedOfficialNameEn('region', 'Thessaly')).toBe('Region of Thessaly');
    });
});

describe('the Greek forms of an authority (#994)', () => {
    it('has the forms of each kind', () => {
        expect(Object.keys(AUTHORITY_FORMS_EL).sort()).toEqual(Object.values(AuthorityType).sort());
    });

    it.each([
        ['municipality', 'nominative', 'ο δήμος'],
        ['municipality', 'genitive', 'του δήμου'],
        ['municipality', 'accusative', 'τον δήμο'],
        ['region', 'nominative', 'η περιφέρεια'],
        ['region', 'genitive', 'της περιφέρειας'],
        ['region', 'accusative', 'την περιφέρεια'],
    ] as const)('gives the noun of a %s with its article in the %s', (authorityType, grammaticalCase, expected) => {
        expect(authorityNounEl(authorityType, grammaticalCase)).toBe(expected);
    });

    it('gives the noun a capital letter and leaves the article as it is', () => {
        expect(authorityNounEl('municipality', 'accusative', { capital: true })).toBe('τον Δήμο');
        expect(authorityNounEl('region', 'genitive', { capital: true })).toBe('της Περιφέρειας');
    });

    it('gives the noun alone for a label', () => {
        expect(authorityNounEl('municipality', 'nominative', { capital: true, article: false })).toBe('Δήμος');
        expect(authorityNounEl('region', 'nominative', { capital: true, article: false })).toBe('Περιφέρεια');
    });

    it('gives a capital letter to a form that opens a sentence', () => {
        expect(withCapital(officialNameEl({ authorityType: 'region', name_municipality: 'Περιφέρεια Αττικής' }, 'nominative')))
            .toBe('Η Περιφέρεια Αττικής');
    });

    it.each([
        ['municipality', 'Δήμος Χανίων', 'nominative', 'ο Δήμος Χανίων'],
        ['municipality', 'Δήμος Χανίων', 'genitive', 'του Δήμου Χανίων'],
        ['municipality', 'Δήμος Παπάγου - Χολαργού', 'accusative', 'τον Δήμο Παπάγου - Χολαργού'],
        ['region', 'Περιφέρεια Αττικής', 'nominative', 'η Περιφέρεια Αττικής'],
        ['region', 'Περιφέρεια Αττικής', 'genitive', 'της Περιφέρειας Αττικής'],
        ['region', 'Περιφέρεια Αττικής', 'accusative', 'την Περιφέρεια Αττικής'],
    ] as const)('inflects the first word of the official name of a %s: %s in the %s', (authorityType, name_municipality, grammaticalCase, expected) => {
        expect(officialNameEl({ authorityType, name_municipality }, grammaticalCase)).toBe(expected);
    });

    it('never gives a region the article or the noun of a municipality', () => {
        for (const grammaticalCase of ['nominative', 'genitive', 'accusative'] as const) {
            expect(officialNameEl({ authorityType: 'region', name_municipality: 'Περιφέρεια Αττικής' }, grammaticalCase))
                .not.toMatch(/Δήμο|^ο |^του |^τον /);
        }
    });

    // "Για Χανιά" and "συνεδριάσεις Ville de Paris" are not sentences: the
    // noun goes before a name that does not open with it.
    it('puts the noun before a name that does not open with it', () => {
        expect(officialNameEl({ authorityType: 'municipality', name_municipality: 'Χανιά' }, 'accusative')).toBe('τον Δήμο Χανιά');
        expect(officialNameEl({ authorityType: 'municipality', name_municipality: 'Ville de Paris' }, 'genitive')).toBe('του Δήμου Ville de Paris');
        expect(officialNameEl({ authorityType: 'region', name_municipality: 'Κρήτη' }, 'nominative')).toBe('η Περιφέρεια Κρήτη');
    });

    // A municipality keeps the text from before regions: "στον Δήμο {short name}".
    it('names a municipality by its short name and a region by its official name', () => {
        const chania = { authorityType: 'municipality', name_municipality: 'Δήμος Χανίων' } as const;
        const attica = { authorityType: 'region', name_municipality: 'Περιφέρεια Αττικής' } as const;
        expect(`σ${authorityWithShortNameEl(chania, 'Χανιά', 'accusative')}`).toBe('στον Δήμο Χανιά');
        expect(authorityWithShortNameEl(chania, 'Χανιά', 'nominative', { article: false })).toBe('Δήμος Χανιά');
        expect(`σ${authorityWithShortNameEl(attica, 'Αττική', 'accusative')}`).toBe('στην Περιφέρεια Αττικής');
        expect(authorityWithShortNameEl(attica, 'Αττική', 'nominative', { article: false })).toBe('Περιφέρεια Αττικής');
    });

    it('joins the preposition to the article of the kind', () => {
        expect(toAuthorityEl('municipality')).toBe('στον δήμο');
        expect(toAuthorityEl('municipality', { capital: true })).toBe('στον Δήμο');
        expect(toAuthorityEl('region', { capital: true })).toBe('στην Περιφέρεια');
    });
});
