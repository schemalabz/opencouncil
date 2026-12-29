import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import type { OfferInZone } from '@/lib/offers/state';
import { makeOffer } from '../../../../tests/helpers/builders';
import OfferLetter from '../offer-letter';
import { OfferPdfDocument } from '../offer-pdf';

// The layout engine is ESM and draws bytes. The test reads the text that the document gives to it.
jest.mock('@react-pdf/renderer', () => {
    const element = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
    const nothing = () => null;
    return {
        Document: element, Page: element, View: element, Text: element, Link: element, Svg: element,
        Image: nothing, Path: nothing, Circle: nothing,
        Font: { register: jest.fn(), registerHyphenationCallback: jest.fn() },
    };
});

const readers = [
    ['the page', (offer: OfferInZone) => <OfferLetter offer={offer} />],
    ['the PDF', (offer: OfferInZone) => <OfferPdfDocument offer={offer} baseUrl="https://example.com" />],
] as const;

describe.each(readers)('the recipient on %s of an offer letter', (_name, render) => {
    it.each([
        ['Δήμος Δείγματος', 'για τον Δήμο Δείγματος'],
        ['Δήμο Δείγματος', 'για τον Δήμο Δείγματος'],
        ['Περιφέρεια Δείγματος', 'για την Περιφέρεια Δείγματος'],
    ])('reads correctly after its article: %s', (recipientName, sentence) => {
        const text = renderToString(render({ ...makeOffer({ recipientName }), timeZone: 'Europe/Athens' }))
            .replace(/<!-- -->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        expect(text).toContain(`Ενημέρωση για οικονομική προσφορά ${sentence}`);
    });
});
