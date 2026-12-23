import type { Offer } from '@prisma/client';
import { offerGrammar } from '../display';

const offerTo = (recipientName: string) => ({ recipientName }) as Offer;

describe('the grammar of an offer', () => {
    it('gives the forms of a municipality', () => {
        expect(offerGrammar(offerTo('Δήμος Χανίων'))).toEqual({
            isRegion: false,
            authorityType: 'municipality',
            nominative: 'ο δήμος',
            articleAcc: 'τον',
            accusative: 'το',
            def: 'τον δήμο',
            possessive: 'του δήμου',
            possessivePronoun: 'του',
            demonym: 'δημότες',
            bodyAdj: 'δημοτικού',
        });
    });

    it('gives the forms of a region to a recipient that is a region', () => {
        expect(offerGrammar(offerTo('Περιφέρεια Αττικής'))).toEqual({
            isRegion: true,
            authorityType: 'region',
            nominative: 'η περιφέρεια',
            articleAcc: 'την',
            accusative: 'την',
            def: 'την περιφέρεια',
            possessive: 'της περιφέρειας',
            possessivePronoun: 'της',
            demonym: 'πολίτες',
            bodyAdj: 'περιφερειακού',
        });
    });
});
