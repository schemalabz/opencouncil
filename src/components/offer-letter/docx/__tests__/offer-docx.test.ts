import { Packer } from 'docx';
import type { Document } from 'docx';
import { buildTechnicalDescriptionDoc } from '../TechnicalDescriptionDocx';
import { buildFinancialOfferDoc } from '../FinancialOfferDocx';
import { buildTechnicalOfferDoc } from '../TechnicalOfferDocx';
import { CONTENT_WIDTH, FONT, PAGE_MARGIN, PAGE_WIDTH } from '../shared';
import type { OfferInZone } from '@/lib/offers/state';
import { makeOffer } from '../../../../../tests/helpers/builders';
import { docxPart } from '../../../../../tests/helpers/docx';
import { MACHINE_ZONES, onMachineIn } from '../../../../../tests/helpers/machineZone';

const offer = { ...makeOffer({
    id: 'offer1',
    cityId: 'chania',
    type: 'pilot',
    version: 3,
    startDate: new Date('2026-09-01'),
    endDate: new Date('2027-08-31'),
    recipientName: 'Δήμο Χανίων',
    platformPrice: 1200,
    ingestionPerHourPrice: 50,
    hoursToIngest: 100,
    hoursToGuarantee: 50,
    discountPercentage: 10,
    correctnessGuarantee: true,
    equipmentRentalPrice: 200,
    equipmentRentalName: 'Εξοπλισμός',
    equipmentRentalDescription: 'Κάμερες και μικρόφωνα',
    physicalPresenceHours: 150,
}), timeZone: 'Europe/Athens' };

const params = {
    projectName: 'ΜΑΓΝΗΤΟΣΚΟΠΗΣΗ ΚΑΙ ΚΑΤΑΧΩΡΗΣΗ',
    studyNumber: '93/2025',
    protocolNumber: '22201',
    cpv: '72400000-4 (Υπηρεσίες διαδικτύου)',
};

async function parts(doc: Document): Promise<{ document: string; styles: string }> {
    const packed = await Packer.toBuffer(doc);
    return { document: await docxPart(packed), styles: await docxPart(packed, 'word/styles.xml') };
}

const documents: [string, () => Document | Promise<Document>][] = [
    ['Τεχνική Περιγραφή', () => buildTechnicalDescriptionDoc(offer)],
    ['Οικονομική Προσφορά', () => buildFinancialOfferDoc(offer, params)],
    ['Τεχνική Προσφορά', () => buildTechnicalOfferDoc(offer, params)],
];

describe.each(documents)('%s', (_name, build) => {
    // Word autofits tables and picks a theme font for anything the document
    // leaves unset; Pages and Google Docs lay out from the declared grid and
    // fall back to their own defaults. Anything left implicit renders
    // differently there, so the documents have to spell it out.
    it('pins the A4 page geometry the column widths are derived from', async () => {
        const { document } = await parts(await build());

        expect(document).toContain(`<w:pgSz w:w="${PAGE_WIDTH}"`);
        expect(document).toContain(`w:left="${PAGE_MARGIN}"`);
    });

    it('names the font on the document defaults and on every heading', async () => {
        const { styles } = await parts(await build());

        const fontDeclarations = [...styles.matchAll(/<w:rFonts [^>]*w:ascii="([^"]+)"/g)];
        expect(fontDeclarations.length).toBeGreaterThanOrEqual(4); // defaults + 3 headings
        for (const declaration of fontDeclarations) {
            expect(declaration[1]).toBe(FONT);
        }
    });

    // Word substitutes its own built-ins for styles a document references but
    // never defines. Pages improvises instead: unstyled paragraphs took on the
    // formatting of whatever preceded them and their alignment and spacing were
    // dropped, so every style a paragraph or another style points at has to
    // exist in styles.xml.
    it('defines every style it references', async () => {
        const { document, styles } = await parts(await build());

        const defined = new Set([...styles.matchAll(/w:styleId="([^"]+)"/g)].map(m => m[1]));
        const referenced = [
            ...styles.matchAll(/<w:(?:basedOn|next|link) w:val="([^"]+)"\/>/g),
            ...document.matchAll(/<w:pStyle w:val="([^"]+)"\/>/g),
        ].map(m => m[1]);

        expect([...new Set(referenced)].filter(id => !defined.has(id))).toEqual([]);
        expect(defined.has('Normal')).toBe(true);
    });

    // OOXML complex types are xsd:sequence, and w:rFonts has to come first in a
    // w:rPr. docx 9.1.1 emitted it last, which Word tolerated and Pages did not
    // — every font declaration in styles.xml was dropped there, so the documents
    // rendered in the reader's own faces. Guards against a downgrade or a
    // regression in the library reintroducing it.
    it('declares the font before the properties that must follow it', async () => {
        const { styles } = await parts(await build());

        const runProperties = [...styles.matchAll(/<w:rPr>([\s\S]*?)<\/w:rPr>/g)].map(m => m[1]);
        const withFont = runProperties.filter(rPr => rPr.includes('<w:rFonts'));
        expect(withFont.length).toBeGreaterThan(0);
        for (const rPr of withFont) {
            const order = [...rPr.matchAll(/<w:(rFonts|b|i|color|sz|szCs|u)[ />]/g)].map(m => m[1]);
            expect(order[0]).toBe('rFonts');
        }
    });

    it('gives every paragraph an explicit style', async () => {
        const { document } = await parts(await build());

        const paragraphs = [...document.matchAll(/<w:p>(?:<w:pPr>(.*?)<\/w:pPr>)?/g)];
        expect(paragraphs.length).toBeGreaterThan(0);
        expect(paragraphs.filter(p => !p[1]?.includes('w:pStyle'))).toEqual([]);
    });

    it('turns off the italics the apps’ built-in heading styles apply', async () => {
        const { styles } = await parts(await build());

        for (const level of [1, 2, 3]) {
            const style = styles.match(
                new RegExp(`<w:style [^>]*w:styleId="Heading${level}".*?</w:style>`, 's')
            );
            expect(style).not.toBeNull();
            expect(style![0]).toContain('<w:i w:val="false"/>');
        }
    });
});

describe('budget table', () => {
    it('declares a fixed grid spanning the text column', async () => {
        const { document } = await parts(buildTechnicalDescriptionDoc(offer));

        const grid = [...document.matchAll(/<w:gridCol w:w="(\d+)"\/>/g)].map(col =>
            Number(col[1])
        );
        expect(grid).toHaveLength(7);
        expect(grid.reduce((sum, width) => sum + width, 0)).toBe(CONTENT_WIDTH);
        expect(document).toContain('<w:tblLayout w:type="fixed"/>');
    });
});

describe('technical description text', () => {
    it('lets every collective body use the hours, and names the open-source software', async () => {
        const { document } = await parts(buildTechnicalDescriptionDoc(offer));

        expect(document).toContain('οποιουδήποτε συλλογικού οργάνου του δήμου');
        expect(document).toContain('github.com/schemalabz/opencouncil');
    });

    it('asks for a payment per quarter from version 5', async () => {
        const { document } = await parts(buildTechnicalDescriptionDoc({ ...offer, version: 5 }));

        expect(document).toContain('ανά τρίμηνο');
        expect(document).not.toContain('δύο ισόποσες δόσεις');
    });

    it('names one payment when a version 5 offer is too short for a second one', async () => {
        const short = { ...offer, version: 5, endDate: new Date('2026-11-30') };
        const { document } = await parts(buildTechnicalDescriptionDoc(short));

        expect(document).toContain('σε μία δόση');
        expect(document).not.toContain('ανά τρίμηνο');
    });

    it('keeps two payments for an offer of an earlier version', async () => {
        const { document } = await parts(buildTechnicalDescriptionDoc({ ...offer, version: 4 }));

        expect(document).toContain('δύο ισόποσες δόσεις');
        expect(document).not.toContain('ανά τρίμηνο');
    });

    it('describes consultations as a feature, not as a pilot', async () => {
        const { document } = await parts(buildTechnicalDescriptionDoc(offer));

        expect(document).toContain('Διαβουλεύσεις κανονιστικών πράξεων');
        expect(document).not.toContain('Πιλοτικ');
    });
});

describe.each(MACHINE_ZONES)('the duration in the technical description, on a machine in %s', (machineZone) => {
    onMachineIn(machineZone);
    afterEach(() => jest.useRealTimers());

    it.each([
        ['Europe/Athens', '2026-12-31T21:59:59Z', '2026-12-31T22:00:00Z'],
        ['America/Toronto', '2027-01-01T04:59:59Z', '2027-01-01T05:00:00Z'],
        // Midnight in Tokyo is the day before in Athens.
        ['Asia/Tokyo', '2026-12-31T14:59:59Z', '2026-12-31T15:00:00Z'],
    ])('names the first and the last day of a city in %s until the contract starts', async (timeZone, beforeStart, start) => {
        const contract = { ...makeOffer({ startDay: '2027-01-01', endDay: '2027-12-31', timeZone }), timeZone };
        const textAt = async (now: string) => {
            jest.useFakeTimers({ now: new Date(now), doNotFake: ['setTimeout', 'setImmediate', 'nextTick', 'queueMicrotask'] });
            return (await parts(buildTechnicalDescriptionDoc(contract))).document;
        };
        expect(await textAt(beforeStart)).toContain('ορίζεται η 1 Ιανουαρίου 2027, και η σύμβαση έχει διάρκεια 12 μηνών (έως 31 Δεκεμβρίου 2027)');
        expect(await textAt(start)).toContain('ορίζεται η ημέρα υπογραφής της');
    });
});

describe('one-hour minimum charge of physical presence', () => {
    const term = 'Ελάχιστη χρέωση μίας ώρας ανά συνεδρίαση';
    const withMinimum = { ...offer, physicalPresenceMinimumCharge: true };

    it.each(documents.map(([name]) => name))('%s states the term when the offer has it', async name => {
        const builders: Record<string, (o: OfferInZone) => Document | Promise<Document>> = {
            'Τεχνική Περιγραφή': o => buildTechnicalDescriptionDoc(o),
            'Οικονομική Προσφορά': o => buildFinancialOfferDoc(o, params),
            'Τεχνική Προσφορά': o => buildTechnicalOfferDoc(o, params),
        };

        expect((await parts(await builders[name](withMinimum))).document).toContain(term);
        expect((await parts(await builders[name](offer))).document).not.toContain(term);
    });

    it('does not state the term without physical presence', async () => {
        const noPresence = { ...withMinimum, physicalPresenceHours: null };

        expect((await parts(buildTechnicalDescriptionDoc(noPresence))).document).not.toContain(term);
    });
});

describe('the recipient of the offer', () => {
    it.each([
        ['Δήμο Δείγματος', 'προς το Δήμο Δείγματος για το έργο', 'Υπηρεσιών του Δήμου Δείγματος.'],
        ['Δήμος Δείγματος', 'προς το Δήμο Δείγματος για το έργο', 'Υπηρεσιών του Δήμου Δείγματος.'],
        ['Περιφέρεια Δείγματος', 'προς την Περιφέρεια Δείγματος για το έργο', 'Υπηρεσιών της Περιφέρειας Δείγματος.'],
    ])('reads correctly after the articles: %s', async (recipientName, accusative, genitive) => {
        const { document } = await parts(await buildFinancialOfferDoc({ ...offer, recipientName }, params));
        const text = document.replace(/<[^>]+>/g, '');
        expect(text).toContain(accusative);
        expect(text).toContain(genitive);
    });
});
