import { el } from 'date-fns/locale';
import { formatInTimeZone } from 'date-fns-tz';
import { AlignmentType, BorderStyle, HeadingLevel, ImageRun, Paragraph, Table, TableCell, TableRow, TextRun, VerticalAlign, WidthType } from 'docx';
import { getRealmDomain } from '@/lib/realm';
import { block, type DocxElement } from '../block';
import { fetchImage, getOpenCouncilLogo, scaleImage } from '../docx/images';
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

export const minutesTitlePage = block({
    type: 'minutesTitlePage',
    label: { el: 'Εξώφυλλο πρακτικών', en: 'Title page of the minutes' },
    description: {
        el: 'Η πρώτη σελίδα των πρακτικών: το έμβλημα και το όνομα του δήμου, το όργανο και τα στοιχεία της συνεδρίασης.',
        en: 'The first page of the minutes: the logo and the name of the municipality, the body and the details of the meeting.',
    },
    settings: {},
    async render(context) {
        const data = await context.minutes();
        const [cityLogo, ocLogoBuffer] = await Promise.all([
            data.city.logoImage ? fetchImage(data.city.logoImage) : null,
            getOpenCouncilLogo(),
        ]);
        const meetingDate = new Date(data.meeting.dateTime);
        const paragraphs: DocxElement[] = [];

        // Municipality logo — scaled to fit within 200x200pt preserving aspect ratio
        if (cityLogo) {
            const logoDims = scaleImage(cityLogo.data, cityLogo.type, 200, 200);
            paragraphs.push(new Paragraph({ spacing: { before: 1200 } }));
            paragraphs.push(new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [new ImageRun({
                    data: cityLogo.data,
                    transformation: logoDims,
                    type: cityLogo.type,
                })],
            }));
            paragraphs.push(new Paragraph({ spacing: { after: 200 } }));
        } else {
            paragraphs.push(new Paragraph({ spacing: { before: 2400 } }));
        }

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

        paragraphs.push(separator());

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

        paragraphs.push(separator());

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
                text: `${getRealmDomain(data.city.realm)}/${data.meeting.cityId}`,
                size: FONT_SIZE.CAPTION,
                color: 'AAAAAA',
            })],
        }));

        paragraphs.push(new Paragraph({ pageBreakBefore: true }));
        return paragraphs;
    },
});
