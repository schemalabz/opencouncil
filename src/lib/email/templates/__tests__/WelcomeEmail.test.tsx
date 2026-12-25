import { renderToStaticMarkup } from 'react-dom/server';
import { WelcomeEmail } from '../WelcomeEmail';

describe('the welcome email', () => {
    it('names the municipality alone when the reader followed no region', () => {
        const html = renderToStaticMarkup(WelcomeEmail({ userName: 'Μαρία', cityName: 'Δήμος Λαρισαίων' }));
        expect(html).toContain('για <strong>Δήμος Λαρισαίων</strong>.');
    });

    it('names the municipality and the region that the reader followed with it (#994)', () => {
        const html = renderToStaticMarkup(WelcomeEmail({ userName: 'Μαρία', cityName: 'Δήμος Λαρισαίων', regionName: 'Περιφέρεια Θεσσαλίας' }));
        expect(html).toContain('για <strong>Δήμος Λαρισαίων</strong> και <strong>Περιφέρεια Θεσσαλίας</strong>.');
    });
});
