import { classificationOf, classificationOfMark, markClassification } from '../classification';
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

    it('leaves the minutes that it got as they were', () => {
        expect(data.preambleEntries[0]).not.toHaveProperty('bookmark');
        expect(marked.subjects[0].subjectId).toBe('s1');
    });

    it('writes names that a DOCX bookmark can hold, and that give the class back', () => {
        const names = [marked.preambleEntries, marked.subjects[0].transcriptEntries].flat().flatMap(entry => (entry.type === 'speaker' ? [entry.bookmark] : []));
        for (const name of names) expect(name).toMatch(/^[A-Za-z][A-Za-z0-9_]{0,39}$/);
        expect(classificationOfMark('cls_PROCEDURAL_VOTE_12')).toBe('PROCEDURAL_VOTE');
        expect(classificationOfMark('cls_VOTE_3')).toBe('VOTE');
        expect(classificationOfMark('cls_CROSS_SUBJECT_0')).toBe('CROSS_SUBJECT');
    });

    it('reads no class from a bookmark of the document itself', () => {
        expect(classificationOfMark('subject_s1')).toBeNull();
        expect(classificationOfMark('cls_UNKNOWN_1')).toBeNull();
    });
});
