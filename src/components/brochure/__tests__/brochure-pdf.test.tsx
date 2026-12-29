import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import { BrochurePdf } from '../brochure-pdf';

// @react-pdf/renderer ships ESM only and draws a PDF, not text. The words are what this file checks.
jest.mock('@react-pdf/renderer', () => {
    const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
    const Nothing = () => null;
    return {
        Document: Box, Page: Box, View: Box, Text: Box,
        Image: Nothing, Svg: Nothing, Path: Nothing, Circle: Nothing,
        Font: { register: () => undefined, registerHyphenationCallback: () => undefined },
    };
});

function brochureText(nameMunicipality: string): string {
    const { container } = render(<BrochurePdf data={{
        stats: { municipalityCount: 1, subjectCount: 1, meetingHours: 1 },
        baseUrl: 'https://example.org',
        contactEmail: 'team@example.org',
        contactPhone: '2100000000',
        partners: [],
        city: { id: 'sample', nameMunicipality, adam: '26SYMV000000001' },
    }} />);
    return container.textContent ?? '';
}

describe('BrochurePdf', () => {
    it.each([
        ['Δήμος Παπάγου-Χολαργού', 'στον Δήμο Παπάγου-Χολαργού'],
        ['Περιφέρεια Θεσσαλίας', 'στην Περιφέρεια Θεσσαλίας'],
    ])('names the authority on the cover and in the contract line: %s', (officialName, phrase) => {
        const text = brochureText(officialName);

        expect(text).toContain(`Το OpenCouncil${phrase}`);
        expect(text).toContain(`Το OpenCouncil λειτουργεί ${phrase} με σύμβαση με ΑΔΑΜ 26SYMV000000001.`);
    });
});
