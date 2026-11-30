import { canEnterItem, holdsEntry, isEntryWithoutDocument, isOnlyEntry } from '../entry';

const subject = (over = {}) => ({ withdrawn: false, noDecision: false, withdrawnOrNoDecisionSetByOffice: false, ...over });
const document = { enteredByOffice: false, pdfUrl: 'https://example.com/1.pdf' };
const entry = { enteredByOffice: true, pdfUrl: null };
const entryWithDocument = { ...document, enteredByOffice: true };

describe('what an item holds of the office\'s entry', () => {
    it.each([
        ['an empty item', subject(), null, { holds: false, canEnter: true }],
        ['an entry with no document', subject(), entry, { holds: true, canEnter: true }],
        ['an entry with a document', subject(), entryWithDocument, { holds: true, canEnter: true }],
        ['only a document', subject(), document, { holds: false, canEnter: false }],
        ['a document, marked withdrawn by the office', subject({ withdrawn: true, withdrawnOrNoDecisionSetByOffice: true }), document, { holds: true, canEnter: true }],
        ['a document, marked withdrawn by a task', subject({ withdrawn: true }), document, { holds: false, canEnter: false }],
        ['a document, after an undo of the entry', subject({ withdrawnOrNoDecisionSetByOffice: true }), document, { holds: false, canEnter: false }],
        ['a decision that lost its document', subject(), { enteredByOffice: false, pdfUrl: null }, { holds: false, canEnter: true }],
    ])('%s', (_, item, decision, expected) => {
        expect({ holds: holdsEntry(item, decision), canEnter: canEnterItem(item, decision) }).toEqual(expected);
    });

    it('is an entry with no document until one is linked', () => {
        expect([null, entry, entryWithDocument, document].map(isEntryWithoutDocument)).toEqual([false, true, false, false]);
    });

    it('is only an entry while no reading of a document is kept', () => {
        expect(isOnlyEntry({ ...entry, extraction: null })).toBe(true);
        expect(isOnlyEntry({ ...entry, extraction: {} })).toBe(false);
        expect(isOnlyEntry({ ...entryWithDocument, extraction: null })).toBe(false);
    });
});
