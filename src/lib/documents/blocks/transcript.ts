import { HeadingLevel, Paragraph, TextRun } from 'docx';
import { getShortName } from '@/lib/formatters/name';
import { formatTimestamp } from '@/lib/formatters/time';
import { getSpeakerLabels } from '@/lib/utils/roles';
import { block } from '../block';

/** Every speech of the meeting in the order of the recording, under the heading «Απομαγνητοφώνηση». */
export const transcript = block({
    type: 'transcript',
    label: { el: 'Απομαγνητοφώνηση', en: 'Transcript' },
    description: {
        el: 'Όλες οι ομιλίες της συνεδρίασης, με τη σειρά που ακούστηκαν.',
        en: 'Every speech of the meeting, in the order of the recording.',
    },
    settings: {},
    async render(context) {
        const { transcript: segments, people, meeting, roleTitles } = await context.transcript();
        const paragraphs = [
            new Paragraph({
                heading: HeadingLevel.HEADING_1,
                spacing: { before: 480, after: 240 },
                children: [new TextRun({
                    text: 'Απομαγνητοφώνηση',
                    size: 28, // 14pt
                })],
            }),
        ];

        for (const segment of segments) {
            const speaker = segment.speakerTag.personId ? people.find(p => p.id === segment.speakerTag.personId) : null;
            const speakerName = speaker ? (speaker.name_short || getShortName(speaker.name)) : segment.speakerTag.label;
            const { partyLabel, role } = getSpeakerLabels(speaker?.roles ?? [], roleTitles, new Date(meeting.dateTime));

            const children = [
                new TextRun({
                    text: `${speakerName} ${partyLabel ? `(${partyLabel}) ` : ''}`,
                    bold: true,
                    size: 24, // 12pt
                }),
            ];

            if (role) {
                children.push(new TextRun({
                    text: `${role} `,
                    size: 20, // 10pt
                    color: '666666',
                }));
            }

            children.push(new TextRun({
                text: formatTimestamp(segment.startTimestamp),
                size: 20, // 10pt
                color: '666666',
            }));

            children.push(new TextRun({
                text: segment.utterances.map(u => u.text).join(' '),
                size: 24, // 12pt
                break: 1,
            }));

            paragraphs.push(new Paragraph({
                children,
                spacing: { before: 240, after: 240 },
            }));
        }

        return paragraphs;
    },
});
