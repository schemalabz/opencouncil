import { renderToStaticMarkup } from 'react-dom/server';
import { HighlightCompleteEmail, highlightCompleteCopy } from '../HighlightCompleteEmail';

const props = {
    userName: 'Μαρία',
    highlightTitle: 'Αντιπλημμυρικά',
    meetingName: 'Περιφερειακό Συμβούλιο · 10 Μαρτίου 2026',
    cityName: 'Αττική',
    duration: '1:30',
    highlightUrl: 'https://opencouncil.gr/attica/mar10_2026/highlights/h1',
    status: 'success' as const,
    locale: 'el',
};

describe('the highlight email (#994)', () => {
    it('labels the row of a municipality as a municipality', () => {
        const html = renderToStaticMarkup(HighlightCompleteEmail({ ...props, cityName: 'Χανιά', authorityType: 'municipality' }));
        expect(html).toContain('Δήμος');
        expect(html).not.toContain('Περιφέρεια');
    });

    it('labels the row of a region as a region', () => {
        const html = renderToStaticMarkup(HighlightCompleteEmail({ ...props, authorityType: 'region' }));
        expect(html).toContain('Περιφέρεια');
        expect(html).not.toContain('Δήμος');
    });

    it.each(['el', 'en', 'fr', 'sr'])('has a label of its own for a region in %s', (locale) => {
        const { labelCity } = highlightCompleteCopy(locale);
        expect(labelCity.region).not.toBe(labelCity.municipality);
    });
});
