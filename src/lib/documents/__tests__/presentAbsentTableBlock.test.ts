/** @jest-environment node */
import { committeeWithSubstitute, councilWithAbsentPresident, youthCouncilWithAbsentMember } from '@/lib/minutes/__tests__/rollCallFixtures';
import type { MinutesData } from '@/lib/minutes/types';
import { docxPart } from '../../../../tests/helpers/docx';
import { documentContext } from '../block';
import { BLOCKS } from '../blocks';
import { templateProblems } from '../catalog';
import { renderDocument } from '../render';
import { BUILT_IN_TEMPLATES, type DocumentTemplate } from '../templates';

const templateOf = (settings?: Record<string, string>): DocumentTemplate =>
    ({ name: 'Δοκιμή', layout: 'plain', blocks: [{ type: 'presentAbsentTable', ...(settings && { settings }) }] });
const render = async (data: MinutesData, settings?: Record<string, string>) =>
    docxPart(await renderDocument(templateOf(settings), documentContext({ minutes: data })));
const textOf = (xml: string) => [...xml.matchAll(/<w:t(?: [^>]*)?>(.*?)<\/w:t>/g)].map(run => run[1]).join('');
/** The rows of the one table of a document part: each row is the text of its cells. */
function rowsOf(xml: string): string[][] {
    const [table, ...others] = xml.match(/<w:tbl>[\s\S]*?<\/w:tbl>/g) ?? [];
    expect(others).toEqual([]);
    return [...(table ?? '').matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map(([row]) =>
        [...row.matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map(([cell]) => textOf(cell)));
}
/** A council of `count` members, with the members of `absent` (by position, from 0) absent at the start. */
function councilOf(count: number, absent: number[]): MinutesData {
    const data = councilWithAbsentPresident();
    const members = Array.from({ length: count }, (_, index) =>
        ({ personId: `m${index}`, name: `Μέλος ${String(index + 1).padStart(2, '0')}`, party: null, partyLabel: null }));
    data.councilComposition = { ...data.councilComposition!, president: { name: members[0].name, personId: members[0].personId }, members };
    data.absentMembers = absent.map(index => members[index]);
    return data;
}

describe('the numbered table of present and absent members (#1133)', () => {
    it('is a block that a template can hold, and no built-in template holds it', () => {
        expect(templateProblems(templateOf())).toEqual([]);
        expect(BLOCKS.find(block => block.type === 'presentAbsentTable')).toMatchObject({ settings: { after: expect.anything() } });
        for (const template of Object.values(BUILT_IN_TEMPLATES)) {
            expect(template.blocks.map(block => block.type)).not.toContain('presentAbsentTable');
        }
    });

    it('prints the title, then one row for each number: the present members on the left, the absent members on the right', async () => {
        const xml = await render(councilOf(5, [1, 3]));

        expect(xml).toMatch(/<w:pStyle w:val="Heading2"\/>[\s\S]*?ΠΑΡΟΝΤΕΣ – ΑΠΟΝΤΕΣ[\s\S]*?<w:tbl>/);
        expect(rowsOf(xml)).toEqual([
            ['Α/Α', 'ΠΑΡΟΝΤΕΣ (3)', 'Α/Α', 'ΑΠΟΝΤΕΣ (2)'],
            ['1', 'Μέλος 01', '1', 'Μέλος 02'],
            ['2', 'Μέλος 03', '2', 'Μέλος 04'],
            ['3', 'Μέλος 05', '', ''],
        ]);
    });

    it('lists the absent members in the order of the composition', async () => {
        expect(rowsOf(await render(councilOf(4, [3, 1])))).toEqual([
            ['Α/Α', 'ΠΑΡΟΝΤΕΣ (2)', 'Α/Α', 'ΑΠΟΝΤΕΣ (2)'],
            ['1', 'Μέλος 01', '1', 'Μέλος 02'],
            ['2', 'Μέλος 03', '2', 'Μέλος 04'],
        ]);
    });

    it('repeats the first row at the top of each page of the table, and keeps each row of a member on one page', async () => {
        const [heading, ...rows] = (await render(councilOf(5, [1]))).match(/<w:tr[ >][\s\S]*?<\/w:tr>/g) ?? [];
        expect(heading).toContain('<w:tblHeader/>');
        expect(rows.join('')).not.toContain('<w:tblHeader/>');
        expect(rows).toHaveLength(4);
        for (const row of rows) expect(row).toContain('<w:cantSplit/>');
    });

    it('keeps the two columns when no member is absent: «ΑΠΟΝΤΕΣ (0)» is empty', async () => {
        expect(rowsOf(await render(councilOf(2, [])))).toEqual([
            ['Α/Α', 'ΠΑΡΟΝΤΕΣ (2)', 'Α/Α', 'ΑΠΟΝΤΕΣ (0)'],
            ['1', 'Μέλος 01', '', ''],
            ['2', 'Μέλος 02', '', ''],
        ]);
    });

    it('prints a row for each absent member when more members are absent than present', async () => {
        expect(rowsOf(await render(councilOf(3, [0, 2])))).toEqual([
            ['Α/Α', 'ΠΑΡΟΝΤΕΣ (1)', 'Α/Α', 'ΑΠΟΝΤΕΣ (2)'],
            ['1', 'Μέλος 02', '1', 'Μέλος 01'],
            ['', '', '2', 'Μέλος 03'],
        ]);
    });

    // The absence sentence of `rollCall` leaves out an absent president of a council. The table does not.
    it('counts each member of a council one time, the absent president too, with no party and no office', async () => {
        const data = councilWithAbsentPresident();
        const rows = rowsOf(await render(data));

        expect(rows).toEqual([
            ['Α/Α', 'ΠΑΡΟΝΤΕΣ (1)', 'Α/Α', 'ΑΠΟΝΤΕΣ (2)'],
            ['1', 'Παπαγιαννάκη Νίκη', '1', 'Καραγιάννη Τάνια'],
            ['', '', '2', 'Λαμπρόπουλος Παναγιώτης'],
        ]);
        expect(rows.slice(1).flatMap(([, present, , absent]) => [present, absent]).filter(name => name !== ''))
            .toHaveLength(data.councilComposition!.members.length);
        // The mayor of a council is not a member of the roll call.
        expect(textOf(await render(data))).not.toMatch(/Ρούσσος|Χαλάνδρι Ανάσα|Επικεφαλής|ΠΡΟΕΔΡΟΣ/);
    });

    it('does not count an absent person who has no seat in the composition', async () => {
        const data = councilOf(2, []);
        data.absentMembers = [{ personId: 'mayor', name: 'Ρούσσος Σίμος', party: null, partyLabel: null }];
        expect(rowsOf(await render(data))[0]).toEqual(['Α/Α', 'ΠΑΡΟΝΤΕΣ (2)', 'Α/Α', 'ΑΠΟΝΤΕΣ (0)']);
    });

    it('names a substitute member of a committee as one, in the place that the roll call gives them', async () => {
        expect(rowsOf(await render(committeeWithSubstitute()))).toEqual([
            ['Α/Α', 'ΠΑΡΟΝΤΕΣ (4)', 'Α/Α', 'ΑΠΟΝΤΕΣ (1)'],
            ['1', 'Μαλτέζος Ιωάννης', '1', 'Κολεβέντης Φώτιος'],
            ['2', 'Πετσέλης Χρήστος', '', ''],
            ['3', 'Λιόλιος Αντώνης', '', ''],
            ['4', 'Δημάκης Γιώργος (αναπλ. μέλος)', '', ''],
        ]);
    });

    it('puts a substitute member after the members of their party, not at the end', async () => {
        const data = committeeWithSubstitute();
        data.absentMembers = [];
        expect(rowsOf(await render(data))).toEqual([
            ['Α/Α', 'ΠΑΡΟΝΤΕΣ (5)', 'Α/Α', 'ΑΠΟΝΤΕΣ (0)'],
            ['1', 'Μαλτέζος Ιωάννης', '', ''],
            ['2', 'Πετσέλης Χρήστος', '', ''],
            ['3', 'Λιόλιος Αντώνης', '', ''],
            ['4', 'Δημάκης Γιώργος (αναπλ. μέλος)', '', ''],
            ['5', 'Κολεβέντης Φώτιος', '', ''],
        ]);
    });

    it('prints the table for a youth council too', async () => {
        expect(rowsOf(await render(youthCouncilWithAbsentMember()))[0]).toEqual(['Α/Α', 'ΠΑΡΟΝΤΕΣ (2)', 'Α/Α', 'ΑΠΟΝΤΕΣ (1)']);
    });

    it('prints nothing when the meeting has no composition, no member or no attendance at the start', async () => {
        const body = (xml: string) => xml.match(/<w:body>([\s\S]*?)<w:sectPr/)?.[1];
        const noMember = councilOf(1, []);
        noMember.councilComposition = { ...noMember.councilComposition!, members: [], substituteMembers: [] };

        expect(body(await render({ ...councilOf(3, []), councilComposition: null }))).toBe('');
        expect(body(await render(noMember))).toBe('');
        expect(body(await render({ ...councilOf(3, []), absentMembers: null }))).toBe('');
    });

    it('ends with a new page, or continues on the same page', async () => {
        const PAGE_BREAK = '<w:pageBreakBefore/>';
        expect(await render(councilOf(3, []))).toContain(PAGE_BREAK);
        expect(await render(councilOf(3, []), { after: 'newPage' })).toContain(PAGE_BREAK);
        expect(await render(councilOf(3, []), { after: 'samePage' })).not.toContain(PAGE_BREAK);
    });
});
