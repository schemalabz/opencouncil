import { Bookmark, Document, InternalHyperlink, Packer, Paragraph, TextRun } from 'docx';
import { renderAsync } from 'docx-preview';
import { speechParagraphs } from '@/lib/documents/docx/speeches';
import { markClassification, markSelector } from '@/lib/minutes/classification';
import type { MinutesData, MinutesSpeakerEntry } from '@/lib/minutes/types';

// The legend and the links of the window read what the package draws. The other
// tests of the window replace the package. These tests use the real package, so
// a new version that draws a bookmark or a link in another way fails here.
const speech = (text: string, debugStatus: string | null): MinutesSpeakerEntry =>
    ({ type: 'speaker', speakerName: 'Α. Ομιλητής', party: null, partyLabel: null, role: null, text, timestamp: 60, debugStatus });
const drawn = async (children: Paragraph[]) => {
    const file = await Packer.toBuffer(new Document({ sections: [{ children }] }));
    const pages = document.createElement('div');
    await renderAsync(new Uint8Array(file), pages, undefined, { renderAltChunks: false });
    return pages;
};

describe('what docx-preview draws for the minutes (#1132)', () => {
    it.each(['detailed', 'inline'] as const)('draws each classification mark as an element with the name as its id, inside the paragraph of the speech, in the «%s» form', async form => {
        const marked = markClassification({
            preambleEntries: [speech('Συζήτηση.', 'SUBJECT_DISCUSSION'), speech('Ψηφοφορία.', 'VOTE'), speech('Διαδικασία.', 'PROCEDURAL_VOTE')],
            subjects: [],
            epilogueEntries: [],
        } as unknown as MinutesData);

        const pages = await drawn(speechParagraphs(marked.preambleEntries, form));

        expect([...pages.querySelectorAll('[id^="cls_"]')].map(mark => mark.id)).toEqual(['cls_SUBJECT_DISCUSSION_0', 'cls_VOTE_1', 'cls_PROCEDURAL_VOTE_2']);
        const speechOf = (selector: string) => [...pages.querySelectorAll(selector)].map(mark => mark.closest('p')?.textContent);
        expect(speechOf(markSelector('SUBJECT_DISCUSSION'))).toEqual([expect.stringContaining('Συζήτηση.')]);
        expect(speechOf(markSelector('VOTE'))).toEqual([expect.stringContaining('Ψηφοφορία.')]);
        expect(speechOf(markSelector('PROCEDURAL_VOTE'))).toEqual([expect.stringContaining('Διαδικασία.')]);
    });

    it('draws a link to a bookmark as an address that starts with «#», and the bookmark as an element with that id', async () => {
        const pages = await drawn([
            new Paragraph({ children: [new InternalHyperlink({ anchor: 'subject_s1', children: [new TextRun('Το θέμα')] })] }),
            new Paragraph({ children: [new Bookmark({ id: 'subject_s1', children: [new TextRun('ΘΕΜΑ 1')] })] }),
        ]);

        expect(pages.querySelector('a')?.getAttribute('href')).toBe('#subject_s1');
        expect([...pages.querySelectorAll('[id]')].filter(element => element.id === 'subject_s1')).toHaveLength(1);
    });
});
