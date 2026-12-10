import { el } from 'date-fns/locale';
import { formatInTimeZone } from 'date-fns-tz';
import { AlignmentType, BorderStyle, HeadingLevel, ImageRun, Paragraph, Table, TableCell, TableRow, TextRun, VerticalAlign, WidthType } from 'docx';
import type { MinutesData } from '@/lib/minutes/types';
import { getRealmDomain } from '@/lib/realm';
import { block, type Choice, type ChoiceValue, type DocxElement } from '../block';
import { fetchImage, getOpenCouncilLogo, scaleImage, type FetchedImage } from '../docx/images';
import { BRANDING_FONT, FONT_SIZE, stripDiacritics } from '../docx/style';

const separator = () => new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 300, after: 300 },
    children: [new TextRun({
        text: '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
        color: 'CCCCCC',
        size: FONT_SIZE.BODY,
    })],
});

const FORM = {
    label: { el: 'Μορφή', en: 'Form' },
    options: [
        { value: 'coverPage', label: { el: 'Εξώφυλλο σε δική του σελίδα', en: 'A cover page of its own' } },
        { value: 'heading', label: { el: 'Τίτλος στην αρχή της πρώτης σελίδας', en: 'A title at the top of the first page' } },
    ],
} as const satisfies Choice;

/** The logo of the municipality, scaled to fit a square of `side` points with its aspect ratio. */
function logoParagraph(logo: FetchedImage, side: number): Paragraph {
    return new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [new ImageRun({
            data: logo.data,
            transformation: scaleImage(logo.data, logo.type, side, side),
            type: logo.type,
        })],
    });
}

/** The municipality and the body. */
function authorityLines(data: MinutesData): Paragraph[] {
    const paragraphs: Paragraph[] = [];

    // Municipality name — uppercase without accents (Greek typographic convention)
    paragraphs.push(new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 120 },
        children: [new TextRun({
            text: stripDiacritics(data.city.name_municipality.toUpperCase()),
            size: FONT_SIZE.SUBTITLE,
            bold: true,
        })],
    }));

    if (data.administrativeBody) {
        paragraphs.push(new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 200 },
            children: [new TextRun({
                text: data.administrativeBody.name,
                size: FONT_SIZE.SUBTITLE,
            })],
        }));
    }

    return paragraphs;
}

/** «ΠΡΑΚΤΙΚΑ ΣΥΝΕΔΡΙΑΣΗΣ», the name of the meeting and its date. */
function meetingLines(data: MinutesData): Paragraph[] {
    const meetingDate = new Date(data.meeting.dateTime);
    const paragraphs: Paragraph[] = [];

    paragraphs.push(new Paragraph({
        heading: HeadingLevel.HEADING_1,
        alignment: AlignmentType.CENTER,
        spacing: { after: 200 },
        children: [new TextRun({
            text: 'ΠΡΑΚΤΙΚΑ ΣΥΝΕΔΡΙΑΣΗΣ',
            size: FONT_SIZE.TITLE,
            bold: true,
        })],
    }));

    paragraphs.push(new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 200 },
        children: [new TextRun({
            text: data.meeting.name,
            size: FONT_SIZE.SUBTITLE,
            bold: true,
        })],
    }));

    paragraphs.push(new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 200 },
        children: [new TextRun({
            text: formatInTimeZone(meetingDate, data.city.timezone, 'EEEE, d MMMM yyyy, HH:mm', { locale: el }),
            size: FONT_SIZE.BODY,
        })],
    }));

    return paragraphs;
}

/** The address of the municipality on OpenCouncil. */
const siteAddress = (data: MinutesData) => `${getRealmDomain(data.city.realm)}/${data.meeting.cityId}`;

/** The OpenCouncil lines at the bottom of the cover page. */
function coverBranding(data: MinutesData, ocLogoBuffer: Buffer | null): DocxElement[] {
    const paragraphs: DocxElement[] = [];

    // Spacer to push OpenCouncil branding toward the bottom
    paragraphs.push(new Paragraph({ spacing: { before: 2400 } }));

    // OpenCouncil branding — logo aligned with "OpenCouncil" name, subtitle lines below
    const noBorders = {
        top: { style: BorderStyle.NONE },
        bottom: { style: BorderStyle.NONE },
        left: { style: BorderStyle.NONE },
        right: { style: BorderStyle.NONE },
    };

    if (ocLogoBuffer) {
        const ocLogoDims = scaleImage(ocLogoBuffer, 'png', 40, 40);
        const logoCell = new TableCell({
            verticalAlign: VerticalAlign.CENTER,
            width: { size: 700, type: WidthType.DXA },
            borders: noBorders,
            children: [new Paragraph({
                children: [new ImageRun({
                    data: ocLogoBuffer,
                    transformation: ocLogoDims,
                    type: 'png',
                })],
            })],
        });
        const nameCell = new TableCell({
            verticalAlign: VerticalAlign.CENTER,
            borders: noBorders,
            children: [new Paragraph({
                children: [new TextRun({
                    text: 'OpenCouncil',
                    size: FONT_SIZE.BODY,
                    color: '888888',
                    font: BRANDING_FONT,
                })],
            })],
        });
        paragraphs.push(new Table({
            columnWidths: [700, 8100],
            rows: [new TableRow({ children: [logoCell, nameCell] })],
        }));
    } else {
        paragraphs.push(new Paragraph({
            spacing: { after: 20 },
            children: [new TextRun({ text: 'OpenCouncil', size: FONT_SIZE.BODY, color: '888888', font: BRANDING_FONT })],
        }));
    }

    // Tagline and URL below, indented to align with the text column
    const brandingIndent = 700; // matches logo column width in twips
    paragraphs.push(new Paragraph({
        spacing: { before: 40, after: 20 },
        indent: { left: brandingIndent },
        children: [new TextRun({
            text: 'Το λειτουργικό σύστημα των συλλογικών οργάνων',
            size: FONT_SIZE.CAPTION,
            color: 'AAAAAA',
            italics: true,
        })],
    }));
    paragraphs.push(new Paragraph({
        indent: { left: brandingIndent },
        children: [new TextRun({
            text: siteAddress(data),
            size: FONT_SIZE.CAPTION,
            color: 'AAAAAA',
        })],
    }));

    return paragraphs;
}

/** The whole block in each form of `FORM`. */
const PAGE: Record<ChoiceValue<typeof FORM>, (data: MinutesData, cityLogo: FetchedImage | null, ocLogoBuffer: Buffer | null) => DocxElement[]> = {
    coverPage: (data, cityLogo, ocLogoBuffer) => [
        ...(cityLogo
            ? [new Paragraph({ spacing: { before: 1200 } }), logoParagraph(cityLogo, 200), new Paragraph({ spacing: { after: 200 } })]
            : [new Paragraph({ spacing: { before: 2400 } })]),
        ...authorityLines(data),
        separator(),
        ...meetingLines(data),
        separator(),
        ...coverBranding(data, ocLogoBuffer),
        new Paragraph({ pageBreakBefore: true }),
    ],
    // The same lines with a small logo. The text of the document starts under them.
    heading: (data, cityLogo) => [
        ...(cityLogo ? [logoParagraph(cityLogo, 70), new Paragraph({ spacing: { after: 80 } })] : []),
        ...authorityLines(data),
        ...meetingLines(data),
        new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 400 },
            children: [new TextRun({ text: `OpenCouncil · ${siteAddress(data)}`, size: FONT_SIZE.CAPTION, color: 'AAAAAA' })],
        }),
    ],
};

export const minutesTitlePage = block({
    type: 'minutesTitlePage',
    label: { el: 'Τίτλος πρακτικών', en: 'Title of the minutes' },
    description: {
        el: 'Το έμβλημα και το όνομα του δήμου, το όργανο και τα στοιχεία της συνεδρίασης: ως εξώφυλλο, ή ως τίτλος στην αρχή της πρώτης σελίδας.',
        en: 'The logo and the name of the municipality, the body and the details of the meeting: as a cover page, or as a title at the top of the first page.',
    },
    settings: { form: FORM },
    async render(context, { form }) {
        const data = await context.minutes();
        const [cityLogo, ocLogoBuffer] = await Promise.all([
            data.city.logoImage ? fetchImage(data.city.logoImage) : null,
            getOpenCouncilLogo(),
        ]);
        return PAGE[form](data, cityLogo, ocLogoBuffer);
    },
});
