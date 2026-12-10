import { el } from 'date-fns/locale';
import { formatInTimeZone } from 'date-fns-tz';
import { AlignmentType, ExternalHyperlink, HeadingLevel, Paragraph, TextRun } from 'docx';
import { meetingLabel } from '@/lib/meetingName';
import { getRealmDomain } from '@/lib/realm';
import { block } from '../block';

export const transcriptTitlePage = block({
    type: 'transcriptTitlePage',
    label: { el: 'Εξώφυλλο απομαγνητοφώνησης', en: 'Title page of the transcript' },
    description: {
        el: 'Η πρώτη σελίδα της απομαγνητοφώνησης: η συνεδρίαση, ο δήμος, η ημερομηνία και η σημείωση ότι το έγγραφο είναι ανεπίσημο.',
        en: 'The first page of the transcript: the meeting, the municipality, the date and the note that the document is not official.',
    },
    settings: {},
    async render(context) {
        const { meeting, city } = await context.transcript();
        // getRealmDomain, not realmBaseUrl: a document that a municipality
        // receives names production, not a preview.
        const onlineAddress = `${getRealmDomain(city.realm)}/${meeting.cityId}/${meeting.id}`;

        return [
            new Paragraph({ spacing: { before: 2880 } }),

            new Paragraph({
                heading: HeadingLevel.HEADING_1,
                alignment: AlignmentType.CENTER,
                spacing: { after: 400 },
                children: [
                    new TextRun({
                        text: meetingLabel(meeting, 'el', city.timezone),
                        size: 32, // 16pt
                        bold: true,
                    }),
                ],
            }),
            new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { after: 240 },
                children: [new TextRun({
                    text: city.name_municipality,
                    size: 28, // 14pt
                })],
            }),
            new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { after: 480 },
                children: [new TextRun({
                    text: formatInTimeZone(meeting.dateTime, city.timezone, 'EEEE, d MMMM yyyy, HH:mm', { locale: el }),
                    size: 24, // 12pt
                })],
            }),

            new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 480, after: 240 },
                children: [new TextRun({
                    text: 'Προσοχή: Ανεπίσημο έγγραφο',
                    color: 'FF6B00',
                    bold: true,
                    size: 24, // 12pt
                })],
            }),

            new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 480 },
                children: [
                    new TextRun({
                        text: 'Προτιμήστε την online έκδοση: ',
                        size: 20, // 10pt
                    }),
                    new ExternalHyperlink({
                        children: [new TextRun({
                            text: onlineAddress,
                            style: 'Hyperlink',
                            size: 20, // 10pt
                        })],
                        link: `https://${onlineAddress}`,
                    }),
                ],
            }),

            new Paragraph({ pageBreakBefore: true }),
        ];
    },
});
