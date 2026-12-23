import { markClassification } from '@/lib/minutes/classification';
import { MinutesData, MinutesSubject } from '@/lib/minutes/types';
import { committeeWithSubstitute, councilWithAbsentPresident, youthCouncilWithAbsentMember } from '@/lib/minutes/__tests__/rollCallFixtures';
import { docxPart } from '../../../../tests/helpers/docx';
import { documentContext } from '../block';
import { renderDocument } from '../render';
import { MINUTES_TEMPLATE, type DocumentTemplate } from '../templates';

const renderMinutes = (data: MinutesData) => renderDocument(MINUTES_TEMPLATE, documentContext({ minutes: data }));

function makeMinutesData(overrides: Partial<MinutesData> = {}): MinutesData {
    return {
        city: {
            name: 'Ζωγράφου',
            name_municipality: 'Δήμος Ζωγράφου',
            timezone: 'Europe/Athens',
            logoImage: null,
            realm: 'greece', authorityType: 'municipality',
        },
        meeting: {
            id: 'meeting-1',
            cityId: 'city-1',
            name: 'Τακτική Συνεδρίαση',
            dateTime: '2024-06-15T18:00:00.000Z',
        },
        administrativeBody: { name: 'Δημοτικό Συμβούλιο', type: 'council' },
        councilComposition: null,
        absentMembers: null,
        preambleEntries: [],
        attendanceChanges: [],
        discussionOrderLabel: null,
        proceduralVotes: [],
        subjects: [],
        epilogueEntries: [],
        ...overrides,
    };
}

function makeSubject(overrides: Partial<MinutesSubject> = {}): MinutesSubject {
    return {
        subjectId: 'subject-1',
        agendaItemIndex: 1,
        agendaSectionIndex: null,
        nonAgendaReason: null,
        withdrawn: false,
        name: 'Έγκριση προϋπολογισμού',
        discussedWith: null,
        discussedElsewhere: null,
        decision: null,
        presidedBy: null,
        attendance: null,
        voteResult: null,
        discussion: { kind: 'none', seconds: 0, start: null },
        preDiscussionEntries: [],
        transcriptEntries: [],
        ...overrides,
    };
}

describe('the minutes document', () => {
    it('should produce a document for minimal data', async () => {
        const data = makeMinutesData();
        const docx = await renderMinutes(data);
        expect(docx.length).toBeGreaterThan(0);
    });

    it('should produce a document with subjects', async () => {
        const data = makeMinutesData({
            subjects: [
                makeSubject({ subjectId: 's1', agendaItemIndex: 1, name: 'Θέμα 1' }),
                makeSubject({ subjectId: 's2', agendaItemIndex: 2, name: 'Θέμα 2' }),
            ],
        });
        const docx = await renderMinutes(data);
        expect(docx.length).toBeGreaterThan(0);
    });

    it('should handle subjects with full data', async () => {
        const data = makeMinutesData({
            councilComposition: {
                mayor: { name: 'Δημήτρης Αντωνίου', personId: 'mayor-1', note: null },
                president: { name: 'Γιώργος Παπαδόπουλος', personId: 'p1' },
                members: [
                    { personId: 'p1', name: 'Γιώργος Παπαδόπουλος', party: 'ΝΔ', partyLabel: 'ΝΔ' },
                    { personId: 'p2', name: 'Μαρία Ιωάννου', party: 'ΣΥΡΙΖΑ', partyLabel: 'ΣΥΡΙΖΑ' },
                    { personId: 'p3', name: 'Νίκος Δημητρίου', party: 'ΠΑΣΟΚ', partyLabel: 'ΠΑΣΟΚ' },
                ],
                substituteMembers: [
                ],
            },
            subjects: [
                makeSubject({
                    subjectId: 's1',
                    agendaItemIndex: 1,
                    name: 'Έγκριση προϋπολογισμού 2024',
                    decision: {
                        decisionNumber: '123/2024',
                        protocolNumber: '123/2024',
                        excerpt: 'Εγκρίνει **ομόφωνα** τον προϋπολογισμό.',
                        references: '- Ν. 3852/2010\n- Ν. 4555/2018',
                        voteResultPhrase: null, unread: false,
                    },
                    voteResult: {
                        forMembers: [
                            { personId: 'p1', name: 'Γιώργος Παπαδόπουλος', party: 'ΝΔ', partyLabel: 'ΝΔ' },
                            { personId: 'p2', name: 'Μαρία Ιωάννου', party: 'ΣΥΡΙΖΑ', partyLabel: 'ΣΥΡΙΖΑ' },
                        ],
                        againstMembers: [],
                        abstainMembers: [],
                        presentMembers: [],
                        didNotVoteMembers: [],
                        absentMembers: [
                            { personId: 'p3', name: 'Νίκος Δημητρίου', party: 'ΠΑΣΟΚ', partyLabel: 'ΠΑΣΟΚ' },
                        ],
                        passed: true,
                        isUnanimous: true,
                        fromPhraseOnly: false,
                    },
                    transcriptEntries: [
                        {
                            type: 'speaker',
                            speakerName: 'Γιώργος Παπαδόπουλος',
                            party: 'ΝΔ',
                            partyLabel: 'ΝΔ',
                            role: 'Πρόεδρος',
                            text: 'Θα συζητήσουμε τον προϋπολογισμό.',
                            timestamp: 1200,
                        },
                        {
                            type: 'speaker',
                            speakerName: 'Μαρία Ιωάννου',
                            party: 'ΣΥΡΙΖΑ',
                            partyLabel: 'ΣΥΡΙΖΑ',
                            role: null,
                            text: 'Συμφωνούμε με την πρόταση.',
                            timestamp: 1320,
                        },
                    ],
                }),
            ],
        });

        const docx = await renderMinutes(data);
        expect(docx.length).toBeGreaterThan(0);
        // Full data should produce a larger file than empty data
        const minimal = await renderMinutes(makeMinutesData());
        expect(docx.length).toBeGreaterThan(minimal.length);
    });

    it('should handle beforeAgenda subjects', async () => {
        const data = makeMinutesData({
            subjects: [
                makeSubject({
                    subjectId: 'before-1',
                    agendaItemIndex: null,
                    nonAgendaReason: 'beforeAgenda',
                    name: 'Θέμα πριν από ΗΔ',
                }),
            ],
        });
        const docx = await renderMinutes(data);
        expect(docx.length).toBeGreaterThan(0);
    });

    it('should handle subjects with attendance but no votes', async () => {
        const data = makeMinutesData({
            subjects: [
                makeSubject({
                    attendance: {
                        present: [
                            { personId: 'p1', name: 'Γιώργος', party: null, partyLabel: null },
                        ],
                        absent: [],
                    },
                }),
            ],
        });
        const docx = await renderMinutes(data);
        expect(docx.length).toBeGreaterThan(0);
    });

    it('should handle no administrativeBody', async () => {
        const data = makeMinutesData({ administrativeBody: null });
        const docx = await renderMinutes(data);
        expect(docx.length).toBeGreaterThan(0);
    });
});

describe('the minutes with the anchors of the blocks (#1131)', () => {
    const bookmarks = (xml: string) => [...xml.matchAll(/<w:bookmarkStart w:name="([^"]+)" w:id="(\d+)"/g)].map(([, name, id]) => ({ name, id }));

    it('starts each block that prints with its bookmark, and changes nothing else', async () => {
        const speech = { type: 'speaker' as const, speakerName: 'Ομιλητής Α', party: null, partyLabel: null, role: 'Πρόεδρος', text: 'Το κείμενο της ομιλίας.', timestamp: 1200 };
        const context = () => documentContext({ minutes: makeMinutesData({ subjects: [
            makeSubject({ transcriptEntries: [speech] }),
            makeSubject({ subjectId: 'subject-2', agendaItemIndex: 2, transcriptEntries: [speech] }),
        ] }) });
        const plain = await docxPart(await renderDocument(MINUTES_TEMPLATE, context()));
        const anchored = await docxPart(await renderDocument(MINUTES_TEMPLATE, context(), { anchors: true }));

        const blockNames = bookmarks(anchored).map(({ name }) => name).filter(name => name.startsWith('_block_'));
        const places = blockNames.map(name => Number(name.replace('_block_', '')));
        expect(places.length).toBeGreaterThan(1);
        expect(places).toEqual([...places].sort((a, b) => a - b));
        expect(new Set(places).size).toBe(places.length);
        expect(places.every(place => place < MINUTES_TEMPLATE.blocks.length)).toBe(true);
        // A block has its own bookmarks (a subject): the numbers of the two kinds never meet
        const ids = bookmarks(anchored).map(({ id }) => id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids.length).toBeGreaterThan(blockNames.length);
        expect(anchored.replace(/<w:bookmarkStart w:name="_block_\d+" w:id="(\d+)"\/><w:bookmarkEnd w:id="\1"\/>/g, '').replace(/ w:id="\d+"/g, ''))
            .toBe(plain.replace(/ w:id="\d+"/g, ''));
    });
});

/** The rendered text lives in word/document.xml inside the docx zip. */
async function docxText(data: MinutesData): Promise<string> {
    const docx = await renderMinutes(data);
    return docxPart(docx);
}

describe('minutes TOC order', () => {
    it('orders numbered subjects by section, then by number', async () => {
        const text = await docxText(makeMinutesData({
            subjects: [
                makeSubject({
                    subjectId: 'section2-item1',
                    agendaItemIndex: 1,
                    agendaSectionIndex: 2,
                    name: 'Θέμα ενότητας 2',
                }),
                makeSubject({
                    subjectId: 'section1-item1',
                    agendaItemIndex: 1,
                    // No explicit section: this is how a single first section (or a
                    // one-list agenda with no sections at all) is represented.
                    agendaSectionIndex: null,
                    name: 'Θέμα ενότητας 1',
                }),
            ],
        }));

        const section1Index = text.indexOf('Θέμα ενότητας 1');
        const section2Index = text.indexOf('Θέμα ενότητας 2');

        expect(section1Index).toBeGreaterThan(-1);
        expect(section2Index).toBeGreaterThan(-1);
        expect(section1Index).toBeLessThan(section2Index);
    });
});

describe('minutes TOC page links', () => {
    const decision = { decisionNumber: '425/2026', protocolNumber: null, excerpt: null, references: null, voteResultPhrase: null, unread: false };

    it('makes each TOC page number a link to its subject heading, which Word needs `\\h` for', async () => {
        const xml = await docxText(makeMinutesData({ subjects: [makeSubject({ subjectId: 'cmabc123', decision })] }));
        expect(xml).toContain('PAGEREF subject_cmabc123 \\h');
        expect(xml).toContain('w:name="subject_cmabc123"');
    });

    it('gives no page number to a subject the body does not print, so Word shows no missing-bookmark error', async () => {
        const xml = await docxText(makeMinutesData({ subjects: [
            makeSubject({ subjectId: 'printed', decision }),
            makeSubject({ subjectId: 'empty', agendaItemIndex: 2 }),
            makeSubject({ subjectId: 'withdrawn', agendaItemIndex: 3, withdrawn: true, decision }),
        ] }));
        expect(xml).toContain('PAGEREF subject_printed');
        expect(xml).not.toContain('PAGEREF subject_empty');
        expect(xml).not.toContain('PAGEREF subject_withdrawn');
    });
});

describe('minutes decision number', () => {
    it('renders decisionNumber, not protocolNumber', async () => {
        const text = await docxText(makeMinutesData({
            subjects: [makeSubject({
                decision: { decisionNumber: '425/2026', protocolNumber: '29967', excerpt: null, references: null, voteResultPhrase: null, unread: false },
            })],
        }));
        expect(text).toContain('425/2026');
        expect(text).not.toContain('29967');
    });

    it('renders nothing when decisionNumber is unknown, even if protocolNumber is set', async () => {
        const text = await docxText(makeMinutesData({
            subjects: [makeSubject({
                decision: { decisionNumber: null, protocolNumber: '29967', excerpt: null, references: null, voteResultPhrase: null, unread: false },
            })],
        }));
        expect(text).not.toContain('29967');
    });
});

/** Every visible text run of a document part, in order. */
function runsIn(xml: string): string[] {
    // Match `<w:t>` and `<w:t attr>` only. A bare `<w:t` prefix also matches
    // `<w:tbl>`, `<w:tblPr>` and `<w:tc>`, and pulls table and drawing XML into the runs.
    return [...xml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map(m => m[1]);
}

/** Every visible text run of the rendered document, in order. */
async function docxRuns(data: MinutesData): Promise<string[]> {
    return runsIn(await docxPart(await renderMinutes(data)));
}

/**
 * The guard on "the DOCX output does not change".
 *
 * `MinutesData` grew `subjects[].discussion` and `proceduralVotes` for the
 * decisions page, and the renderer is supposed to ignore both. The assertions
 * above this point check that a file comes back with a non-zero size, which
 * stays true when the renderer starts reading a new field, renames every
 * heading, or drops a whole section — so they cannot answer that question.
 *
 * These are differences, not an inventory snapshot: fill the two new fields in
 * and the rendered runs must come back identical. That survives unrelated
 * additions to the document, which a snapshot would not.
 */
describe('minutes output', () => {
    const member = (personId: string, name: string) =>
        ({ personId, name, party: 'ΝΔ', partyLabel: 'ΝΔ' });

    const populated = (overrides: Partial<MinutesData> = {}): MinutesData => makeMinutesData({
        councilComposition: {
            mayor: { name: 'Δήμαρχος', personId: 'mayor', note: null },
            president: { name: 'Πρόεδρος', personId: 'p1' },
            members: [member('p1', 'Άλφα'), member('p2', 'Βήτα')],
            substituteMembers: [],
        },
        absentMembers: [member('p2', 'Βήτα')],
        attendanceChanges: [{
            personId: 'p3', name: 'Γάμμα', type: 'arrival',
            atSubject: { id: 'subject-1', name: 'Έγκριση προϋπολογισμού', agendaItemIndex: 1, nonAgendaReason: null, outOfAgendaIndex: null },
        }],
        subjects: [makeSubject({
            decision: { decisionNumber: '425/2026', protocolNumber: '29967', excerpt: 'Εγκρίνει ομόφωνα.', references: null, voteResultPhrase: null, unread: false },
            transcriptEntries: [{
                type: 'speaker', speakerName: 'Άλφα', party: null, partyLabel: null, role: null,
                text: 'Τοποθέτηση επί του θέματος.', timestamp: 120,
            }],
        })],
        ...overrides,
    });

    it('renders the spine a reader would notice losing', async () => {
        const all = (await docxRuns(populated())).join('\n');
        expect(all).toContain('ΘΕΜΑ 1');
        expect(all).toContain('425/2026');
        expect(all).toContain('Τοποθέτηση επί του θέματος.');
        expect(all).toContain('Γάμμα');
    });

    it('ignores subjects[].discussion — filling it in changes nothing', async () => {
        const before = await docxRuns(populated());
        const after = await docxRuns(populated({
            subjects: [makeSubject({
                decision: { decisionNumber: '425/2026', protocolNumber: '29967', excerpt: 'Εγκρίνει ομόφωνα.', references: null, voteResultPhrase: null, unread: false },
                transcriptEntries: [{
                    type: 'speaker', speakerName: 'Άλφα', party: null, partyLabel: null, role: null,
                    text: 'Τοποθέτηση επί του θέματος.', timestamp: 120,
                }],
                discussion: { kind: 'discussed', seconds: 930, start: 42 },
            })],
        }));
        expect(after).toEqual(before);
    });

    it('ignores proceduralVotes — filling it in changes nothing', async () => {
        // No attendance changes on either side, so the vote data cannot bring a
        // section of its own back into an otherwise event-free document.
        const quiet = populated({ attendanceChanges: [] });
        const before = await docxRuns(quiet);
        const after = await docxRuns({
            ...quiet,
            proceduralVotes: [{ subjectId: 'subject-1', timestamp: 512 }],
        });
        expect(after).toEqual(before);
    });
});

/**
 * The roll call the minutes print before the first subject, run by run. The
 * decisions page reads the same lines, so a change here is a change there too.
 */
describe('minutes roll call', () => {
    it('prints a committee the mayor presides, with a substitute sitting in', async () => {
        expect(await docxRuns(committeeWithSubstitute())).toMatchSnapshot();
    });

    it('prints no «(ΔΗΜΑΡΧΟΣ)» after a committee president who is not the mayor, and no mayor line', async () => {
        const data = committeeWithSubstitute();
        data.councilComposition!.president = { name: 'Πετσέλης Χρήστος', personId: 'm1' };
        const runs = await docxRuns(data);
        expect(runs).toContain('Πετσέλης Χρήστος');
        expect(runs.join('\n')).not.toContain('ΔΗΜΑΡΧΟΣ');
    });

    it('prints the mayor\'s arrival once, in the note on the president\'s line of a committee the mayor presides', async () => {
        // getMinutesData puts a presiding mayor's arrivals and departures in the
        // note and leaves them out of the changes list.
        const data = committeeWithSubstitute();
        data.councilComposition!.mayor!.note = 'προσήλθε από το 3ο θέμα';
        data.attendanceChanges = [];
        const runs = await docxRuns(data);
        expect(runs[runs.indexOf('Μαλτέζος Ιωάννης (ΔΗΜΑΡΧΟΣ)') + 1]).toBe(' (προσήλθε από το 3ο θέμα)');
        expect(runs.filter(r => r.includes('από το 3ο θέμα'))).toHaveLength(1);
    });

    it('prints a council with the mayor apart and the president absent', async () => {
        expect(await docxRuns(councilWithAbsentPresident())).toMatchSnapshot();
    });

    it('prints a youth council with «ΜΕΛΗ» over its list, no ΔΗΜΑΡΧΟΣ line and no party after a name', async () => {
        const runs = await docxRuns(youthCouncilWithAbsentMember());
        expect(runs).toContain('ΜΕΛΗ (3)');
        expect(runs.join('\n')).not.toContain('ΔΗΜΑΡΧΟΣ');
        expect(runs.join('\n')).not.toContain('ΣΥΝΘΕΣΗ');
        const line = runs.indexOf('ΠΡΟΕΔΡΟΣ: ');
        expect(runs.slice(line, line + 2)).toEqual(['ΠΡΟΕΔΡΟΣ: ', 'Νεανίδη Μαρία']);
        expect(runs).toContain('Κατά την έναρξη της συνεδρίασης απουσίαζαν οι ');
        expect(runs[runs.indexOf('Νεαρός Γιώργος') + 1]).not.toMatch(/^ \(/);
    });

    it('names who presided first when the mayor who presides a committee was absent, and lists the mayor as absent with the office', async () => {
        // getMinutesData then puts the mayor's arrival in the changes list, and the note stays off the line.
        const data = committeeWithSubstitute();
        const composition = data.councilComposition!;
        composition.mayor!.note = 'ΑΠΩΝ';
        composition.presidedBy = { name: 'Πετσέλης Χρήστος', personId: 'm1' };
        data.absentMembers = [...data.absentMembers!, composition.members.find(m => m.personId === 'mayor')!];
        const runs = await docxRuns(data);
        const line = runs.indexOf('ΠΡΟΕΔΡΟΣ: ');
        expect(runs.slice(line, line + 3)).toEqual(['ΠΡΟΕΔΡΟΣ: ', 'Πετσέλης Χρήστος', ' (λόγω απουσίας του ΠΡΟΕΔΡΟΥ, ΔΗΜΑΡΧΟΥ Μαλτέζος Ιωάννης)']);
        expect(runs).toContain('Απόντες (2)');
        expect(runs[runs.indexOf('Μαλτέζος Ιωάννης') + 1]).toBe(' (ΠΡΟΕΔΡΟΣ, ΔΗΜΑΡΧΟΣ)');
        expect(runs.join('\n')).not.toContain('ΑΠΩΝ');
    });

    it('names who presided on a council whose president was absent, and puts the president in the absence sentence', async () => {
        const data = councilWithAbsentPresident();
        data.councilComposition!.presidedBy = { name: 'Παπαγιαννάκη Νίκη', personId: 'p3' };
        const runs = await docxRuns(data);
        const line = runs.indexOf('ΠΡΟΕΔΡΟΣ: ');
        expect(runs.slice(line, line + 3)).toEqual(['ΠΡΟΕΔΡΟΣ: ', 'Παπαγιαννάκη Νίκη', ' (λόγω απουσίας της ΠΡΟΕΔΡΟΥ Καραγιάννη Τάνια)']);
        expect(runs).toContain('Καραγιάννη Τάνια (ΠΡΟΕΔΡΟΣ), Λαμπρόπουλος Παναγιώτης');
    });

    describe('the choice for the ΠΡΟΕΔΡΟΣ line', () => {
        const rollCallRuns = async (data: MinutesData, presidentLine?: 'always' | 'whenNoted') => runsIn(await docxPart(await renderDocument(
            { name: 'Δοκιμή', layout: 'plain', blocks: [{ type: 'rollCall', settings: presidentLine ? { presidentLine } : {} }] },
            documentContext({ minutes: data }),
        )));
        /** A committee whose president is a plain member: the line holds the name only. */
        const committee = () => {
            const data = committeeWithSubstitute();
            data.councilComposition!.president = { name: 'Πετσέλης Χρήστος', personId: 'm1' };
            return data;
        };

        it('leaves out a line that holds the name only, and keeps the table', async () => {
            const always = await rollCallRuns(committee());
            const whenNoted = await rollCallRuns(committee(), 'whenNoted');

            expect(await rollCallRuns(committee(), 'always')).toEqual(always);
            expect(always.slice(0, 2)).toEqual(['ΠΡΟΕΔΡΟΣ: ', 'Πετσέλης Χρήστος']);
            expect(whenNoted).toEqual(always.slice(2));
            expect(whenNoted[0]).toBe('Παρόντες (4)');
        });

        it('keeps the line of a president who was absent', async () => {
            const data = committee();
            data.absentMembers = [...data.absentMembers!, data.councilComposition!.members.find(m => m.personId === 'm1')!];
            expect((await rollCallRuns(data, 'whenNoted')).slice(0, 3)).toEqual(['ΠΡΟΕΔΡΟΣ: ', 'Πετσέλης Χρήστος', ' (ΑΠΩΝ)']);
        });

        it('keeps the line that names who presided for an absent president', async () => {
            const data = councilWithAbsentPresident();
            data.councilComposition!.presidedBy = { name: 'Παπαγιαννάκη Νίκη', personId: 'p3' };
            const runs = await rollCallRuns(data, 'whenNoted');
            const line = runs.indexOf('ΠΡΟΕΔΡΟΣ: ');
            expect(runs.slice(line, line + 3)).toEqual(['ΠΡΟΕΔΡΟΣ: ', 'Παπαγιαννάκη Νίκη', ' (λόγω απουσίας της ΠΡΟΕΔΡΟΥ Καραγιάννη Τάνια)']);
        });

        it('keeps the line that holds the note of a mayor who presides', async () => {
            const data = committeeWithSubstitute();
            data.councilComposition!.mayor!.note = 'προσήλθε από το 3ο θέμα';
            expect((await rollCallRuns(data, 'whenNoted')).slice(0, 3)).toEqual(['ΠΡΟΕΔΡΟΣ: ', 'Μαλτέζος Ιωάννης (ΔΗΜΑΡΧΟΣ)', ' (προσήλθε από το 3ο θέμα)']);
        });
    });
});

/** The attendance of a committee at the start of the meeting is one table with two columns (#1058). */
describe('minutes attendance table of a committee', () => {
    const rollCallXml = async (data: MinutesData) =>
        docxPart(await renderDocument({ name: 'Δοκιμή', layout: 'plain', blocks: [{ type: 'rollCall' }] }, documentContext({ minutes: data })));
    /** The tables of a document part: each table is its rows, each row is its cells, each cell is its paragraphs as text. */
    const tablesIn = (xml: string): string[][][][] => [...xml.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>/g)].map(([table]) =>
        [...table.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map(([row]) =>
            [...row.matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map(([cell]) =>
                [...cell.matchAll(/<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g)].map(([paragraph]) => runsIn(paragraph).join('')))));

    // G1 and G2: the fixture has one absent member, and one substitute member who is present.
    it('prints one table: «Παρόντες (n)» with each present member, «Απόντες (n)» with each absent member, and no party', async () => {
        const xml = await rollCallXml(committeeWithSubstitute());

        expect(tablesIn(xml)).toEqual([[
            [['Παρόντες (4)'], ['Απόντες (1)']],
            [
                ['Μαλτέζος Ιωάννης', 'Πετσέλης Χρήστος', 'Λιόλιος Αντώνης', 'Δημάκης Γιώργος (αναπλ. μέλος)'],
                ['Κολεβέντης Φώτιος'],
            ],
        ]]);
        expect(runsIn(xml).join('\n')).not.toMatch(/ΠΑΡΟΝΤΑ ΜΕΛΗ|ΑΠΟΝΤΑ ΜΕΛΗ|Άργος Πρώτα|Νέα Πνοή|Επικεφαλής/);
    });

    it('prints the office of an absent president after the name, with no party', async () => {
        const data = committeeWithSubstitute();
        const composition = data.councilComposition!;
        composition.presidedBy = { name: 'Πετσέλης Χρήστος', personId: 'm1' };
        data.absentMembers = [...data.absentMembers!, composition.members.find(m => m.personId === 'mayor')!];

        const [[, [, absent]]] = tablesIn(await rollCallXml(data));
        expect(absent).toEqual(['Μαλτέζος Ιωάννης (ΠΡΟΕΔΡΟΣ, ΔΗΜΑΡΧΟΣ)', 'Κολεβέντης Φώτιος']);
    });

    // G4
    it('keeps the two columns when no member is absent: «Απόντες (0)» is empty', async () => {
        const data = committeeWithSubstitute();
        data.absentMembers = [];

        const [[headings, [present, absent]], ...others] = tablesIn(await rollCallXml(data));
        expect(others).toEqual([]);
        expect(headings).toEqual([['Παρόντες (5)'], ['Απόντες (0)']]);
        expect(present).toEqual(['Μαλτέζος Ιωάννης', 'Πετσέλης Χρήστος', 'Λιόλιος Αντώνης', 'Δημάκης Γιώργος (αναπλ. μέλος)', 'Κολεβέντης Φώτιος']);
        expect(absent).toEqual(['']);
    });

    it('prints no table for a committee meeting with no attendance', async () => {
        const data = committeeWithSubstitute();
        data.absentMembers = null;
        expect(tablesIn(await rollCallXml(data))).toEqual([]);
    });

    // G3: the roll call of the other bodies stays a list and a sentence.
    it.each([
        ['a council', councilWithAbsentPresident],
        ['a youth council', youthCouncilWithAbsentMember],
    ])('prints no table for %s', async (_name, data) => {
        expect(tablesIn(await rollCallXml(data()))).toEqual([]);
    });
});

describe('minutes vote result from the phrase', () => {
    const member = (personId: string, name: string) =>
        ({ personId, name, party: null, partyLabel: null });

    it('prints the phrase and still names the dissenters and the absent members', async () => {
        const runs = await docxRuns(makeMinutesData({
            subjects: [makeSubject({
                voteResult: {
                    forMembers: [],
                    againstMembers: [member('p2', 'Βήτα Βασίλης')],
                    abstainMembers: [member('p3', 'Γάμμα Γιώργος')],
                    presentMembers: [member('p4', 'Δέλτα Δήμητρα')],
                    didNotVoteMembers: [],
                    absentMembers: [member('p5', 'Έψιλον Ελένη')],
                    fromPhraseOnly: true,
                    outcome: 'majority',
                    phrase: 'Κατά πλειοψηφία με ΥΠΕΡ: 7 ψήφους, ΚΑΤΑ 1, ΛΕΥΚΟ 1',
                },
            })],
        }));
        const phraseAt = runs.indexOf('Κατά πλειοψηφία');
        expect(phraseAt).toBeGreaterThan(-1);
        expect(runs.slice(phraseAt + 1, phraseAt + 9)).toEqual([
            'ΚΑΤΑ (1): ', 'Βήτα Βασίλης',
            'ΛΕΥΚΑ (1): ', 'Γάμμα Γιώργος',
            'ΠΑΡΩΝ (1): ', 'Δέλτα Δήμητρα',
            'ΑΠΟΝΤΕΣ (1): ', 'Έψιλον Ελένη',
        ]);
        expect(runs.join('\n')).not.toContain('ΥΠΕΡ (');
    });
});

// G7: a template changes a setting of a block, and the block prints the other form.
describe('the settings of the blocks (#1036)', () => {
    const speech = (speakerName: string, role: string | null, text: string) =>
        ({ type: 'speaker' as const, speakerName, party: 'ΝΔ', partyLabel: 'ΝΔ', role, text, timestamp: 3725 });
    const data = makeMinutesData({
        councilComposition: {
            mayor: { name: 'Δήμαρχος', personId: 'mayor', note: null },
            president: { name: 'Πρόεδρος', personId: 'p1' },
            members: [{ personId: 'p1', name: 'Άλφα', party: 'ΝΔ', partyLabel: 'ΝΔ' }],
            substituteMembers: [],
        },
        absentMembers: [],
        preambleEntries: [speech('Κ. Κασάπης', 'Πρόεδρος', 'Αρχίζει η συνεδρίαση.')],
        subjects: [
            makeSubject({
                decision: { decisionNumber: '425/2026', protocolNumber: null, excerpt: 'Εγκρίνει ομόφωνα.', references: null, voteResultPhrase: null, unread: false },
                voteResult: {
                    forMembers: [{ personId: 'p1', name: 'Άλφα', party: null, partyLabel: null }],
                    againstMembers: [], abstainMembers: [], presentMembers: [], didNotVoteMembers: [], absentMembers: [],
                    fromPhraseOnly: false, passed: true, isUnanimous: true,
                },
                transcriptEntries: [speech('Θ. Πουρσαϊτίδης', null, 'Συμφωνώ με την εισήγηση.')],
            }),
            makeSubject({ subjectId: 'subject-2', agendaItemIndex: 2, name: 'Παραχώρηση χώρου', withdrawn: true }),
            makeSubject({ subjectId: 'subject-3', agendaItemIndex: null, nonAgendaReason: 'outOfAgenda', name: 'Κατεπείγουσα προμήθεια' }),
        ],
        epilogueEntries: [speech('Κ. Κασάπης', 'Πρόεδρος', 'Λύεται η συνεδρίαση.')],
    });
    const xmlOf = async (...blocks: DocumentTemplate['blocks']) =>
        docxPart(await renderDocument({ name: 'Δοκιμή', layout: 'plain', blocks }, documentContext({ minutes: data })));
    const PAGE_BREAK = '<w:pageBreakBefore/>';

    it.each(['preamble', 'subjects', 'epilogue'])('prints the speeches of the block «%s» on one line, with no party and no time', async type => {
        const detailed = runsIn(await xmlOf({ type }));
        const inline = runsIn(await xmlOf({ type, settings: { speeches: 'inline' } }));

        expect(detailed).toEqual(expect.arrayContaining(['01:02:05']));
        expect(detailed.join('|')).toContain('(ΝΔ)');
        expect(inline.join('|')).not.toMatch(/01:02:05|ΝΔ/);
        // The role stands first. A speaker with no role has the name alone, and the diaeresis stays on a capital.
        expect(inline.join('|')).toMatch(type === 'subjects'
            ? /ΘΕΜΑ 1: Έγκριση προϋπολογισμού\|Θ\. ΠΟΥΡΣΑΪΤΙΔΗΣ: \|Συμφωνώ με την εισήγηση\./
            : /ΠΡΟΕΔΡΟΣ \(Κ\. ΚΑΣΑΠΗΣ\): \|(Αρχίζει|Λύεται) η συνεδρίαση\./);
    });

    it('leaves the decision, the votes and the decision number out of the subjects', async () => {
        const decision = ['Εγκρίνει ομόφωνα.', 'ΥΠΕΡ (1): ', 'Αρ. Απόφασης: 425/2026'];

        expect(runsIn(await xmlOf({ type: 'subjects' }))).toEqual(expect.arrayContaining(decision));

        const hidden = runsIn(await xmlOf({ type: 'subjects', settings: { decision: 'hide' } }));
        for (const run of decision) expect(hidden).not.toContain(run);
        expect(hidden).toContain('Συμφωνώ με την εισήγηση.');
    });

    it('prints the subjects as a plain list: no table, no decision number and no page', async () => {
        const table = await xmlOf({ type: 'subjectList' });
        const list = await xmlOf({ type: 'subjectList', settings: { form: 'list' } });

        expect(table).toContain('<w:tbl>');
        expect(runsIn(table)).toContain('425/2026');
        expect(list).not.toMatch(/<w:tbl>|PAGEREF/);
        expect(runsIn(list)).toEqual([
            'ΘΕΜΑΤΑ ΗΜΕΡΗΣΙΑΣ ΔΙΑΤΑΞΗΣ',
            'ΘΕΜΑ 1: Έγκριση προϋπολογισμού',
            'ΘΕΜΑ 2: Παραχώρηση χώρου', ' (Αποσύρθηκε)',
            'ΕΚΤΟΣ ΗΜΕΡΗΣΙΑΣ ΔΙΑΤΑΞΗΣ ΘΕΜΑΤΑ',
            '1. Κατεπείγουσα προμήθεια',
        ]);
    });

    it.each(['rollCall', 'subjectList'])('starts the block after «%s» on the same page', async type => {
        expect(await xmlOf({ type })).toContain(PAGE_BREAK);
        expect(await xmlOf({ type, settings: { after: 'samePage' } })).not.toContain(PAGE_BREAK);
    });

    it('prints the title at the top of the first page: the same lines as the cover page, and the text starts under them', async () => {
        const lines = ['ΔΗΜΟΣ ΖΩΓΡΑΦΟΥ', 'Δημοτικό Συμβούλιο', 'ΠΡΑΚΤΙΚΑ ΣΥΝΕΔΡΙΑΣΗΣ', 'Τακτική Συνεδρίαση', 'Σάββατο, 15 Ιουνίου 2024, 21:00'];
        const cover = await xmlOf({ type: 'minutesTitlePage' });
        const heading = await xmlOf({ type: 'minutesTitlePage', settings: { form: 'heading' } });

        expect(runsIn(cover).filter(run => lines.includes(run))).toEqual(lines);
        expect(cover).toContain(PAGE_BREAK);
        expect(runsIn(heading)).toEqual([...lines, 'OpenCouncil · opencouncil.gr/city-1']);
        expect(heading).not.toContain(PAGE_BREAK);
    });
});

// The preview of a superadmin shows the class of each speech (#1132, G3).
describe('the classification marks of the preview (#1132)', () => {
    const speech = (text: string, debugStatus: string | null) =>
        ({ type: 'speaker' as const, speakerName: 'Κ. Κασάπης', party: 'ΝΔ', partyLabel: 'ΝΔ', role: 'Πρόεδρος', text, timestamp: 60, debugStatus });
    const data = makeMinutesData({
        preambleEntries: [speech('Αρχίζει η συνεδρίαση.', 'ATTENDANCE')],
        subjects: [makeSubject({
            preDiscussionEntries: [speech('Πριν από το θέμα.', null)],
            transcriptEntries: [
                speech('Συζήτηση.', 'SUBJECT_DISCUSSION'),
                { type: 'cross-subject', direction: 'start', subject: { id: 'subject-2', name: 'Άλλο θέμα' } },
                speech('Για το άλλο θέμα.', 'SUBJECT_DISCUSSION'),
                { type: 'cross-subject', direction: 'end', subject: { id: 'subject-2', name: 'Άλλο θέμα' } },
                speech('Ψηφοφορία.', 'VOTE'),
            ],
        })],
        epilogueEntries: [speech('Λύεται η συνεδρίαση.', 'OTHER')],
    });
    const template = (speeches: 'detailed' | 'inline'): DocumentTemplate => ({
        name: 'Δοκιμή',
        layout: 'plain',
        blocks: [{ type: 'preamble', settings: { speeches } }, { type: 'subjects', settings: { speeches } }, { type: 'epilogue', settings: { speeches } }],
    });
    const xmlOf = async (minutes: MinutesData, speeches: 'detailed' | 'inline') =>
        docxPart(await renderDocument(template(speeches), documentContext({ minutes })));
    const MARK = /<w:bookmarkStart w:name="(cls_[A-Z_]+_\d+)" w:id="\d+"\/><w:bookmarkEnd w:id="\d+"\/>/g;
    /** The library numbers the bookmarks across every document of a process: the numbers here are all «n». */
    const withoutNumbers = (xml: string) => xml.replace(/w:id="\d+"/g, 'w:id="n"');

    it.each(['detailed', 'inline'] as const)('puts the mark of each speech at the start of its paragraph, in the «%s» form', async speeches => {
        const xml = await xmlOf(markClassification(data), speeches);

        expect([...xml.matchAll(MARK)].map(mark => mark[1])).toEqual([
            'cls_ATTENDANCE_0', 'cls_OTHER_1', 'cls_SUBJECT_DISCUSSION_2', 'cls_CROSS_SUBJECT_3', 'cls_VOTE_4', 'cls_OTHER_5',
        ]);
        // The mark is the first child of the paragraph, before the name of the speaker
        const paragraph = xml.split('<w:p>').find(part => part.includes('cls_VOTE_4'));
        expect(paragraph).toMatch(/^<w:pPr>.*?<\/w:pPr><w:bookmarkStart w:name="cls_VOTE_4"/);
    });

    it.each(['detailed', 'inline'] as const)('changes nothing else of the document, in the «%s» form', async speeches => {
        const plain = await xmlOf(data, speeches);
        const marked = await xmlOf(markClassification(data), speeches);

        expect(plain).not.toContain('cls_');
        expect(withoutNumbers(marked.replace(MARK, ''))).toBe(withoutNumbers(plain));
    });
});
