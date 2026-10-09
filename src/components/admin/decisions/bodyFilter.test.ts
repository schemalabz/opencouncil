import type { CityDecisionDetail } from '@/lib/db/decisionHealthDetail';
import { narrowDetailToBody } from './bodyFilter';

const meetingRow = (id: string, administrativeBodyId: string | null, sessionDate: string): CityDecisionDetail['meetings'][number] => ({
    id, name: `Συνεδρίαση ${id}`, name_en: null, kind: null, urgent: false, sessionNumber: null, dateTime: new Date('2026-04-06T09:00:00Z'), surplus: 0, administrativeBodyId, sessionDate,
    coverage: 'tooFresh', unplaced: 1, conflicts: 0, pollFailed: false,
    conflictDocuments: [],
    unplacedDocuments: [{ id: `u-${id}`, ada: `A-${id}`, decisionNumber: null, title: null, pdfUrl: 'p' }],
});

const detail: CityDecisionDetail = {
    meetings: [meetingRow('m1', 'b1', '2025-01-10'), meetingRow('m2', 'b2', '2025-01-12'), meetingRow('m3', null, '2025-01-14')],
    missingSessions: [{ date: '2025-01-20', kind: 'sessionUnknown', nearestMeetingDays: 6, documents: [] }],
    timezone: 'Europe/Athens',
};

describe('narrowDetailToBody', () => {
    test('keeps only the meetings of the body, with their documents, and hides orphan sessions', () => {
        const n = narrowDetailToBody(detail, 'b1');
        expect(n.meetings.map(m => m.id)).toEqual(['m1']);
        expect(n.meetings[0].unplacedDocuments.map(u => u.id)).toEqual(['u-m1']);
        expect(n.missingSessions).toEqual([]);
    });

    test('null selects the meetings that carry no body', () => {
        expect(narrowDetailToBody(detail, null).meetings.map(m => m.id)).toEqual(['m3']);
    });
});
