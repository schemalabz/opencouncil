import { renderToStaticMarkup } from 'react-dom/server';
import { ReviewAssignedEmail, reviewAssignedSubject } from '../ReviewAssignedEmail';

const props = {
    reviewerName: 'Δημήτρης Λαμπρινός',
    assignedBy: 'Νίκος',
    meetingLabel: 'Δημοτικό Συμβούλιο · 10 Μαρτίου 2026',
    authorityName: 'Περιφέρεια Αττικής',
    transcriptUrl: 'https://opencouncil.gr/attica/mar10_2026/transcript',
    reviewsUrl: 'https://opencouncil.gr/admin/reviews',
};

const anchorText = (html: string, href: string) =>
    html.match(new RegExp(`<a[^>]*href="${href}"[^>]*>([\\s\\S]*?)</a>`))?.[1] ?? '';

describe('the review assignment email', () => {
    it('names the meeting and the city in the subject', () => {
        expect(reviewAssignedSubject(props.meetingLabel, 'Αττική'))
            .toBe('Νέος έλεγχος: Δημοτικό Συμβούλιο · 10 Μαρτίου 2026, Αττική');
    });

    it('greets the reviewer in the vocative and says who assigned the review', () => {
        const html = renderToStaticMarkup(ReviewAssignedEmail(props));
        expect(html).toContain('Γεια σας Δημήτρη Λαμπρινό,');
        expect(html).toContain('Νίκος σας ανέθεσε τον έλεγχο');
    });

    it('shows the meeting under the official name of the city', () => {
        const html = renderToStaticMarkup(ReviewAssignedEmail(props));
        expect(html).toContain(props.meetingLabel);
        expect(html).toContain('Περιφέρεια Αττικής');
        expect(html).not.toContain('Δήμος');
    });

    it('puts the transcript on the button and all reviews on the link', () => {
        const html = renderToStaticMarkup(ReviewAssignedEmail(props));
        expect(anchorText(html, props.transcriptUrl)).toContain('Ανοίξτε την απομαγνητοφώνηση');
        expect(anchorText(html, props.reviewsUrl)).toContain('Όλοι οι έλεγχοι');
    });

    it('leaves out the assigner when the name is unknown', () => {
        const html = renderToStaticMarkup(ReviewAssignedEmail({ ...props, assignedBy: null }));
        expect(html).toContain('Σας ανατέθηκε ο έλεγχος');
    });
});
