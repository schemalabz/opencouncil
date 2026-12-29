import { AdministrativeBodyType, AuthorityType } from '@prisma/client';
import {
    authorityAllowsBodyType, authorityHasDocument, authorityKey, authorityMeetingKindNeedsReview,
    authorityRequiresMeetingBody, isRegion, officialNameForms, recipientNameForms,
    proposedOfficialName, proposedOfficialNameEn, REGION_BODY_TYPES,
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

describe('the official name inside a Greek sentence', () => {
    it.each([
        ['Δήμος Αθηναίων', 'municipality', { feminine: false, accusative: 'Δήμο Αθηναίων', genitive: 'Δήμου Αθηναίων' }],
        ['Δήμος Παπάγου-Χολαργού', 'municipality', { feminine: false, accusative: 'Δήμο Παπάγου-Χολαργού', genitive: 'Δήμου Παπάγου-Χολαργού' }],
        ['Δήμος Ξυλοκάστρου - Ευρωστίνης', 'municipality', { feminine: false, accusative: 'Δήμο Ξυλοκάστρου - Ευρωστίνης', genitive: 'Δήμου Ξυλοκάστρου - Ευρωστίνης' }],
        ['Περιφέρεια Θεσσαλίας', 'region', { feminine: true, accusative: 'Περιφέρεια Θεσσαλίας', genitive: 'Περιφέρειας Θεσσαλίας' }],
    ] as const)('changes only the word of the kind: %s', (officialName, authorityType, forms) => {
        expect(officialNameForms(officialName, authorityType)).toEqual(forms);
    });

    it.each([
        ['Χαλανδρίου', 'municipality', { feminine: false, accusative: 'Δήμο Χαλανδρίου', genitive: 'Δήμου Χαλανδρίου' }],
        ['Θεσσαλίας', 'region', { feminine: true, accusative: 'Περιφέρεια Θεσσαλίας', genitive: 'Περιφέρειας Θεσσαλίας' }],
    ] as const)('adds the word of the kind to a name without it: %s', (officialName, authorityType, forms) => {
        expect(officialNameForms(officialName, authorityType)).toEqual(forms);
    });

    it('follows the word of the name when the kind of the row disagrees', () => {
        expect(officialNameForms('Περιφέρεια Θεσσαλίας', 'municipality'))
            .toEqual({ feminine: true, accusative: 'Περιφέρεια Θεσσαλίας', genitive: 'Περιφέρειας Θεσσαλίας' });
    });
});

describe('the recipient of an offer inside a Greek sentence', () => {
    it.each([
        ['Δήμος Δείγματος', { feminine: false, accusative: 'Δήμο Δείγματος', genitive: 'Δήμου Δείγματος' }],
        ['Δήμο Δείγματος', { feminine: false, accusative: 'Δήμο Δείγματος', genitive: 'Δήμου Δείγματος' }],
        ['Περιφέρεια Θεσσαλίας', { feminine: true, accusative: 'Περιφέρεια Θεσσαλίας', genitive: 'Περιφέρειας Θεσσαλίας' }],
    ])('reads the nominative and the accusative: %s', (recipientName, forms) => {
        expect(recipientNameForms(recipientName)).toEqual(forms);
    });

    it.each(['Σύνδεσμος Δήμων', 'Δήμοςχωρίς κενό', 'City of Sample'])('keeps a name of another kind: %s', recipientName => {
        expect(recipientNameForms(recipientName)).toEqual({ feminine: false, accusative: recipientName, genitive: recipientName });
    });
});
