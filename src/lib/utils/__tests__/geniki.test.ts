import { nameGenitive } from '../geniki';

describe('nameGenitive', () => {
    it.each([
        ['Γεώργιος Παπαδόπουλος', 'Γεωργίου Παπαδόπουλου'],
        ['Νικόλαος Αλεξίου', 'Νικολάου Αλεξίου'],
        ['Βασίλειος Καραγιάννης', 'Βασιλείου Καραγιάννη'],
        ['Αλέξανδρος Σαμαράς', 'Αλέξανδρου Σαμαρά'],
        ['Άγγελος Οικονόμου', 'Άγγελου Οικονόμου'],
        ['Κωνσταντίνος Κοντός', 'Κωνσταντίνου Κοντού'],
        ['Γιώργος Δημητρίου', 'Γιώργου Δημητρίου'],
        ['Γιάννης Αντωνιάδης', 'Γιάννη Αντωνιάδη'],
        ['Παντελής Λουκάς', 'Παντελή Λουκά'],
        ['Ανδρέας Μπαλτάς', 'Ανδρέα Μπαλτά'],
    ])('puts each word of the name of a man in the genitive: %s', (name, genitive) => {
        expect(nameGenitive(name, false)).toBe(genitive);
    });

    it.each([
        ['Αναστάσιος Παπαγεωργίου', 'Αναστασίου Παπαγεωργίου'],
        ['Ιούλιος Χριστόπουλος', 'Ιουλίου Χριστόπουλου'],
        ['Θεόδωρος Χριστόπουλος', 'Θεόδωρου Χριστόπουλου'],
        ['Φώτιος Πούλιος', 'Φώτιου Πούλιου'],
    ])('moves the accent only of a word in «-ιος», «-ειος» or «-αος» with four or more syllables: %s', (name, genitive) => {
        expect(nameGenitive(name, false)).toBe(genitive);
    });

    it.each([
        ['Στέλιος Μακρής', 'Στέλιου Μακρή'],
        ['Χαράλαμπος Μακρής', 'Χαραλάμπους Μακρή'],
        ['Σπυρίδων Μακρής', 'Σπυρίδωνος Μακρή'],
    ])('reads the first names that the rules do not give: %s', (name, genitive) => {
        expect(nameGenitive(name, false)).toBe(genitive);
    });

    it.each([
        ['Μιχαήλ Γεωργίου', 'Μιχαήλ Γεωργίου'],
        ['Jean-Pierre Smith', 'Jean-Pierre Smith'],
    ])('keeps a word that has no ending of a Greek name of a man: %s', (name, genitive) => {
        expect(nameGenitive(name, false)).toBe(genitive);
    });

    it.each([
        ['Γεώργιος-Κωνσταντίνος Μακρής', 'Γεωργίου-Κωνσταντίνου Μακρή'],
        ['Παναγιώτης Μάριος Στρίκος-Μακρής', 'Παναγιώτη Μάριου Στρίκου-Μακρή'],
        ['Ιωάννης (Γιάννης) Μακρής', 'Ιωάννη (Γιάννη) Μακρή'],
    ])('reads each part of a name with more than two words: %s', (name, genitive) => {
        expect(nameGenitive(name, false)).toBe(genitive);
    });

    it.each([
        ['Παπαδόπουλος Γεώργιος', 'Παπαδόπουλου Γεωργίου'],
        ['Καλόγηρος Θεόδωρος', 'Καλόγηρου Θεόδωρου'],
        ['Μακρής-Παπαδόπουλος Νικόλαος', 'Μακρή-Παπαδόπουλου Νικολάου'],
        ['Μακρής Γρηγόριος', 'Μακρή Γρηγορίου'],
        ['Κοντός Στέφανος', 'Κοντού Στέφανου'],
    ])('gives the same form of each word of a man when the roster holds the surname first: %s', (name, genitive) => {
        expect(nameGenitive(name, false)).toBe(genitive);
        const reversed = (text: string) => text.split(' ').reverse().join(' ');
        expect(nameGenitive(reversed(name), false)).toBe(reversed(genitive));
    });

    it.each([
        ['Παντελεήμων Μακρής', 'Παντελεήμονος Μακρή'],
        ['Έκτωρ Μακρής', 'Έκτορος Μακρή'],
        ['Αχιλλεύς Μακρής', 'Αχιλλέως Μακρή'],
        ['Πόλυς Μακρής', 'Πόλυ Μακρή'],
        ['Ανδρέας Παπαχαραλάμπους', 'Ανδρέα Παπαχαραλάμπους'],
    ])('reads the endings that are not in «-ος», «-ας» or «-ης»: %s', (name, genitive) => {
        expect(nameGenitive(name, false)).toBe(genitive);
    });

    it('reads a name with the micro sign, with separate accents, or with extra spaces', () => {
        expect(nameGenitive('\u0394\u03ae\u00b5\u03b7\u03c4\u03c1\u03b1 Μακρή', true)).toBe('Δήμητρας Μακρή');
        expect(nameGenitive('Γεώργιος Παπαδόπουλος'.normalize('NFD'), false)).toBe('Γεωργίου Παπαδόπουλου');
        expect(nameGenitive(' Γεώργιος\u00a0 Μακρής ', false)).toBe('Γεωργίου Μακρή');
    });

    it.each([
        ['Μαρία Παπαδοπούλου', 'Μαρίας Παπαδοπούλου'],
        ['Ελένη Μακρή', 'Ελένης Μακρή'],
        ['Φωτεινή Σαμαρά', 'Φωτεινής Σαμαρά'],
        ['Αργυρώ Αντωνιάδου', 'Αργυρώς Αντωνιάδου'],
        ['Άννα-Μαρία Οικονόμου', 'Άννας-Μαρίας Οικονόμου'],
        ['Αικατερίνη Μακρή Γεωργάκα', 'Αικατερίνης Μακρή Γεωργάκα'],
        ['Ευγενία Μακρή - Αδαμοπούλου', 'Ευγενίας Μακρή - Αδαμοπούλου'],
        ['Ελευθερία (Λίτσα) Μακρή', 'Ελευθερίας (Λίτσας) Μακρή'],
    ])('puts only the first name of a woman in the genitive: %s', (name, genitive) => {
        expect(nameGenitive(name, true)).toBe(genitive);
    });
});
