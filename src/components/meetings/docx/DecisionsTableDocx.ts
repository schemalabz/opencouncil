import {
    AlignmentType, Document, Header, HeadingLevel, PageNumber, PageOrientation, Packer, Paragraph,
    Tab, TabStopType, Table, TableCell, TableLayoutType, TableRow, TextRun, WidthType,
} from 'docx';
import { catalogText } from '@/i18n/catalogText';
import type { DecisionsTableData } from '@/lib/decisionsTable/getDecisionsTableData';
import type { NamedVoteEntry } from '@/lib/decisionsTable/namedVotes';
import type { DecisionTableRow } from '@/lib/decisionsTable/rows';
import { getWithdrawnLabelGreek } from '@/lib/minutes/builders';
import { voteCountsPhrase } from '@/lib/utils/votes';
import elDecisionsTable from '../../../../messages/el/decisionsTable.json';

const FONT_SIZE = { TITLE: 32, SUBTITLE: 26, BODY: 20, SMALL: 18, HEADER: 16 };
const HEADER_COLOR = '888888';

/**
 * A4 in twips. The section is landscape, and the `docx` library swaps the width
 * and the height it is given when the orientation is landscape — so it takes
 * the portrait values and prints a 16838 × 11906 page. Given the landscape
 * values, it printed a portrait page flagged landscape, and Word laid the
 * table out past the right edge.
 */
const A4 = { short: 11906, long: 16838 };
const MARGIN = 1134;
/** The width inside the margins of the landscape page: the table and the header's right tab stop both end here. */
const TEXT_WIDTH = A4.long - 2 * MARGIN;
/**
 * α/α · Αριθμ. Απόφασης · Θέμα · Περίληψη - Ψηφοφορία, summing to {@link TEXT_WIDTH}:
 * the four columns of the table that Zografou posts (issue 1029), for every
 * municipality.
 */
const COLUMN_WIDTHS = [700, 1700, 6170, 6000];

/**
 * The words the on-screen tables print, in Greek: the document is the
 * municipality's own record. Read from the same catalog, so the posted table
 * cannot name a result differently from the page.
 */
const t = catalogText({ messages: { decisionsTable: elDecisionsTable }, namespace: 'decisionsTable', locale: 'el' });

function stripDiacritics(text: string): string {
    return text.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/** A cell of a fixed-layout table, one paragraph a line: Word honours a width only when every cell states it. */
function cell(lines: string | string[], width: number, options: { bold?: boolean; muted?: boolean } = {}): TableCell {
    return new TableCell({
        width: { size: width, type: WidthType.DXA },
        children: (Array.isArray(lines) ? lines : [lines]).map((text, i, all) => new Paragraph({
            spacing: { before: i === 0 ? 60 : 0, after: i === all.length - 1 ? 60 : 20 },
            children: [new TextRun({ text, bold: options.bold, size: FONT_SIZE.SMALL, color: options.muted ? '666666' : undefined })],
        })),
    });
}

function entryText(entry: NamedVoteEntry): string {
    if (entry.kind === 'party') return t('docx.party', { party: entry.partyName, surnames: entry.surnames.join(', '), count: entry.surnames.length });
    return entry.partyName ? `${entry.name} (${entry.partyName})` : entry.name;
}

/**
 * The «Περίληψη - Ψηφοφορία» cell, as Zografou writes it: the result, then the
 * «Περίληψη» when there is one, then the members who did not vote FOR, one line
 * for each vote and one bullet for each party or member (issue 1029, G12). The
 * counts stand in for the names where the table names nobody, so a majority
 * still says how it was reached. A summary read off the transcript keeps the
 * label the panel shows, so the back office does not post it as the decision's
 * own text.
 */
export function resultCellLines(row: DecisionTableRow): string[] {
    if (row.result === 'withdrawn') return [getWithdrawnLabelGreek(row.subject)];
    const word = t(`docx.result.${row.result}`);
    const lines = [row.voteCounts && row.named.length === 0 && !row.voteCounts.isUnanimous
        ? `${word} (${voteCountsPhrase(t, row.voteCounts)})`
        : word];
    if (row.summary) lines.push(row.summary.source === 'discussion' ? `${row.summary.text} · ${t('fromDiscussion')}` : row.summary.text);
    for (const group of row.named) {
        const people = group.entries.reduce((n, e) => n + (e.kind === 'party' ? e.surnames.length : 1), 0);
        lines.push(t(`docx.named.${group.vote}`, { count: people }));
        lines.push(...group.entries.map(e => `• ${entryText(e)}`));
    }
    return lines;
}

/** A withdrawn item and an item with no decision have no number (G13, G16); a row still waiting for its decision says so. */
function numberText(row: DecisionTableRow): string {
    if (row.subject.withdrawn || row.subject.noDecision) return '—';
    if (!row.decision) return t('pending');
    return row.decision.number ?? '';
}

function sectionTable(rows: DecisionTableRow[], sequential: boolean): Table {
    const [indexWidth, numberWidth, subjectWidth, cellWidth] = COLUMN_WIDTHS;
    const header = new TableRow({
        tableHeader: true,
        children: [
            cell(t('docx.colIndex'), indexWidth, { bold: true }),
            cell(t('docx.colNumber'), numberWidth, { bold: true }),
            cell(t('docx.colSubject'), subjectWidth, { bold: true }),
            cell(t('docx.colCell'), cellWidth, { bold: true }),
        ],
    });
    const body = rows.map((row, index) => new TableRow({
        children: [
            cell(sequential ? `${index + 1}` : `${row.subject.agendaItemIndex ?? ''}`, indexWidth),
            cell(numberText(row), numberWidth, { muted: row.decision === null || row.subject.withdrawn || row.subject.noDecision }),
            cell(row.subject.name, subjectWidth),
            cell(resultCellLines(row), cellWidth),
        ],
    }));
    return new Table({
        layout: TableLayoutType.FIXED,
        width: { size: TEXT_WIDTH, type: WidthType.DXA },
        columnWidths: COLUMN_WIDTHS,
        rows: [header, ...body],
    });
}

function heading(text: string): Paragraph {
    return new Paragraph({
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 300, after: 120 },
        children: [new TextRun({ text, bold: true, size: FONT_SIZE.SUBTITLE })],
    });
}

function centered(text: string, size: number, bold = false, after = 120): Paragraph {
    return new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after },
        children: [new TextRun({ text, size, bold })],
    });
}

/**
 * The Πίνακας αποφάσεων as a document the back office posts on the
 * municipality's website (ν. 5314/2026, άρθρο 133 §2): the subjects discussed,
 * the number of each decision, and one cell with the result, the «Περίληψη»
 * and the members who did not vote FOR, in the layout Zografou posts (issue
 * 1029). A row still waiting for its decision says so in the number column.
 *
 * The title block says each thing once: the municipality, the document, and
 * the meeting's label, which already names the body and the date.
 */
export async function renderDecisionsTableDocx(data: DecisionsTableData): Promise<Blob> {
    const children: (Paragraph | Table)[] = [
        // The protocol number the office gives the table (G10), where Zografou prints it: top right.
        ...(data.meeting.protocolNumber ? [new Paragraph({
            alignment: AlignmentType.RIGHT,
            spacing: { after: 120 },
            children: [new TextRun({ text: t('docx.protocolNumber', { number: data.meeting.protocolNumber }), size: FONT_SIZE.BODY })],
        })] : []),
        centered(stripDiacritics(data.city.name_municipality.toUpperCase()), FONT_SIZE.SUBTITLE, true),
        new Paragraph({
            heading: HeadingLevel.HEADING_1,
            alignment: AlignmentType.CENTER,
            spacing: { before: 240, after: 120 },
            children: [new TextRun({ text: 'ΠΙΝΑΚΑΣ ΑΠΟΦΑΣΕΩΝ', bold: true, size: FONT_SIZE.TITLE })],
        }),
        centered(data.meeting.name, FONT_SIZE.SUBTITLE, true, 300),
    ];

    // Each section under its heading, the out-of-agenda items first (G3), as
    // Zografou posts it; a meeting with none has no such section.
    const outOfAgenda = data.table.rows.filter(row => row.section === 'outOfAgenda');
    const agenda = data.table.rows.filter(row => row.section === 'agenda');
    if (outOfAgenda.length > 0) {
        children.push(heading(t('docx.headingOutOfAgenda')));
        children.push(sectionTable(outOfAgenda, true));
    }
    if (agenda.length > 0) {
        children.push(heading(t('docx.headingAgenda')));
        children.push(sectionTable(agenda, false));
    }
    if (data.table.rows.length === 0) {
        children.push(new Paragraph({ children: [new TextRun({ text: t('empty'), size: FONT_SIZE.BODY })] }));
    }
    if (data.table.beforeAgenda.length > 0) {
        children.push(new Paragraph({
            spacing: { before: 200 },
            children: [new TextRun({
                text: t('beforeAgenda', { n: data.table.beforeAgenda.length }),
                size: FONT_SIZE.SMALL, color: '666666',
            })],
        }));
    }

    // The running header names the document from the second page on; the first
    // page has the title block, so the header would only repeat it there.
    const headerStyle = { size: FONT_SIZE.HEADER, color: HEADER_COLOR };
    const header = new Header({
        children: [new Paragraph({
            tabStops: [{ type: TabStopType.RIGHT, position: TEXT_WIDTH }],
            children: [
                new TextRun({ children: [`${data.city.name_municipality} · ${data.meeting.name}`], ...headerStyle }),
                new TextRun({ children: [new Tab(), PageNumber.CURRENT], ...headerStyle }),
            ],
        })],
    });

    const doc = new Document({
        creator: 'OpenCouncil',
        description: 'Πίνακας αποφάσεων συνεδρίασης',
        title: `Πίνακας αποφάσεων — ${data.meeting.name}`,
        subject: 'Πίνακας αποφάσεων',
        sections: [{
            properties: {
                titlePage: true,
                page: {
                    size: { orientation: PageOrientation.LANDSCAPE, width: A4.short, height: A4.long },
                    margin: { top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN },
                },
            },
            headers: { default: header, first: new Header({ children: [] }) },
            children,
        }],
    });

    const buffer = await Packer.toBuffer(doc);
    return new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}
