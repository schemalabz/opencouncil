/** @jest-environment node */
const mockWithRight = jest.fn();
jest.mock('@/lib/auth', () => ({
    withRight: (...args: unknown[]) => mockWithRight(...args),
    getCurrentUser: async () => ({ id: 'u1' }),
}));
jest.mock('next/cache', () => ({ revalidateTag: jest.fn() }));

const mockWrites = {
    saveAttendance: jest.fn(), clearItemEntry: jest.fn(), removeOutOfAgendaItem: jest.fn(), setNoOutOfAgendaItems: jest.fn(), saveItemTitle: jest.fn(),
};
jest.mock('@/lib/db/meetingEntry', () => ({
    MeetingEntryError: class extends Error {},
    getMeetingEntry: async () => ({}),
    saveAttendance: (...args: unknown[]) => mockWrites.saveAttendance(...args),
    clearItemEntry: (...args: unknown[]) => mockWrites.clearItemEntry(...args),
    removeOutOfAgendaItem: (...args: unknown[]) => mockWrites.removeOutOfAgendaItem(...args),
    saveItemTitle: (...args: unknown[]) => mockWrites.saveItemTitle(...args),
    setNoOutOfAgendaItems: (...args: unknown[]) => mockWrites.setNoOutOfAgendaItems(...args),
}));

import { clearItemEntry, removeOutOfAgendaItem, saveAttendance, saveItemTitle, setNoOutOfAgendaItems } from '../meetingEntry';

const INVALID = { ok: false, code: 'invalid' };

beforeEach(() => {
    mockWithRight.mockReset().mockResolvedValue(true);
    Object.values(mockWrites).forEach(write => write.mockReset());
});

describe.each([
    ['clearItemEntry', clearItemEntry, mockWrites.clearItemEntry, ['c1', 'm1', 'u1', 's1']],
    ['removeOutOfAgendaItem', removeOutOfAgendaItem, mockWrites.removeOutOfAgendaItem, ['c1', 'm1', 's1']],
] as const)('%s', (_, action, write, written) => {
    it.each([[undefined], [null], [''], ['  '], [7], [{ not: 's2' }], [['s1']]])('refuses %p as the id of a subject, and writes nothing', async id => {
        await expect(action('c1', 'm1', id as never)).resolves.toEqual(INVALID);
        expect(write).not.toHaveBeenCalled();
    });

    it('gives the id to the write as the schema reads it', async () => {
        await expect(action('c1', 'm1', ' s1 ')).resolves.toMatchObject({ ok: true });
        expect(write).toHaveBeenCalledWith(...written);
    });

    it('asks for the right before it reads the id', async () => {
        mockWithRight.mockRejectedValue(new Error('Not authorized'));
        await expect(action('c1', 'm1', '')).rejects.toThrow('Not authorized');
    });
});

describe('setNoOutOfAgendaItems', () => {
    it.each([[undefined], ['true'], [1]])('refuses %p, and writes nothing', async value => {
        await expect(setNoOutOfAgendaItems('c1', 'm1', value as never)).resolves.toEqual(INVALID);
        expect(mockWrites.setNoOutOfAgendaItems).not.toHaveBeenCalled();
    });

    it.each([true, false])('writes %p', async value => {
        await expect(setNoOutOfAgendaItems('c1', 'm1', value)).resolves.toMatchObject({ ok: true });
        expect(mockWrites.setNoOutOfAgendaItems).toHaveBeenCalledWith('c1', 'm1', value);
    });
});

describe('saveItemTitle', () => {
    it.each([
        ['s1', ''], ['s1', '  '], ['s1', null], ['s1', 'α'.repeat(5001)], ['', 'Τίτλος'], [undefined, 'Τίτλος'],
    ])('refuses the id %p with a title that is empty, too long or for no item, and writes nothing', async (id, title) => {
        await expect(saveItemTitle('c1', 'm1', id as never, title as never)).resolves.toEqual(INVALID);
        expect(mockWrites.saveItemTitle).not.toHaveBeenCalled();
    });

    it('writes the title as the schema reads it, for the person who saves', async () => {
        await expect(saveItemTitle('c1', 'm1', 's1', ' Τίτλος ')).resolves.toMatchObject({ ok: true });
        expect(mockWrites.saveItemTitle).toHaveBeenCalledWith('c1', 'm1', 'u1', 's1', 'Τίτλος');
    });

    it('asks for the right before it reads the title', async () => {
        mockWithRight.mockRejectedValue(new Error('Not authorized'));
        await expect(saveItemTitle('c1', 'm1', 's1', '')).rejects.toThrow('Not authorized');
    });
});

describe('saveAttendance', () => {
    it('refuses one person twice in the roll call with a code, and writes nothing', async () => {
        const rollCall = [{ personId: 'p1', status: 'PRESENT' as const }, { personId: 'p1', status: 'ABSENT' as const }];
        await expect(saveAttendance('c1', 'm1', { rollCall, changes: [] })).resolves.toEqual(INVALID);
        expect(mockWrites.saveAttendance).not.toHaveBeenCalled();
    });
});
