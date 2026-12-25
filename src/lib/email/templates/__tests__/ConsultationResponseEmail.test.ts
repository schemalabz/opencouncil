import { consultationResponseCopy } from '../ConsultationResponseEmail';

describe('consultationResponseCopy', () => {
    it('tells the parties to continue by replying to everyone', () => {
        expect(consultationResponseCopy('el', 'municipality').continueOutside).toBe(
            'Η συζήτηση δεν μπορεί να συνεχιστεί μέσα στην πλατφόρμα της διαβούλευσης. Μπορείτε όμως να τη συνεχίσετε μεταξύ σας, απαντώντας σε όλους σε αυτό το email.'
        );
    });

    it('names the consultation in the subject and the municipality in the intro', () => {
        const copy = consultationResponseCopy('el', 'municipality');
        expect(copy.subject('ΣΕΣ')).toBe('Απάντηση του Δήμου στο σχόλιό σας — «ΣΕΣ»');
        expect(copy.heading).toBe('Ο Δήμος απάντησε στο σχόλιό σας');
        expect(copy.intro('Δήμος Παπάγου - Χολαργού', 'ΣΕΣ', 'Βουτσινά, δεξιά πλευρά'))
            .toBe('Ο Δήμος Παπάγου - Χολαργού απάντησε στο σχόλιο που αφήσατε στη διαβούλευση «ΣΕΣ», για «Βουτσινά, δεξιά πλευρά».');
        expect(copy.intro('Δήμος Παπάγου - Χολαργού', 'ΣΕΣ', null))
            .toBe('Ο Δήμος Παπάγου - Χολαργού απάντησε στο σχόλιο που αφήσατε στη διαβούλευση «ΣΕΣ».');
        expect(copy.theResponse).toBe('Η απάντηση του Δήμου');
        expect(copy.recipientsNote).toBe('Το email αυτό πηγαίνει σε εσάς και στον Δήμο. Με «Απάντηση σε όλους» η απάντησή σας φτάνει σε όλους.');
        expect(copy.greeting(null)).toBe('Γεια σας,');
    });

    it('gives a region its own article and noun (#994)', () => {
        const copy = consultationResponseCopy('el', 'region');
        expect(copy.subject('ΣΕΣ')).toBe('Απάντηση της Περιφέρειας στο σχόλιό σας — «ΣΕΣ»');
        expect(copy.heading).toBe('Η Περιφέρεια απάντησε στο σχόλιό σας');
        expect(copy.intro('Περιφέρεια Αττικής', 'ΣΕΣ', null))
            .toBe('Η Περιφέρεια Αττικής απάντησε στο σχόλιο που αφήσατε στη διαβούλευση «ΣΕΣ».');
        expect(copy.theResponse).toBe('Η απάντηση της Περιφέρειας');
        expect(copy.recipientsNote).toContain('σε εσάς και στην Περιφέρεια.');
        expect(copy.footer).toContain('εκ μέρους της Περιφέρειας.');
    });

    it.each([
        ['el', /δήμο|Δήμο/],
        ['en', /municipalit/i],
        ['fr', /commune/i],
        ['sr', /општин/i],
    ])('never names a municipality in the %s copy of a region', (locale, municipalWord) => {
        const copy = consultationResponseCopy(locale, 'region');
        const texts = [
            copy.subject('T'), copy.heading, copy.intro('Περιφέρεια Αττικής', 'T', null),
            copy.theResponse, copy.recipientsNote, copy.footer,
        ];
        for (const text of texts) expect(text).not.toMatch(municipalWord);
    });

    it('falls back to Greek for a locale without copy', () => {
        expect(consultationResponseCopy('xx', 'municipality').heading).toBe(consultationResponseCopy('el', 'municipality').heading);
        expect(consultationResponseCopy('fr', 'municipality').heading).not.toBe(consultationResponseCopy('el', 'municipality').heading);
    });
});
