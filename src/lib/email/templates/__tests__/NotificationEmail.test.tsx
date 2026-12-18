import { renderToStaticMarkup } from 'react-dom/server';
import { NotificationEmail, type NotificationEmailSubject } from '../NotificationEmail';

const subject = (id: string, introducedBy: NotificationEmailSubject['introducedBy']): NotificationEmailSubject => ({
    id,
    name: `Θέμα ${id}`,
    description: `Περιγραφή ${id}`,
    introducedBy,
});

const render = (...subjects: NotificationEmailSubject[]) => renderToStaticMarkup(NotificationEmail({
    type: 'beforeMeeting',
    meetingDate: new Date('2026-12-16T18:00:00Z'),
    administrativeBodyName: 'Δημοτικό Συμβούλιο',
    cityName: 'Δήμος Αθηναίων',
    subjects,
    notificationUrl: 'https://opencouncil.gr/el/notifications/n-1',
    unsubscribeUrl: 'https://opencouncil.gr/el/unsubscribe?token=t',
}));

describe('the introducer in the notification email', () => {
    it('shows the name and the role between the title and the description of the subject', () => {
        const html = render(subject('1', { name: 'Μαρία Παπαδοπούλου', role: 'Αντιδήμαρχος Πρασίνου' }));
        const line = html.indexOf('Εισηγητής: Μαρία Παπαδοπούλου, Αντιδήμαρχος Πρασίνου<');
        expect(line).toBeGreaterThan(html.indexOf('Θέμα 1'));
        expect(line).toBeLessThan(html.indexOf('Περιγραφή 1'));
    });

    it('shows the name alone when no role was active on the day of the meeting', () => {
        expect(render(subject('1', { name: 'Μαρία Παπαδοπούλου', role: null }))).toContain('Εισηγητής: Μαρία Παπαδοπούλου<');
    });

    it('leaves the line out only for the subject without an introducer', () => {
        const html = render(subject('1', null), subject('2', { name: 'Μαρία Παπαδοπούλου', role: null }));
        expect(html.match(/Εισηγητής/g)).toHaveLength(1);
        expect(html.indexOf('Εισηγητής')).toBeGreaterThan(html.indexOf('Θέμα 2'));
    });
});
