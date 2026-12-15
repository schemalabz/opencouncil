import { buildMeetingGroups, documentCounts, orphanDocumentCount } from './meetingGroups';
import type { CityMeetingRow, MeetingConflictDocument, MeetingDocument } from '@/lib/db/decisionHealthDetail';
import type { MissingSessionGroup } from '@/lib/db/decisionHealthState';
import { DOCS_PER_MEETING_CAP, emptyCoverage } from '@/lib/db/decisionHealthDerive';

const doc = (id: string): MeetingDocument => ({ id, ada: `ADA-${id}`, decisionNumber: null, title: null, pdfUrl: 'p' });

const conflict = (id: string): MeetingConflictDocument => ({
    document: doc(id), holder: { subjectId: `h-${id}`, subjectName: 'H', cityId: 'c', councilMeetingId: 'm-h' }, claim: null,
});

/** A meeting row whose counts follow its documents, unless a test overrides them. */
const meeting = (id: string, docs: { conflicts?: string[]; unplaced?: string[] } = {}, over: Partial<CityMeetingRow> = {}): CityMeetingRow => ({
    id, name: `Συνεδρίαση ${id}`, name_en: null, kind: null, urgent: false, sessionNumber: null, dateTime: new Date('2026-04-06T09:00:00Z'), surplus: 0, administrativeBodyId: 'b1', sessionDate: '2026-02-11',
    coverage: { ...emptyCoverage(), eligibleSubjects: 4, linkedSubjects: 4, contentLinks: 4 },
    unplaced: docs.unplaced?.length ?? 0, conflicts: docs.conflicts?.length ?? 0, pollFailed: false,
    conflictDocuments: (docs.conflicts ?? []).map(conflict),
    unplacedDocuments: (docs.unplaced ?? []).map(doc),
    ...over,
});

describe('buildMeetingGroups', () => {
    it('lists each meeting with the documents it carries, keeping the row order given', () => {
        const groups = buildMeetingGroups([
            meeting('m1', { conflicts: ['c1'], unplaced: ['u1'] }),
            meeting('m2', { unplaced: ['u2'] }),
        ], 'pending');

        expect(groups.map(g => g.meeting.id)).toEqual(['m1', 'm2']);
        expect(groups[0].rows.map(r => r.kind)).toEqual(['conflict', 'unplaced']);
        expect(groups[1].rows).toHaveLength(1);
    });

    it('keeps a meeting whose only work is a coverage gap, with no rows under it', () => {
        const gap = meeting('m1', {}, {
            coverage: {
                ...emptyCoverage(), eligibleSubjects: 3, linkedSubjects: 0,
                unmatchedTaxonomy: { notProcessed: 0, candidatesUnmatched: 3, nothingFetched: 0, duplicateSubject: 0 },
            },
        });
        const groups = buildMeetingGroups([gap], 'pending');
        expect(groups).toHaveLength(1);
        expect(groups[0].rows).toEqual([]);
    });

    it('narrows to the meetings holding the chosen queue', () => {
        const meetings = [meeting('m1', { conflicts: ['c1'] }), meeting('m2', { unplaced: ['u2'] })];
        expect(buildMeetingGroups(meetings, 'conflicts').map(g => g.meeting.id)).toEqual(['m1']);
        expect(buildMeetingGroups(meetings, 'unplaced').map(g => g.meeting.id)).toEqual(['m2']);
    });

    it('shows only the chosen kind of row under a kept meeting', () => {
        const groups = buildMeetingGroups([meeting('m1', { conflicts: ['c1'], unplaced: ['u1'] })], 'conflicts');
        expect(groups[0].rows.map(r => r.kind)).toEqual(['conflict']);
    });

    it('yields no meeting groups for the orphan filter', () => {
        expect(buildMeetingGroups([meeting('m1', { unplaced: ['u1'] })], 'noSession')).toEqual([]);
    });

    it('caps the documents under one meeting and counts the remainder from the totals', () => {
        // The data layer already capped the list; the count still holds every document.
        const listed = Array.from({ length: DOCS_PER_MEETING_CAP }, (_, i) => `u${i}`);
        const groups = buildMeetingGroups([meeting('m1', { unplaced: listed }, { unplaced: DOCS_PER_MEETING_CAP + 7 })], 'pending');
        expect(groups[0].rows).toHaveLength(DOCS_PER_MEETING_CAP);
        expect(groups[0].hiddenRows).toBe(7);
    });

    it('caps conflicts and unplaced documents together, conflicts first', () => {
        const unplaced = Array.from({ length: DOCS_PER_MEETING_CAP }, (_, i) => `u${i}`);
        const groups = buildMeetingGroups([meeting('m1', { conflicts: ['c1', 'c2'], unplaced })], 'pending');
        expect(groups[0].rows).toHaveLength(DOCS_PER_MEETING_CAP);
        expect(groups[0].rows.slice(0, 2).map(r => r.kind)).toEqual(['conflict', 'conflict']);
        expect(groups[0].hiddenRows).toBe(2);
    });
});

describe('documentCounts', () => {
    it('sums the counts of the rows, not the lengths of their capped lists', () => {
        expect(documentCounts([
            meeting('m1', { conflicts: ['c1'], unplaced: ['u1'] }, { unplaced: 40 }),
            meeting('m2', { unplaced: ['u2'] }),
        ])).toEqual({ conflicts: 1, unplaced: 41 });
    });
});

describe('orphanDocumentCount', () => {
    const missing: MissingSessionGroup = {
        date: '2026-02-13', kind: 'nearbySessionMissing', nearestMeetingDays: 2,
        documents: [
            { ada: 'A', decisionNumber: null, title: null, pdfUrl: 'p' },
            { ada: 'B', decisionNumber: null, title: null, pdfUrl: 'p' },
        ],
    };

    it('counts the documents of every declared-date group', () => {
        expect(orphanDocumentCount({ missingSessions: [missing] })).toBe(2);
    });

    it('is empty when the city has no orphans', () => {
        expect(orphanDocumentCount({ missingSessions: [] })).toBe(0);
    });
});
