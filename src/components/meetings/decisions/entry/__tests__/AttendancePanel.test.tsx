import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { saveAttendance } from '@/lib/actions/meetingEntry';
import { AttendancePanel } from '../AttendancePanel';
import admin from '../../../../../../messages/en/admin.json';

// The Server Actions load next/cache, which jsdom cannot.
jest.mock('@/lib/actions/meetingEntry', () => ({ saveAttendance: jest.fn(), saveItemEntry: jest.fn(), clearItemEntry: jest.fn() }));
const mockSaveAttendance = saveAttendance as jest.MockedFunction<typeof saveAttendance>;

/** Which items of the meeting are withdrawn. */
let withdrawn: string[] = [];

beforeAll(() => { Element.prototype.hasPointerCapture = jest.fn(() => false); });
beforeEach(() => { mockSaveAttendance.mockReset(); withdrawn = []; });

type Props = React.ComponentProps<typeof AttendancePanel>;

const ALL_PRESENT = '3 present · 0 absent';
const ONE_ABSENT = '2 present · 1 absent';

const renderPanel = (over: Partial<Props> = {}) => render(
    <NextIntlClientProvider locale="en" messages={{ admin }}>
        <AttendancePanel
            cityId="c1"
            meetingId="m1"
            members={['Alpha', 'Beta', 'Gamma'].map(name => ({ id: name.toLowerCase(), name, partyId: null, onBody: true }))}
            rollCall={[]}
            changes={[]}
            items={[1, 2, 3, 4, 5].map(n => ({ id: `s${n}`, label: `Item ${n}`, withdrawn: withdrawn.includes(`s${n}`) }))}
            onSaved={jest.fn(async () => undefined)}
            onClose={jest.fn()}
            {...over}
        />
    </NextIntlClientProvider>,
);

const choose = async (index: number, option: string) => {
    await userEvent.click(screen.getAllByRole('combobox')[index]);
    await userEvent.click(await screen.findByRole('option', { name: option }));
};
const addChange = async (kind: 'Left' | 'Arrived', item: number, member = 'Alpha') => {
    await choose(0, member);
    await choose(1, kind);
    await choose(2, `Item ${item}`);
    await userEvent.click(screen.getByRole('button', { name: admin.decisionsPage.entry.add }));
};
const removeChange = async (line: string) => {
    const row = screen.getByText(line).parentElement!;
    await userEvent.click(within(row).getByRole('button', { name: admin.decisionsPage.entry.removePick }));
};

describe('AttendancePanel — the mark at the start', () => {
    it('leaves a member who left and came back present at the start', async () => {
        renderPanel();
        await addChange('Left', 2);
        expect(screen.getByText(ALL_PRESENT)).toBeInTheDocument();
        await addChange('Arrived', 5);
        expect(screen.getByText(ALL_PRESENT)).toBeInTheDocument();

        await userEvent.click(screen.getByRole('button', { name: admin.decisionsPage.entry.save }));
        expect(mockSaveAttendance).toHaveBeenCalledWith('c1', 'm1', {
            rollCall: ['alpha', 'beta', 'gamma'].map(personId => ({ personId, status: 'PRESENT' })),
            changes: [
                { personId: 'alpha', kind: 'DEPARTURE', subjectId: 's2' },
                { personId: 'alpha', kind: 'ARRIVAL', subjectId: 's5' },
            ],
        });
    });

    it('marks a member with an arrival alone absent at the start', async () => {
        renderPanel();
        await addChange('Arrived', 3);
        expect(screen.getByText(ONE_ABSENT)).toBeInTheDocument();
    });

    it('gives the same marks when the return is typed before the departure', async () => {
        renderPanel();
        await addChange('Arrived', 5);
        await addChange('Left', 2);
        expect(screen.getByText(ALL_PRESENT)).toBeInTheDocument();
    });

    it('marks the arrival when the departure is at a later item, or of another member', async () => {
        renderPanel();
        await addChange('Left', 5);
        await addChange('Left', 1, 'Beta');
        await addChange('Arrived', 2);
        expect(screen.getByText(ONE_ABSENT)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Alpha: present' })).toBeInTheDocument();
    });

    it('marks the arrival that stays alone when its departure is removed', async () => {
        renderPanel();
        await addChange('Left', 2);
        await addChange('Arrived', 5);
        await removeChange('Alpha left: absent from Item 2');
        expect(screen.getByText(ONE_ABSENT)).toBeInTheDocument();
    });

    it('corrects a saved arrival when the office adds the departure before it', async () => {
        renderPanel({
            rollCall: [{ personId: 'alpha', status: 'ABSENT' }],
            changes: [{ id: 'e1', personId: 'alpha', kind: 'ARRIVAL', subjectId: 's5' }],
        });
        await addChange('Left', 2);
        expect(screen.getByText(ALL_PRESENT)).toBeInTheDocument();
    });

    it('keeps the mark that the office set by hand', async () => {
        renderPanel();
        await addChange('Arrived', 3);
        await userEvent.click(screen.getByRole('checkbox', { name: 'Alpha' }));
        expect(screen.getByText(ALL_PRESENT)).toBeInTheDocument();
        await addChange('Left', 5);
        expect(screen.getByText(ALL_PRESENT)).toBeInTheDocument();

        await userEvent.click(screen.getByRole('checkbox', { name: 'Beta' }));
        await addChange('Left', 2, 'Beta');
        await addChange('Arrived', 4, 'Beta');
        expect(screen.getByText(ONE_ABSENT)).toBeInTheDocument();
    });

    describe('with a saved change at an item that is now withdrawn', () => {
        const saved = (kind: 'ARRIVAL' | 'DEPARTURE', subjectId: string, status: 'ABSENT' | 'PRESENT') => {
            withdrawn = [subjectId];
            renderPanel({ rollCall: [{ personId: 'alpha', status }], changes: [{ id: 'e1', personId: 'alpha', kind, subjectId }] });
        };

        it('names the item of the saved change, and offers it for no new one', async () => {
            saved('DEPARTURE', 's2', 'PRESENT');
            expect(screen.getByText('Alpha left: absent from Item 2')).toBeInTheDocument();
            await userEvent.click(screen.getAllByRole('combobox')[2]);
            expect(await screen.findByRole('option', { name: 'Item 3' })).toBeInTheDocument();
            expect(screen.queryByRole('option', { name: 'Item 2' })).not.toBeInTheDocument();
        });

        it.each([3, 5])('leaves the member who left there present at the start when they came back at item %s', async back => {
            saved('DEPARTURE', 's2', 'PRESENT');
            await addChange('Arrived', back);
            expect(screen.getByText(ALL_PRESENT)).toBeInTheDocument();
        });

        it('marks the member present at the start when a departure comes before the arrival there', async () => {
            saved('ARRIVAL', 's4', 'ABSENT');
            await addChange('Left', 2);
            expect(screen.getByText(ALL_PRESENT)).toBeInTheDocument();
        });

        it('does not count a change at the last item, which has no effect', async () => {
            saved('ARRIVAL', 's5', 'PRESENT');
            await addChange('Left', 2);
            await removeChange('Alpha left: absent from Item 2');
            expect(screen.getByText(ALL_PRESENT)).toBeInTheDocument();
        });
    });
});
