import { render, screen } from '@testing-library/react';
import { EmbedFooter } from '../EmbedFooter';

const href = (footer: React.ReactElement) => {
    render(footer);
    return screen.getByRole('link', { name: /OpenCouncil/ }).getAttribute('href');
};

describe('EmbedFooter', () => {
    it('links to the city page and names the city', () => {
        expect(href(<EmbedFooter surface="meetings" baseUrl="https://example.test" linkTo="city" cityId="zografou" />))
            .toBe('https://example.test/zografou?utm_source=widget&utm_medium=embed&utm_campaign=meetings&utm_content=zografou');
    });

    it('names the city on a link to the home page', () => {
        expect(href(<EmbedFooter surface="subject" baseUrl="https://example.test" linkTo="home" cityId="zografou" />))
            .toBe('https://example.test/?utm_source=widget&utm_medium=embed&utm_campaign=subject&utm_content=zografou');
    });

    it('links to the home page without a city tag when no city exists', () => {
        expect(href(<EmbedFooter surface="subjects" baseUrl="https://example.test" linkTo="city" cityId={undefined} />))
            .toBe('https://example.test/?utm_source=widget&utm_medium=embed&utm_campaign=subjects');
    });
});
