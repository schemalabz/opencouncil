import { HeadingLevel, Paragraph, TextRun } from 'docx';
import { buildRollCall, formatRollCallMemberLabel, formatRollCallSentenceName } from '@/lib/minutes/builders';
import type { MinutesRollCallMember } from '@/lib/minutes/types';
import { block, type Choices } from '../block';
import { AFTER_BLOCK, blockEnd } from '../choices';
import { FONT_SIZE } from '../docx/style';

const SETTINGS = {
    // A template that also prints the full composition of a committee names the
    // president there. The line stays when it says more than the name: the
    // president was absent, another person presided, or the mayor has a note.
    presidentLine: {
        label: { el: 'Γραμμή «ΠΡΟΕΔΡΟΣ»', en: 'The «ΠΡΟΕΔΡΟΣ» line' },
        options: [
            { value: 'always', label: { el: 'Πάντα', en: 'Always' } },
            {
                value: 'whenNoted',
                label: { el: 'Μόνο όταν ο πρόεδρος λείπει ή η γραμμή έχει σημείωση', en: 'Only when the president is absent or the line has a note' },
            },
        ],
    },
    after: AFTER_BLOCK,
} as const satisfies Choices;

/**
 * The composition of the body and who was absent at the start. The lines
 * follow the type of the body (`buildRollCall`):
 * - Council: ΔΗΜΑΡΧΟΣ + ΠΡΟΕΔΡΟΣ + ΣΥΝΘΕΣΗ ΔΗΜΟΤΙΚΟΥ ΣΥΜΒΟΥΛΙΟΥ (flat list)
 * - Committee: ΠΡΟΕΔΡΟΣ + ΠΑΡΟΝΤΑ ΜΕΛΗ + ΑΠΟΝΤΑ ΜΕΛΗ
 * - Youth council: ΠΡΟΕΔΡΟΣ + ΜΕΛΗ (flat list), no ΔΗΜΑΡΧΟΣ line
 */
export const rollCall = block({
    type: 'rollCall',
    label: { el: 'Σύνθεση και παρουσίες', en: 'Composition and roll call' },
    description: {
        el: 'Τα μέλη του οργάνου, και ποια ήταν παρόντα ή απόντα στην έναρξη της συνεδρίασης.',
        en: 'The members of the body, and who was present or absent at the start of the meeting.',
    },
    settings: SETTINGS,
    async render(context, { presidentLine, after }) {
        const { councilComposition: composition, absentMembers, administrativeBody } = await context.minutes();
        if (!composition) return [];

        const paragraphs: Paragraph[] = [];
        const rollCall = buildRollCall(composition, new Set(absentMembers?.map(m => m.personId) ?? []), administrativeBody?.type ?? null);
        const { isCommittee } = rollCall;
        const noteRun = (note: string | null) => note ? [new TextRun({ text: ` (${note})`, size: FONT_SIZE.BODY, color: '666666' })] : [];

        if (rollCall.mayor) {
            paragraphs.push(new Paragraph({
                spacing: { before: 200, after: 80 },
                children: [
                    new TextRun({ text: 'ΔΗΜΑΡΧΟΣ: ', bold: true, size: FONT_SIZE.BODY }),
                    new TextRun({ text: rollCall.mayor.name, size: FONT_SIZE.BODY }),
                    ...noteRun(rollCall.mayor.printedNote),
                ],
            }));
        }

        if (rollCall.president && (presidentLine === 'always' || rollCall.president.printedNote !== null)) {
            paragraphs.push(new Paragraph({
                spacing: { before: isCommittee ? 200 : 80, after: 200 },
                children: [
                    new TextRun({ text: 'ΠΡΟΕΔΡΟΣ: ', bold: true, size: FONT_SIZE.BODY }),
                    new TextRun({ text: rollCall.president.printedName, size: FONT_SIZE.BODY }),
                    ...noteRun(rollCall.president.printedNote),
                ],
            }));
        }

        const memberBullet = (entry: MinutesRollCallMember) => {
            const label = formatRollCallMemberLabel(entry);
            return new Paragraph({
                bullet: { level: 0 },
                spacing: { before: 40, after: 40 },
                children: [
                    new TextRun({ text: entry.member.name, size: FONT_SIZE.BODY }),
                    ...(label ? [new TextRun({ text: ` (${label})`, size: FONT_SIZE.BODY, color: '666666' })] : []),
                ],
            });
        };
        const listHeading = (text: string) => new Paragraph({
            spacing: { before: 200, after: 80 },
            children: [new TextRun({ text, bold: true, size: FONT_SIZE.BODY })],
        });

        // Council: composition heading and flat member list. Committees skip both —
        // their members are shown in ΠΑΡΟΝΤΑ/ΑΠΟΝΤΑ ΜΕΛΗ below.
        if (rollCall.compositionHeading) {
            paragraphs.push(new Paragraph({
                heading: HeadingLevel.HEADING_2,
                spacing: { before: 360, after: 200 },
                children: [new TextRun({
                    text: `${rollCall.compositionHeading} (${composition.members.length})`,
                    size: FONT_SIZE.HEADING,
                    bold: true,
                })],
            }));
            for (const member of composition.members) paragraphs.push(memberBullet({ member, isSubstitute: false, office: null }));
        }

        if (isCommittee && absentMembers) {
            if (rollCall.present.length > 0) {
                paragraphs.push(listHeading(`ΠΑΡΟΝΤΑ ΜΕΛΗ (${rollCall.present.length})`));
                for (const m of rollCall.present) paragraphs.push(memberBullet(m));
            }
            if (rollCall.absent.length > 0) {
                paragraphs.push(listHeading(`ΑΠΟΝΤΑ ΜΕΛΗ (${rollCall.absent.length})`));
                for (const m of rollCall.absent) paragraphs.push(memberBullet(m));
            }
        } else if (!isCommittee && rollCall.absent.length > 0) {
            // Council: one sentence names the absent members
            const names = rollCall.absent.map(formatRollCallSentenceName);
            paragraphs.push(new Paragraph({
                spacing: { before: 200, after: 80 },
                children: [
                    new TextRun({ text: 'Κατά την έναρξη της συνεδρίασης απουσίαζαν οι ', size: FONT_SIZE.BODY }),
                    new TextRun({ text: names.join(', '), size: FONT_SIZE.BODY }),
                    new TextRun({ text: ` (${names.length})`, size: FONT_SIZE.BODY, color: '666666' }),
                ],
            }));
        }

        paragraphs.push(...blockEnd(after));
        return paragraphs;
    },
});
