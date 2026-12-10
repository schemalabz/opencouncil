import { AlignmentType, Bookmark, HeadingLevel, InternalHyperlink, Paragraph, TextRun } from 'docx';
import { formatPhraseOnlyOutcome, minutesVoteLists } from '@/lib/minutes/builders';
import { markdownToDocxParagraphs } from '@/lib/minutes/markdownToDocx';
import type { MinutesSubject } from '@/lib/minutes/types';
import { block, type Choices, type ChoiceValues, type DocxElement } from '../block';
import { SPEECH_FORM } from '../choices';
import { speechParagraphs } from '../docx/speeches';
import { FONT_SIZE } from '../docx/style';
import { hasSubjectSection, subjectAnchor, subjectHeading } from '../docx/subjectAnchor';

const SETTINGS = {
    speeches: SPEECH_FORM,
    // The minutes of a body that sends its decisions apart print the discussion only.
    decision: {
        label: { el: 'Κείμενο απόφασης, ψηφοφορία και αριθμός απόφασης', en: 'Text of the decision, votes and decision number' },
        options: [
            { value: 'show', label: { el: 'Τυπώνονται', en: 'Printed' } },
            { value: 'hide', label: { el: 'Δεν τυπώνονται', en: 'Not printed' } },
        ],
    },
} as const satisfies Choices;

function subjectSection(subject: MinutesSubject, settings: ChoiceValues<typeof SETTINGS>): DocxElement[] {
    const paragraphs: DocxElement[] = [];

    // The speeches between the subject before and this one
    paragraphs.push(...speechParagraphs(subject.preDiscussionEntries, settings.speeches));

    // The bookmark is the target of the page number in the table of subjects
    paragraphs.push(new Paragraph({
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 480, after: 200 },
        children: [
            new Bookmark({
                id: subjectAnchor(subject.subjectId),
                children: [new TextRun({ text: subjectHeading(subject), size: FONT_SIZE.HEADING, bold: true })],
            }),
        ],
    }));

    // "Discussed with" note for grouped subjects
    if (subject.discussedWith) {
        const prefix = subject.discussedWith.agendaItemIndex != null
            ? `ΘΕΜΑ ${subject.discussedWith.agendaItemIndex}: `
            : '';
        paragraphs.push(new Paragraph({
            spacing: { before: 0, after: 200 },
            children: [
                new TextRun({
                    text: 'Συζητήθηκε μαζί με ',
                    italics: true,
                    color: '666666',
                    size: FONT_SIZE.SMALL,
                }),
                new TextRun({
                    text: prefix,
                    italics: true,
                    color: '666666',
                    size: FONT_SIZE.SMALL,
                }),
                new InternalHyperlink({
                    anchor: subjectAnchor(subject.discussedWith.id),
                    children: [new TextRun({
                        text: subject.discussedWith.name,
                        italics: true,
                        color: '4472C4',
                        size: FONT_SIZE.SMALL,
                    })],
                }),
            ],
        }));
    }

    // "Discussed elsewhere" note
    if (subject.discussedElsewhere && subject.discussedElsewhere.length > 0) {
        const refs = subject.discussedElsewhere.map(d => {
            const prefix = d.agendaItemIndex != null ? `του ${d.agendaItemIndex}ου θέματος ` : '';
            return `${prefix}«${d.name}»`;
        }).join(', ');
        paragraphs.push(new Paragraph({
            spacing: { before: 80, after: 160 },
            children: [
                new TextRun({
                    text: `Μέρος της συζήτησης πραγματοποιήθηκε κατά τη συζήτηση ${refs}`,
                    italics: true,
                    color: '666666',
                    size: FONT_SIZE.SMALL,
                }),
            ],
        }));
    }

    paragraphs.push(...speechParagraphs(subject.transcriptEntries, settings.speeches));
    if (settings.decision === 'show') paragraphs.push(...decisionParagraphs(subject));

    return paragraphs;
}

/** What the body decided on a subject: the text of the decision, the votes and the number of the decision. */
function decisionParagraphs(subject: MinutesSubject): DocxElement[] {
    const paragraphs: DocxElement[] = [];

    // Decision excerpt (no heading, extra spacing to separate from the speeches)
    if (subject.decision?.excerpt) {
        paragraphs.push(new Paragraph({ spacing: { before: 360 } }));
        paragraphs.push(...markdownToDocxParagraphs(subject.decision.excerpt, { fontSize: FONT_SIZE.BODY }));
    }

    // The document's own outcome when it named no voter in favour, then every
    // list it did name: the named dissent and the absent members still print.
    const voteResult = subject.voteResult;
    if (voteResult?.fromPhraseOnly) {
        paragraphs.push(new Paragraph({
            spacing: { before: 60, after: 40 },
            children: [new TextRun({ text: formatPhraseOnlyOutcome(voteResult), bold: true, size: FONT_SIZE.SMALL })],
        }));
    }
    if (voteResult) {
        for (const { heading, members } of minutesVoteLists(voteResult)) {
            const names = members.map(m => m.name).join(', ');
            paragraphs.push(new Paragraph({
                spacing: { before: 60, after: 40 },
                children: [
                    new TextRun({ text: `${heading} (${members.length}): `, bold: true, size: FONT_SIZE.SMALL }),
                    new TextRun({ text: names, size: FONT_SIZE.SMALL }),
                ],
            }));
        }
    }

    // Decision number (right-aligned). decisionNumber, never protocolNumber:
    // Diavgeia's protocol number means different things per municipality and
    // is not the decision's own number everywhere. Blank is correct when
    // unknown; a wrong number is not.
    if (subject.decision?.decisionNumber) {
        paragraphs.push(new Paragraph({
            alignment: AlignmentType.RIGHT,
            spacing: { before: 120, after: 200 },
            children: [new TextRun({ text: `Αρ. Απόφασης: ${subject.decision.decisionNumber}`, size: FONT_SIZE.BODY, bold: true })],
        }));
    }

    return paragraphs;
}

/**
 * One section for each subject, in the order of the discussion: the speeches,
 * the text of the decision, the votes and the number of the decision.
 */
export const subjects = block({
    type: 'subjects',
    label: { el: 'Θέματα', en: 'Subjects' },
    description: {
        el: 'Ένα κεφάλαιο για κάθε θέμα, με τη σειρά της συζήτησης: οι τοποθετήσεις, το κείμενο της απόφασης, η ψηφοφορία και ο αριθμός της απόφασης.',
        en: 'One section for each subject, in the order of the discussion: the speeches, the text of the decision, the votes and the number of the decision.',
    },
    settings: SETTINGS,
    async render(context, settings) {
        return (await context.minutes()).subjects.filter(hasSubjectSection).flatMap(subject => subjectSection(subject, settings));
    },
});
