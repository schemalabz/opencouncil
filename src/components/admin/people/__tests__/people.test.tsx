import { fireEvent, render, screen } from '@testing-library/react';
import People from '../people';
import type { PersonWithVoicePrints } from '@/lib/db/people';

jest.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
jest.mock('@/components/persons/PersonBadge', () => ({ PersonBadge: () => null }));
jest.mock('@/components/persons/VoicePrintConsentControl', () => ({ VoicePrintConsentControl: () => null }));
jest.mock('../voiceprint-actions', () => ({ VoiceprintActions: () => null }));
jest.mock('../bulk-voiceprint-dialog', () => ({ BulkVoiceprintDialog: () => null }));
jest.mock('@/components/ui/badge-picker', () => ({ BadgePicker: () => null }));

const person = (id: string, name: string) =>
    ({ id, cityId: 'c', name, name_en: name, image: null, roles: [], voicePrints: [], _count: { administrators: 0 } }) as unknown as PersonWithVoicePrints;

describe('People select-all', () => {
    it('is announced as mixed while only some people are ticked', () => {
        render(<People roleCity={{ language: 'el', authorityType: 'municipality' }} people={[person('p1', 'Άννα'), person('p2', 'Βασίλης')]} consents={{}} currentCityName='Αθήνα' qrEligibleIds={[]} />);
        const header = screen.getByRole('checkbox', { name: 'Select everyone shown' });
        expect(header).toHaveAttribute('aria-checked', 'false');

        fireEvent.click(screen.getByRole('checkbox', { name: 'Select Άννα' }));
        expect(header).toHaveAttribute('aria-checked', 'mixed');

        fireEvent.click(screen.getByRole('checkbox', { name: 'Select Βασίλης' }));
        expect(header).toHaveAttribute('aria-checked', 'true');
    });
});
