import { render, screen } from '@testing-library/react';
import { EmbedMeetingCard } from '../EmbedMeetingCard';
import type { CouncilMeetingWithSubjectPreview } from '@/lib/db/meetings';

jest.mock('@/components/icon', () => ({ __esModule: true, default: () => null }));

const meeting = {
    id: 'm1', cityId: 'zografou', name: 'Δημοτικό Συμβούλιο', name_en: 'City Council', kind: null, urgent: false, sessionNumber: null,
    dateTime: new Date('2026-01-15T16:00:00Z'), scheduleStatus: 'scheduled', administrativeBody: null, subjects: [],
} as unknown as CouncilMeetingWithSubjectPreview;
const translations = { subjects: 'Θέματα', more: 'ακόμη', watchLive: 'Ζωντανά', scheduleStatus: { postponed: 'Αναβλήθηκε', cancelled: 'Ακυρώθηκε' } };

describe('EmbedMeetingCard', () => {
    it('tags its link, so a click counts as widget traffic', () => {
        render(<EmbedMeetingCard meeting={meeting} locale="el" showSubjects baseUrl="https://example.test" cityTimezone="Europe/Athens" translations={translations} isUpcoming={false} />);
        expect(screen.getByRole('link')).toHaveAttribute('href', 'https://example.test/zografou/m1?utm_source=widget&utm_medium=embed&utm_campaign=meetings&utm_content=zografou');
    });
});
