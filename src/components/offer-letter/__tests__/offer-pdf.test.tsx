import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { makeOffer } from '../../../../tests/helpers/builders';
import { inMachineZone, MACHINE_ZONES } from '../../../../tests/helpers/machineZone';
import { OfferPdfDocument } from '../offer-pdf';

// The layout engine is ESM and draws glyphs. The test reads the text that the document gives to it.
jest.mock('@react-pdf/renderer', () => {
    const element = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
    const nothing = () => null;
    return {
        Document: element, Page: element, View: element, Text: element, Link: element, Svg: element,
        Image: nothing, Path: nothing, Circle: nothing,
        Font: { register: jest.fn(), registerHyphenationCallback: jest.fn() },
    };
});

describe('the PDF of an offer letter', () => {
    const textOf = (offer: Parameters<typeof OfferPdfDocument>[0]['offer'], machineZone: string) => inMachineZone(machineZone, () =>
        renderToString(<OfferPdfDocument offer={offer} baseUrl="https://example.com" />)).replace(/<!-- -->/g, '');

    // Midnight in Tokyo is the day before in Athens. Midnight in Toronto is the same day.
    describe.each(['Europe/Athens', 'America/Toronto', 'Asia/Tokyo'])('for a city in %s', (timeZone) => {
        const offer = {
            // 00:30 on 11 December in Athens, and 17:30 on 10 December in Toronto.
            ...makeOffer({ startDay: '2027-01-01', endDay: '2027-12-31', timeZone, version: 5, createdAt: new Date('2026-12-10T22:30:00Z') }),
            timeZone,
        };

        it.each(MACHINE_ZONES)('has the days of the city, on a machine in %s', (machineZone) => {
            const text = textOf(offer, machineZone);
            expect(text).toContain('1 Ιανουαρίου 2027 — 31 Δεκεμβρίου 2027');
            expect(text.match(/\dη δόση · [^<]+/g)).toEqual([
                '1η δόση · 12 Μαρτίου 2027', '2η δόση · 11 Ιουνίου 2027', '3η δόση · 10 Σεπτεμβρίου 2027', '4η δόση · 10 Δεκεμβρίου 2027',
            ]);
        });

        it.each(MACHINE_ZONES)('has the day in Greece on which the offer was made, on a machine in %s', (machineZone) => {
            expect(textOf(offer, machineZone)).toContain('11 ΔΕΚΕΜΒΡΙΟΥ 2026');
        });
    });
});
