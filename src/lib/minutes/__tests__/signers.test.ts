import { buildSigners, type SignerValues } from '../signers';

const values = (o: Partial<SignerValues> = {}): SignerValues =>
    ({ presidentName: 'Τίνα Καφατσάκη', standIn: null, secretaryOfRoster: null, storedSecretaryName: null, ...o });

describe('buildSigners', () => {
    it('prefers the secretary of the roster to the stored name', () => {
        expect(buildSigners(values({ secretaryOfRoster: 'Ελένη Α', storedSecretaryName: 'Γιώργος Β' })).secretary)
            .toEqual({ title: 'Γραμματέας', name: 'Ελένη Α' });
    });

    // The issue: the title of the secretary is «Γραμματέας» for each body. A stored name is free text, so no article reads a gender from it.
    it.each(['Γιώργος Υπαλλήλου', 'Βίκυ Γεωργίου', 'Υπαλλήλου Μαρία', 'κα Ελένη Α'])('gives the stored name %p the title with no article', (name) => {
        expect(buildSigners(values({ storedSecretaryName: name })).secretary).toEqual({ title: 'Γραμματέας', name });
    });

    it('reads a blank stored name as no secretary', () => {
        expect(buildSigners(values({ storedSecretaryName: '   ' }))).toEqual({
            secretary: null, presiding: { title: 'Η Πρόεδρος', name: 'Τίνα Καφατσάκη' }, missing: ['secretary'],
        });
    });

    it('gives the president the article of the first name', () => {
        expect(buildSigners(values({ presidentName: 'Χρήστος Πετσέλης' })).presiding).toEqual({ title: 'Ο Πρόεδρος', name: 'Χρήστος Πετσέλης' });
    });

    // G4
    it('gives a stand-in the title of the person who presided, and never the name of the president', () => {
        expect(buildSigners(values({ standIn: { name: 'Χρήστος Πετσέλης' } })).presiding).toEqual({ title: 'Ο Προεδρεύων', name: 'Χρήστος Πετσέλης' });
        expect(buildSigners(values({ standIn: { name: 'Μαρία Β' } })).presiding).toEqual({ title: 'Η Προεδρεύουσα', name: 'Μαρία Β' });
        expect(buildSigners(values({ standIn: { name: null } }))).toMatchObject({ presiding: null, missing: ['secretary', 'presidingPerson'] });
    });
});
