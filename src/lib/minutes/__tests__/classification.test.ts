import { CLASSIFICATIONS, classificationOf, markClassification, markSelector } from '../classification';
import type { MinutesData, MinutesSpeakerEntry, MinutesSubject, MinutesTranscriptEntry } from '../types';

const speech = (debugStatus: string | null): MinutesSpeakerEntry =>
    ({ type: 'speaker', speakerName: 'Α', party: null, partyLabel: null, role: null, text: 'Λόγος', timestamp: 0, debugStatus });
const note = (direction: 'start' | 'end'): MinutesTranscriptEntry =>
    ({ type: 'cross-subject', direction, subject: { id: 's2', name: 'Άλλο θέμα' } });
const marksOf = (entries: MinutesTranscriptEntry[]) => entries.map(entry => (entry.type === 'speaker' ? entry.bookmark : entry.direction));

describe('classificationOf', () => {
    it.each(['SUBJECT_DISCUSSION', 'VOTE', 'PROCEDURAL_VOTE', 'ATTENDANCE'])('keeps the status «%s»', status => {
        expect(classificationOf(status, false)).toBe(status);
    });

    it.each([null, undefined, 'OTHER', 'A_NEW_STATUS'])('puts the status «%s» in OTHER', status => {
        expect(classificationOf(status, false)).toBe('OTHER');
    });

    it('puts a speech of a discussion that belongs to another subject in CROSS_SUBJECT, whatever its status', () => {
        expect(classificationOf('VOTE', true)).toBe('CROSS_SUBJECT');
    });
});

describe('markClassification', () => {
    const subject = { subjectId: 's1', preDiscussionEntries: [speech('ATTENDANCE')], transcriptEntries: [speech('SUBJECT_DISCUSSION'), note('start'), speech('VOTE'), note('end'), speech('VOTE')] } as MinutesSubject;
    const data = { preambleEntries: [speech(null)], subjects: [subject], epilogueEntries: [note('start'), speech('OTHER')] } as MinutesData;
    const marked = markClassification(data);

    it('names the class of each speech, with a number that no other mark of the document has', () => {
        expect(marksOf(marked.preambleEntries)).toEqual(['cls_OTHER_0']);
        expect(marksOf(marked.subjects[0].preDiscussionEntries)).toEqual(['cls_ATTENDANCE_1']);
        expect(marksOf(marked.subjects[0].transcriptEntries)).toEqual(['cls_SUBJECT_DISCUSSION_2', 'start', 'cls_CROSS_SUBJECT_3', 'end', 'cls_VOTE_4']);
    });

    it('starts each list of speeches outside a discussion of another subject', () => {
        // The transcript of the subject ended after its «end» note. The epilogue has its own «start» note.
        expect(marksOf(marked.epilogueEntries)).toEqual(['start', 'cls_CROSS_SUBJECT_5']);
        expect(marksOf(markClassification({ ...data, epilogueEntries: [speech('VOTE')] }).epilogueEntries)).toEqual(['cls_VOTE_5']);
    });

    it('does not carry a discussion of another subject from one list into the next', () => {
        // This list ends inside the discussion: no «end» note follows its «start» note
        const open = { ...subject, transcriptEntries: [note('start'), speech('VOTE')] } as MinutesSubject;
        const next = { ...subject, subjectId: 's2', transcriptEntries: [speech('VOTE')] } as MinutesSubject;
        const result = markClassification({ ...data, subjects: [open, next], epilogueEntries: [speech('OTHER')] });

        expect(marksOf(result.subjects[0].transcriptEntries)).toEqual(['start', 'cls_CROSS_SUBJECT_2']);
        expect(marksOf(result.subjects[1].preDiscussionEntries)).toEqual(['cls_ATTENDANCE_3']);
        expect(marksOf(result.subjects[1].transcriptEntries)).toEqual(['cls_VOTE_4']);
        expect(marksOf(result.epilogueEntries)).toEqual(['cls_OTHER_5']);
    });

    it('leaves the minutes that it got as they were', () => {
        expect(data.preambleEntries[0]).not.toHaveProperty('bookmark');
        expect(marked.subjects[0].subjectId).toBe('s1');
    });

    it('writes names that a DOCX bookmark can hold', () => {
        const names = [marked.preambleEntries, marked.subjects[0].transcriptEntries].flat().flatMap(entry => (entry.type === 'speaker' ? [entry.bookmark] : []));
        for (const name of names) expect(name).toMatch(/^[A-Za-z][A-Za-z0-9_]{0,39}$/);
    });
});

describe('markSelector', () => {
    const keys = CLASSIFICATIONS.map(({ key }) => key);

    it('selects by the start of the name that markClassification writes', () => {
        const marked = markClassification({ preambleEntries: [speech('PROCEDURAL_VOTE')], subjects: [], epilogueEntries: [] } as unknown as MinutesData);
        expect(marksOf(marked.preambleEntries)).toEqual(['cls_PROCEDURAL_VOTE_0']);
        expect(markSelector('PROCEDURAL_VOTE')).toBe('[id^="cls_PROCEDURAL_VOTE_"]');
    });

    // PROCEDURAL_VOTE ends with the name of VOTE, which does no harm. A class
    // with a name that starts with «VOTE_» would get the colour and the count of VOTE too.
    it.each(keys)('takes no mark of another class for «%s»', key => {
        for (const other of keys.filter(candidate => candidate !== key)) expect(`${other}_`.startsWith(`${key}_`)).toBe(false);
    });
});
