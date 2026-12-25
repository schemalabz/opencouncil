import { authEmailCopy, authEmailPurpose } from '../AuthEmail';

function magicLink(callbackUrl: string) {
    return `https://opencouncil.gr/api/auth/callback/resend?callbackUrl=${encodeURIComponent(callbackUrl)}&token=t&email=a%40b.gr`;
}

describe('authEmailPurpose', () => {
    it('recognises the link that publishes a pending consultation comment', () => {
        expect(authEmailPurpose(magicLink('https://opencouncil.gr/papagos-cholargos/consultation/ses?view=comment&entity=res-1&pending=cm123'))).toBe('confirmComment');
        expect(authEmailPurpose(magicLink('/papagos-cholargos/consultation/ses?view=comment&entity=res-1&pending=cm123'))).toBe('confirmComment');
    });

    it('treats every other link as a sign-in', () => {
        expect(authEmailPurpose(magicLink('https://opencouncil.gr/profile'))).toBe('signIn');
        expect(authEmailPurpose(magicLink('https://opencouncil.gr/papagos-cholargos/consultation/ses?view=comment&entity=res-1'))).toBe('signIn');
        expect(authEmailPurpose(magicLink('https://opencouncil.gr/papagos-cholargos/consultation/ses?view=comment&entity=res-1&posted=1'))).toBe('signIn');
        expect(authEmailPurpose('https://opencouncil.gr/api/auth/callback/resend?token=t')).toBe('signIn');
        expect(authEmailPurpose('not a url')).toBe('signIn');
    });

    it('gives the confirmation copy in the reader’s language', () => {
        expect(authEmailCopy('el', 'confirmComment').subject).toBe('Επιβεβαιώστε το σχόλιό σας');
        expect(authEmailCopy('el').subject).toBe('Συνδεθείτε στο OpenCouncil');
    });
});

describe('the confirmation of a comment names where the comment goes', () => {
    // The municipality texts are the texts from before regions, to the letter.
    it.each([
        ['el', 'Πατήστε το κουμπί για να δημοσιευτεί το σχόλιό σας στη διαβούλευση και να σταλεί στον Δήμο.'],
        ['en', 'Click the button to publish your comment on the consultation and send it to the municipality.'],
        ['fr', 'Cliquez sur le bouton pour publier votre commentaire dans la consultation et l’envoyer à la municipalité.'],
        ['sr', 'Кликните на дугме да бисте објавили коментар у јавној расправи и послали га општини.'],
        ['sr-Latn', 'Kliknite na dugme da biste objavili komentar u javnoj raspravi i poslali ga opštini.'],
    ])('keeps the text of a municipality in %s', (locale, body) => {
        expect(authEmailCopy(locale, 'confirmComment', 'municipality').body).toBe(body);
        // A caller that does not know the kind gets the same text.
        expect(authEmailCopy(locale, 'confirmComment').body).toBe(body);
    });

    it.each([
        ['el', 'Πατήστε το κουμπί για να δημοσιευτεί το σχόλιό σας στη διαβούλευση και να σταλεί στην Περιφέρεια.'],
        ['en', 'Click the button to publish your comment on the consultation and send it to the region.'],
        ['fr', 'Cliquez sur le bouton pour publier votre commentaire dans la consultation et l’envoyer à la région.'],
        ['sr', 'Кликните на дугме да бисте објавили коментар у јавној расправи и послали га региону.'],
        ['sr-Latn', 'Kliknite na dugme da biste objavili komentar u javnoj raspravi i poslali ga regionu.'],
    ])('names the region in %s', (locale, body) => {
        expect(authEmailCopy(locale, 'confirmComment', 'region').body).toBe(body);
    });

    it('leaves the sign-in email as it is for a region', () => {
        expect(authEmailCopy('el', 'signIn', 'region')).toEqual(authEmailCopy('el'));
    });
});
