import { getOfferCostBreakdown, offerGrammar } from '../display';
import { makeOffer } from '../../../../tests/helpers/builders';

describe('the recipient in the sentences of the offer letter', () => {
    it.each([
        ['Δήμος Δείγματος', 'τον', 'Δήμο Δείγματος'],
        ['Δήμο Δείγματος', 'τον', 'Δήμο Δείγματος'],
        ['Περιφέρεια Δείγματος', 'την', 'Περιφέρεια Δείγματος'],
    ])('follows its article: %s', (recipientName, articleAcc, recipientAcc) => {
        const offer = { ...makeOffer({ recipientName, discountPercentage: 10 }), timeZone: 'Europe/Athens' };
        expect(offerGrammar(offer)).toMatchObject({ articleAcc, recipientAcc });
        expect(getOfferCostBreakdown(offer).discountLabel).toContain(` ${recipientAcc} (10%)`);
    });
});
