import { buildFixedSentences, invitationSentence, quorumStartSentence, type FixedSentenceValues } from '../fixedSentences';

// Thursday 10 December 2026, 18:00 in Athens.
const values = (o: Partial<FixedSentenceValues> = {}): FixedSentenceValues => ({
    invitationProtocol: '12345/04-12-2026',
    presidentName: 'Γεώργιος Παπαδόπουλος',
    standIn: null,
    bodyName: 'Δημοτικό Συμβούλιο',
    municipalityName: 'Δήμος Χανίων',
    kind: 'ordinary',
    urgent: false,
    sessionNumber: 12,
    dateTime: new Date('2026-12-10T16:00:00Z'),
    timezone: 'Europe/Athens',
    format: 'inPerson',
    place: 'Αίθουσα Δημοτικού Συμβουλίου, Δημαρχείο',
    ...o,
});

describe('invitationSentence', () => {
    it('prints each value of the meeting', () => {
        expect(invitationSentence(values())).toEqual({
            text: 'Κατόπιν της με αρ. πρωτ. 12345/04-12-2026 πρόσκλησης του Προέδρου του Δημοτικού Συμβουλίου κ. Γεώργιος Παπαδόπουλος, '
                + 'συνήλθε, σε τακτική συνεδρίαση, το Δημοτικό Συμβούλιο του Δήμου Χανίων, '
                + 'την 10η Δεκεμβρίου 2026, ημέρα Πέμπτη και ώρα 18:00, δια ζώσης, στον χώρο «Αίθουσα Δημοτικού Συμβουλίου, Δημαρχείο».',
            missing: [],
        });
    });

    it('prints the feminine article for a president who is a woman', () => {
        const { text } = invitationSentence(values({ presidentName: 'Τίνα Καφατσάκη', bodyName: 'Δημοτική Επιτροπή' }));
        expect(text).toContain('πρόσκλησης της Προέδρου της Δημοτικής Επιτροπής κ. Τίνα Καφατσάκη, συνήλθε');
        expect(text).toContain('η Δημοτική Επιτροπή του Δήμου Χανίων,');
    });

    // G12: the meeting with no protocol number of the invitation.
    it('prints without the protocol phrase when the invitation has no protocol number', () => {
        const sentence = invitationSentence(values({ invitationProtocol: null }));
        expect(sentence.text).toMatch(/^Κατόπιν της πρόσκλησης του Προέδρου του Δημοτικού Συμβουλίου κ\. Γεώργιος Παπαδόπουλος, συνήλθε/);
        expect(sentence.text).not.toContain('αρ. πρωτ.');
        expect(sentence.missing).toEqual(['invitationProtocol']);
    });

    it('prints without the president phrase when the body has no president', () => {
        const sentence = invitationSentence(values({ presidentName: null }));
        expect(sentence.text).toMatch(/^Κατόπιν της με αρ\. πρωτ\. 12345\/04-12-2026 πρόσκλησης, συνήλθε, σε τακτική συνεδρίαση,/);
        expect(sentence.missing).toEqual(['presidentName']);
    });

    it('prints without the kind phrase when the meeting has no kind', () => {
        const sentence = invitationSentence(values({ kind: null }));
        expect(sentence.text).toContain('κ. Γεώργιος Παπαδόπουλος, συνήλθε το Δημοτικό Συμβούλιο του Δήμου Χανίων, την 10η');
        expect(sentence.missing).toEqual(['meetingKind']);
    });

    it.each([null, '5η Δημοτική Κοινότητα'])('prints without the body when the sentence cannot name it (%s)', bodyName => {
        const sentence = invitationSentence(values({ bodyName }));
        expect(sentence.text).toContain('πρόσκλησης του Προέδρου κ. Γεώργιος Παπαδόπουλος, συνήλθε, σε τακτική συνεδρίαση, την 10η Δεκεμβρίου 2026');
        expect(sentence.text).not.toContain('Δήμου');
        expect(sentence.missing).toEqual(['bodyName']);
    });

    it('prints the body without the municipality when the name of the municipality has another shape', () => {
        const sentence = invitationSentence(values({ municipalityName: 'Περιφέρεια Θεσσαλίας' }));
        expect(sentence.text).toContain('σε τακτική συνεδρίαση, το Δημοτικό Συμβούλιο, την 10η');
        expect(sentence.missing).toEqual(['municipalityName']);
    });

    it('prints without the format phrase when the meeting has no format, and keeps the place', () => {
        const sentence = invitationSentence(values({ format: null }));
        expect(sentence.text).toMatch(/και ώρα 18:00, στον χώρο «Αίθουσα Δημοτικού Συμβουλίου, Δημαρχείο»\.$/);
        expect(sentence.missing).toEqual(['meetingFormat']);
    });

    it('prints without the place phrase when the meeting and its body have no place', () => {
        const sentence = invitationSentence(values({ place: null }));
        expect(sentence.text).toMatch(/και ώρα 18:00, δια ζώσης\.$/);
        expect(sentence.missing).toEqual(['place']);
    });

    it.each([
        ['remote', 'με τηλεδιάσκεψη'],
        ['byCirculation', 'δια περιφοράς'],
    ] as const)('prints no place for a %s meeting, and no place is missing', (format, words) => {
        const sentence = invitationSentence(values({ format, place: null }));
        expect(sentence.text).toMatch(new RegExp(`και ώρα 18:00, ${words}\\.$`));
        expect(sentence.missing).toEqual([]);
    });

    it('prints the two formats of a hybrid meeting, and its place', () => {
        expect(invitationSentence(values({ format: 'hybrid' })).text)
            .toMatch(/και ώρα 18:00, δια ζώσης και με τηλεδιάσκεψη, στον χώρο «/);
    });

    it.each([
        ['ordinary', false, 'σε τακτική συνεδρίαση'],
        ['ordinary', true, 'σε έκτακτη συνεδρίαση'],
        ['special', false, 'σε ειδική συνεδρίαση'],
        ['accountability', false, 'σε ειδική συνεδρίαση λογοδοσίας'],
        ['budget', true, 'σε έκτακτη ειδική συνεδρίαση προϋπολογισμού'],
    ] as const)('names a %s meeting (urgent: %s) as «%s»', (kind, urgent, phrase) => {
        expect(invitationSentence(values({ kind, urgent })).text).toContain(`, συνήλθε, ${phrase}, το Δημοτικό Συμβούλιο`);
    });

    it('names each missing value when the meeting holds only its date', () => {
        const sentence = invitationSentence(values({
            invitationProtocol: null, presidentName: null, bodyName: null, kind: null, format: null, place: null,
        }));
        expect(sentence.text).toBe('Κατόπιν της πρόσκλησης, συνήλθε την 10η Δεκεμβρίου 2026, ημέρα Πέμπτη και ώρα 18:00.');
        expect(sentence.missing.sort()).toEqual(['bodyName', 'invitationProtocol', 'meetingFormat', 'meetingKind', 'place', 'presidentName']);
    });

    it('reads the date and the time in the timezone of the municipality', () => {
        // 23:30 UTC on the 10th is 01:30 on Friday the 11th in Athens.
        expect(invitationSentence(values({ dateTime: new Date('2026-12-10T23:30:00Z') })).text)
            .toContain('την 11η Δεκεμβρίου 2026, ημέρα Παρασκευή και ώρα 01:30');
    });
});

describe('quorumStartSentence', () => {
    it('prints each value of the meeting', () => {
        expect(quorumStartSentence(values())).toEqual({
            text: 'Αφού διαπιστώθηκε η απαρτία, ο Πρόεδρος του Δημοτικού Συμβουλίου κ. Γεώργιος Παπαδόπουλος κήρυξε την έναρξη της 12ης συνεδρίασης.',
            missing: [],
        });
    });

    it('prints the feminine article for a president who is a woman', () => {
        expect(quorumStartSentence(values({ presidentName: 'Τίνα Καφατσάκη', bodyName: 'Δημοτική Επιτροπή' })).text)
            .toBe('Αφού διαπιστώθηκε η απαρτία, η Πρόεδρος της Δημοτικής Επιτροπής κ. Τίνα Καφατσάκη κήρυξε την έναρξη της 12ης συνεδρίασης.');
    });

    it('prints without the number when the meeting has no session number', () => {
        const sentence = quorumStartSentence(values({ sessionNumber: null }));
        expect(sentence.text).toBe('Αφού διαπιστώθηκε η απαρτία, ο Πρόεδρος του Δημοτικού Συμβουλίου κ. Γεώργιος Παπαδόπουλος κήρυξε την έναρξη της συνεδρίασης.');
        expect(sentence.missing).toEqual(['sessionNumber']);
    });

    it('prints without the body when the sentence cannot name it', () => {
        const sentence = quorumStartSentence(values({ bodyName: '5η Δημοτική Κοινότητα' }));
        expect(sentence.text).toBe('Αφού διαπιστώθηκε η απαρτία, ο Πρόεδρος κ. Γεώργιος Παπαδόπουλος κήρυξε την έναρξη της 12ης συνεδρίασης.');
        expect(sentence.missing).toEqual(['bodyName']);
    });

    it('names no person when the body has no president', () => {
        const sentence = quorumStartSentence(values({ presidentName: null }));
        expect(sentence.text).toBe('Αφού διαπιστώθηκε η απαρτία, κηρύχθηκε η έναρξη της 12ης συνεδρίασης.');
        expect(sentence.missing).toEqual(['presidentName']);
    });
});

// G13: a person other than the president presided.
describe('a meeting where another person presided', () => {
    it('names the president in the invitation and the person who presided at the start', () => {
        const sentences = buildFixedSentences(values({ standIn: { name: 'Χρήστος Πετσέλης' } }));
        expect(sentences.invitation.text).toContain('πρόσκλησης του Προέδρου του Δημοτικού Συμβουλίου κ. Γεώργιος Παπαδόπουλος, συνήλθε');
        expect(sentences.invitation.text).not.toContain('Πετσέλης');
        expect(sentences.quorumStart).toEqual({
            text: 'Αφού διαπιστώθηκε η απαρτία, ο Προεδρεύων κ. Χρήστος Πετσέλης κήρυξε την έναρξη της 12ης συνεδρίασης.',
            missing: [],
        });
    });

    it('gives a woman the title «η Προεδρεύουσα»', () => {
        expect(quorumStartSentence(values({ standIn: { name: 'Μαρία Γεωργίου' } })).text)
            .toBe('Αφού διαπιστώθηκε η απαρτία, η Προεδρεύουσα κ. Μαρία Γεωργίου κήρυξε την έναρξη της 12ης συνεδρίασης.');
    });

    it('does not ask for the name of the body: the title of the stand-in does not hold it', () => {
        expect(quorumStartSentence(values({ standIn: { name: 'Χρήστος Πετσέλης' }, bodyName: null })).missing).toEqual([]);
    });

    it('names no person, and not the president, when the person who presided is not on the roster', () => {
        const sentence = quorumStartSentence(values({ standIn: { name: null } }));
        expect(sentence.text).toBe('Αφού διαπιστώθηκε η απαρτία, κηρύχθηκε η έναρξη της 12ης συνεδρίασης.');
        expect(sentence.missing).toEqual(['presidingPerson']);
    });
});
