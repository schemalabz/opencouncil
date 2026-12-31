import { decodeBlockTypes, encodeBlockTypes, generateMeetingFileName } from '../download';

describe('generateMeetingFileName', () => {
    it('names the file after the city and the meeting', () => {
        expect(generateMeetingFileName('athens', 'jun18_3_2026', 'docx')).toBe('athens_council_meeting_jun18_3_2026.docx');
    });

    it('keeps only the characters a Content-Disposition header can carry', () => {
        // A Greek letter would make the Response constructor throw; a quote would end the header's filename early.
        expect(generateMeetingFileName('athens', 'συνεδρίαση_1"(β)', 'docx')).toBe('athens_council_meeting__1.docx');
    });
});

// #1131: the types of the blocks go in a response header of the minutes DOCX.
describe('the header with the types of the blocks', () => {
    it('gives the types back as they were, in their order', () => {
        const types = ['minutesTitlePage', 'θέματα', 'a,b'];

        expect(decodeBlockTypes(encodeBlockTypes(types))).toEqual(types);
        expect(encodeBlockTypes(['rollCall', 'subjects'])).toBe('rollCall,subjects');
        expect(encodeBlockTypes(types)).toMatch(/^[\x21-\x7e]+$/);
    });

    it('reads no header, or an empty header, as no block', () => {
        expect(decodeBlockTypes(null)).toEqual([]);
        expect(decodeBlockTypes('')).toEqual([]);
    });
});
