import { render, screen } from '@testing-library/react';
import type { AuthorityType } from '@prisma/client';
import { ConsultationAuthorityProvider } from '../authorityContext';
import { MunicipalityResponse, ResponseEditor } from './CommentResponse';

jest.mock('@/components/RelativeTime', () => ({ RelativeTime: () => null }));
// sanitize-html ships ESM that Jest does not transform. The response body here is fixed test data.
jest.mock('@/lib/utils/sanitize', () => ({ getSafeCommentHtml: (body: string) => body }));

const response = { body: '<p>Θα το δούμε.</p>', createdAt: new Date('2026-10-13T09:00:00Z'), updatedAt: new Date('2026-10-13T09:00:00Z') };

function renderFor(authorityType: AuthorityType, children: React.ReactNode) {
    return render(<ConsultationAuthorityProvider authorityType={authorityType}>{children}</ConsultationAuthorityProvider>);
}

const editor = <ResponseEditor value="" onChange={jest.fn()} onSubmit={jest.fn()} onCancel={jest.fn()} isNew />;

describe('the response of the authority under a comment (#994)', () => {
    it('words the editor for a municipality', () => {
        renderFor('municipality', editor);

        expect(screen.getByLabelText('Η απάντηση του Δήμου')).toBeInTheDocument();
        expect(screen.getByText(/στο όνομα του Δήμου\. Ο πολίτης και ο Δήμος λαμβάνουν/)).toBeInTheDocument();
    });

    it('words the editor for a region, with its own article', () => {
        renderFor('region', editor);

        expect(screen.getByLabelText('Η απάντηση της Περιφέρειας')).toBeInTheDocument();
        expect(screen.getByText(/στο όνομα της Περιφέρειας\. Ο πολίτης και η Περιφέρεια λαμβάνουν/)).toBeInTheDocument();
        expect(screen.queryByText(/Δήμο/)).not.toBeInTheDocument();
    });

    it('shows the response under the official name', () => {
        renderFor('region', <MunicipalityResponse response={response} municipalityName="Περιφέρεια Αττικής" onEdit={jest.fn()} onDelete={jest.fn()} />);

        expect(screen.getByText('Περιφέρεια Αττικής')).toBeInTheDocument();
    });

    it('names the kind of the authority when the response has no official name', () => {
        renderFor('region', <MunicipalityResponse response={response} onEdit={jest.fn()} onDelete={jest.fn()} />);

        expect(screen.getByText('Περιφέρεια')).toBeInTheDocument();
    });
});
