import { renderToString } from 'react-dom/server';
import { makeOffer } from '../../../../tests/helpers/builders';
import { inMachineZone, MACHINE_ZONES } from '../../../../tests/helpers/machineZone';
import OfferLetter from '../offer-letter';

// React logs a hydration error when the page of the server and the page of the browser differ.
describe('the offer letter', () => {
    afterEach(() => jest.useRealTimers());

    it.each([
        ['Europe/Athens', '2027-12-31T21:59:59Z'],
        ['America/Toronto', '2028-01-01T04:59:59Z'],
        // Midnight in Tokyo is the day before in Athens.
        ['Asia/Tokyo', '2027-12-31T14:59:59Z'],
    ])('has the same dates on a server and in a browser of any zone, for a city in %s', (timeZone, lastInstant) => {
        jest.useFakeTimers({ now: new Date(lastInstant) });
        const offer = { ...makeOffer({ startDay: '2027-01-01', endDay: '2027-12-31', timeZone, version: 5 }), timeZone };
        const [page, ...others] = MACHINE_ZONES.map(zone => inMachineZone(zone, () => renderToString(<OfferLetter offer={offer} />)));

        for (const other of others) expect(other).toBe(page);
        expect(page).toContain('Σε ισχύ');
        for (const day of ['1 Ιανουαρίου 2027', '31 Δεκεμβρίου 2027', '12 Μαρτίου 2027', '11 Ιουνίου 2027', '10 Σεπτεμβρίου 2027', '10 Δεκεμβρίου 2027']) {
            expect(page).toContain(day);
        }
    });

    it.each(['Europe/Athens', 'America/Toronto', 'Asia/Tokyo'])('names the first day of a contract that did not start, for a city in %s', (timeZone) => {
        jest.useFakeTimers({ now: new Date('2026-12-10T12:00:00Z') });
        const offer = { ...makeOffer({ startDay: '2027-01-01', endDay: '2027-12-31', timeZone }), timeZone };
        for (const zone of MACHINE_ZONES) {
            expect(inMachineZone(zone, () => renderToString(<OfferLetter offer={offer} />))).toContain('Ξεκινά 1 Ιανουαρίου 2027');
        }
    });
});
