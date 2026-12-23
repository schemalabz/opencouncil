import React from 'react';
import { render, screen } from '@testing-library/react';
import { AdminSection } from '@/components/profile/AdminSection';

jest.mock('@/i18n/routing', () => ({
    Link: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}));

const t = (key: string) => key;
const roleLabel = (role: string) => `role:${role}`;
const kindLabel = (scope: { kind: string; authorityType: string | null }) => `kind:${scope.authorityType ?? scope.kind}`;

const now = new Date('2026-11-03T10:00:00Z');
const grant = (overrides: Partial<React.ComponentProps<typeof AdminSection>['user']['administers'][number]>) => ({
    id: 'g1',
    role: 'admin' as const,
    createdAt: now,
    acceptedAt: now,
    revokedAt: null,
    ...overrides,
});

describe('AdminSection', () => {
    it('names a body with its city, since many cities have a body of the same name', () => {
        render(
            <AdminSection
                user={{
                    isSuperAdmin: false,
                    administers: [grant({ administrativeBody: { id: 'b1', cityId: 'argithea', name: 'Δημοτική Επιτροπή', city: { name: 'Αργιθέα' } } })],
                }}
                t={t}
                roleLabel={roleLabel}
                kindLabel={kindLabel}
            />,
        );
        expect(screen.getByText('Δημοτική Επιτροπή, Αργιθέα')).toBeInTheDocument();
        expect(screen.getByText('kind:body · role:admin')).toBeInTheDocument();
        expect(screen.getByRole('link')).toHaveAttribute('href', '/argithea/bodies/b1');
    });

    it('names a city by its name alone', () => {
        render(
            <AdminSection
                user={{ isSuperAdmin: false, administers: [grant({ role: 'records', city: { id: 'argithea', name: 'Αργιθέα' } })] }}
                t={t}
                roleLabel={roleLabel}
                kindLabel={kindLabel}
            />,
        );
        expect(screen.getByText('Αργιθέα')).toBeInTheDocument();
        expect(screen.getByText('kind:city · role:records')).toBeInTheDocument();
    });

    // A region is a city row. The label of its kind must not be the label of a municipality.
    it('passes the kind of the city to the label', () => {
        render(
            <AdminSection
                user={{ isSuperAdmin: false, administers: [grant({ city: { id: 'attica', name: 'Αττική', authorityType: 'region' } })] }}
                t={t}
                roleLabel={roleLabel}
                kindLabel={kindLabel}
            />,
        );
        expect(screen.getByText('kind:region · role:admin')).toBeInTheDocument();
    });

    it('shows no row for a pending invite, and nothing at all without a right', () => {
        const { container } = render(
            <AdminSection
                user={{ isSuperAdmin: false, administers: [grant({ acceptedAt: null, city: { id: 'argithea', name: 'Αργιθέα' } })] }}
                t={t}
                roleLabel={roleLabel}
                kindLabel={kindLabel}
            />,
        );
        expect(container).toBeEmptyDOMElement();
    });
});
