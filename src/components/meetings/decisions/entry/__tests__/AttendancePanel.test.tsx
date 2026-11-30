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
/** Which items take no decision number while the numbers give the order. */
let estimated: string[] = [];
/** The items in the order of discussion; the table keeps the order 1 to 5. */
let discussed: number[];

beforeAll(() => { Element.prototype.hasPointerCapture = jest.fn(() => false); });
beforeEach(() => { mockSaveAttendance.mockReset(); withdrawn = []; estimated = []; discussed = [1, 2, 3, 4, 5]; });

type Props = React.ComponentProps<typeof AttendancePanel>;
const onChangesTyped = jest.fn();

const ALL_PRESENT = '3 present · 0 absent';
const ONE_ABSENT = '2 present · 1 absent';

const panel = (over: Partial<Props> = {}) => (
    <NextIntlClientProvider locale="en" messages={{ admin }}>
        <AttendancePanel
            cityId="c1"
            meetingId="m1"
            members={['Alpha', 'Beta', 'Gamma'].map(name => ({ id: name.toLowerCase(), name, partyId: null, onBody: true }))}
            rollCall={[]}
            changes={[]}
            items={[1, 2, 3, 4, 5].map(n => ({ id: `s${n}`, label: `Item ${n}`, withdrawn: withdrawn.includes(`s${n}`) }))}
            discussionOrder={discussed.map(n => ({ id: `s${n}`, withdrawn: withdrawn.includes(`s${n}`), placeEstimated: estimated.includes(`s${n}`) }))}
            discussionOrderKnown
            onChangesTyped={onChangesTyped}
            onSaved={jest.fn(async () => undefined)}
            onClose={jest.fn()}
            {...over}
        />
    </NextIntlClientProvider>
);
const renderPanel = (over: Partial<Props> = {}) => render(panel(over));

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

    it('tells the page what is typed, and that nothing is once the form closes', async () => {
        const { unmount } = renderPanel();
        await addChange('Left', 2);
        expect(onChangesTyped).toHaveBeenLastCalledWith([{ personId: 'alpha', kind: 'DEPARTURE', subjectId: 's2' }]);
        unmount();
        expect(onChangesTyped).toHaveBeenLastCalledWith(null);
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
        expect(screen.getByRole('checkbox', { name: 'Alpha' })).not.toBeChecked();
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

    it('leaves the mark open for a member who left and came back at one item, until a later change settles it', async () => {
        renderPanel();
        await addChange('Arrived', 2);
        expect(screen.getByRole('checkbox', { name: 'Alpha' })).toBeDisabled();
        await addChange('Left', 2);
        expect(screen.getByText(ALL_PRESENT)).toBeInTheDocument();
        await userEvent.click(screen.getByRole('checkbox', { name: 'Alpha' }));
        expect(screen.getByText(ONE_ABSENT)).toBeInTheDocument();
        await addChange('Left', 5);
        expect(screen.getByText(ALL_PRESENT)).toBeInTheDocument();
        expect(screen.getByRole('checkbox', { name: 'Alpha' })).toBeDisabled();
    });

    it.each([
        ['Left', 'Arrived', 'Alpha: left twice with no return in between. Is an arrival missing?'],
        ['Arrived', 'Left', 'Alpha: arrived twice with no departure in between. Is a departure missing?'],
    ] as const)('says that a change is missing after %s two times, saves all the same, and stops when it is added', async (twice, between, notice) => {
        renderPanel();
        await addChange(twice, 2);
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        await addChange(twice, 4);
        expect(screen.getByRole('status')).toHaveTextContent(notice);
        await userEvent.click(screen.getByRole('button', { name: admin.decisionsPage.entry.save }));
        expect(mockSaveAttendance.mock.calls[0][2].changes).toHaveLength(2);
        await addChange(between, 3);
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('keeps the mark that the office set by hand for a member with no change', async () => {
        renderPanel();
        await userEvent.click(screen.getByRole('checkbox', { name: 'Beta' }));
        await addChange('Left', 2);
        expect(screen.getByText(ONE_ABSENT)).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Beta: present' }));
        expect(screen.getByText(ALL_PRESENT)).toBeInTheDocument();
    });

    it('lets the changes of a member decide over the mark of the office, which shows again when the last change goes', async () => {
        renderPanel();
        await userEvent.click(screen.getByRole('checkbox', { name: 'Alpha' }));
        await addChange('Left', 2);
        expect(screen.getByText(ALL_PRESENT)).toBeInTheDocument();
        expect(screen.getByRole('checkbox', { name: 'Alpha' })).toBeDisabled();
        await removeChange('Alpha left: absent from Item 2');
        expect(screen.getByText(ONE_ABSENT)).toBeInTheDocument();
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Alpha: present' }));

        await addChange('Arrived', 3);
        expect(screen.getByText(ONE_ABSENT)).toBeInTheDocument();
        expect(screen.getByRole('checkbox', { name: 'Alpha' })).toBeDisabled();
        expect(screen.queryByRole('button', { name: 'Alpha: present' })).not.toBeInTheDocument();
        await removeChange('Alpha arrived: present from Item 3');
        expect(screen.getByText(ALL_PRESENT)).toBeInTheDocument();
    });

    it('leaves a member whose saved arrival is removed absent, until the office changes the mark', async () => {
        renderPanel({ rollCall: [{ personId: 'alpha', status: 'ABSENT' }], changes: [{ id: 'e1', personId: 'alpha', kind: 'ARRIVAL', subjectId: 's3' }] });
        await removeChange('Alpha arrived: present from Item 3');
        expect(screen.getByText(ONE_ABSENT)).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Alpha: present' }));
        expect(screen.getByText(ALL_PRESENT)).toBeInTheDocument();
    });

    it('reads the first change in the order of discussion, not of the table, and saves that mark', async () => {
        discussed = [2, 3, 1, 4, 5];
        renderPanel();
        await addChange('Arrived', 3);
        await addChange('Left', 1);
        expect(screen.getByText(ONE_ABSENT)).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: admin.decisionsPage.entry.save }));
        expect(mockSaveAttendance.mock.calls[0][2].rollCall[0]).toEqual({ personId: 'alpha', status: 'ABSENT' });
    });

    describe('an office that trusts the marks that the form shows', () => {
        const flip = (s: 'PRESENT' | 'ABSENT') => (s === 'PRESENT' ? 'ABSENT' : 'PRESENT');
        const counts = [0, 1, 2, 3];
        it.each(['PRESENT', 'ABSENT'] as const)('gets a notice whenever the mark is not the one of a member who was %s, for every way to come and go around three items', start => {
            const silent = counts.flatMap(x => counts.flatMap(y => counts.map(z => [x, y, z]))).filter(c => c.some(n => n > 0)).filter(perItem => {
                let status = start;
                const changes = perItem.flatMap((n, i) => Array.from({ length: n }, (_, k) => {
                    status = flip(status);
                    return { id: `e${i}${k}`, personId: 'alpha', kind: status === 'PRESENT' ? 'ARRIVAL' as const : 'DEPARTURE' as const, subjectId: `s${i + 1}` };
                }));
                const { unmount } = renderPanel({ changes });
                const shown = screen.getByRole('checkbox', { name: 'Alpha' }).getAttribute('aria-checked') === 'true' ? 'PRESENT' : 'ABSENT';
                const noticed = screen.queryByRole('status') !== null;
                unmount();
                return shown !== start && !noticed;
            });
            expect(silent).toEqual([]);
        });

        it('is asked for the start of a member who came and left at one item, with the mark that will be saved', async () => {
            renderPanel();
            await addChange('Arrived', 2);
            expect(screen.queryByRole('status')).not.toBeInTheDocument();
            await addChange('Left', 2);
            expect(screen.getByRole('status')).toHaveTextContent('Alpha: arrived and left at the same item (Item 2). Were they present at the start? They are now marked present.');
            await userEvent.click(screen.getByRole('checkbox', { name: 'Alpha' }));
            expect(screen.getByRole('status')).toHaveTextContent('They are now marked absent.');
            await userEvent.click(screen.getByRole('button', { name: admin.decisionsPage.entry.save }));
            expect(mockSaveAttendance.mock.calls[0][2].rollCall[0]).toEqual({ personId: 'alpha', status: 'ABSENT' });
        });

        it('hears that a departure contradicts the absence it marked, until it enters the arrival', async () => {
            renderPanel();
            await userEvent.click(screen.getByRole('checkbox', { name: 'Alpha' }));
            await addChange('Left', 3);
            expect(screen.getByRole('status')).toHaveTextContent('Alpha: marked absent at the start, but there is a departure at Item 3. Is an arrival missing? Without one, they count as present from the start.');
            expect(screen.getByText(ALL_PRESENT)).toBeInTheDocument();
            await addChange('Arrived', 2);
            expect(screen.queryByRole('status')).not.toBeInTheDocument();
            expect(screen.getByText(ONE_ABSENT)).toBeInTheDocument();
        });

        it('hears it also for an absence that it saved earlier with no change', async () => {
            renderPanel({ rollCall: [{ personId: 'alpha', status: 'ABSENT' }] });
            await addChange('Left', 3);
            expect(screen.getByRole('status')).toHaveTextContent('Alpha: marked absent at the start, but there is a departure at Item 3.');
        });

        it('hears nothing when it corrects an arrival, saved or not, to a departure', async () => {
            renderPanel({ rollCall: [{ personId: 'alpha', status: 'ABSENT' }], changes: [{ id: 'e1', personId: 'alpha', kind: 'ARRIVAL', subjectId: 's3' }] });
            await removeChange('Alpha arrived: present from Item 3');
            await addChange('Left', 3);
            expect(screen.queryByRole('status')).not.toBeInTheDocument();
        });

        it('hears that the order can still change, and that a correct entry stays, only while the order is not known', async () => {
            const changes = [2, 4].map(n => ({ id: `e${n}`, personId: 'alpha', kind: 'DEPARTURE' as const, subjectId: `s${n}` }));
            const { unmount } = renderPanel({ changes, discussionOrderKnown: false });
            expect(screen.getByRole('status')).toHaveTextContent('Is an arrival missing?');
            expect(screen.getByRole('status')).toHaveTextContent(admin.decisionsPage.entry.orderCanChange);
            unmount();
            const known = renderPanel({ changes });
            expect(screen.getByRole('status')).not.toHaveTextContent(admin.decisionsPage.entry.orderCanChange);
            known.unmount();
            // The question about the start does not depend on the order.
            renderPanel({ changes: [changes[0], { ...changes[0], id: 'e9', kind: 'ARRIVAL' }], discussionOrderKnown: false });
            expect(screen.getByRole('status')).toHaveTextContent('Were they present at the start?');
            expect(screen.getByRole('status')).not.toHaveTextContent(admin.decisionsPage.entry.orderCanChange);
        });
    });

    it('says that the place of an item with no number is an estimate, for a saved change and for one that is only typed', async () => {
        estimated = ['s2', 's3'];
        const { rerender } = renderPanel({ changes: [{ id: 'e1', personId: 'beta', kind: 'ARRIVAL', subjectId: 's3' }] });
        expect(screen.getByRole('status')).toHaveTextContent('Beta: arrival at Item 3, which has no decision number.');
        await addChange('Left', 2);
        expect(screen.getByRole('status')).toHaveTextContent('Alpha: departure at Item 2, which has no decision number. Its place in the order of discussion is an estimate.');
        await removeChange('Alpha left: absent from Item 2');
        await removeChange('Beta arrived: present from Item 3');
        await addChange('Left', 4);
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
        // The office marks item 4 withdrawn, or with no decision, while the form is open.
        estimated = ['s4'];
        rerender(panel());
        expect(screen.getByRole('status')).toHaveTextContent('Alpha: departure at Item 4, which has no decision number.');
    });

    describe('when the office removes an item while the form is open', () => {
        const without = (n: number) => ({ items: panel().props.children.props.items.filter((i: { id: string }) => i.id !== `s${n}`), discussionOrder: panel().props.children.props.discussionOrder.filter((i: { id: string }) => i.id !== `s${n}`) });

        it('moves what is typed at the item to the next one, and saves it there', async () => {
            const { rerender } = renderPanel();
            await addChange('Arrived', 2);
            await addChange('Left', 4, 'Beta');
            rerender(panel(without(2)));
            expect(screen.getByText('Alpha arrived: present from Item 3')).toBeInTheDocument();
            await userEvent.click(screen.getByRole('button', { name: admin.decisionsPage.entry.save }));
            expect(mockSaveAttendance.mock.calls[0][2]).toEqual({
                rollCall: [{ personId: 'alpha', status: 'ABSENT' }, { personId: 'beta', status: 'PRESENT' }, { personId: 'gamma', status: 'PRESENT' }],
                changes: [{ personId: 'alpha', kind: 'ARRIVAL', subjectId: 's3' }, { personId: 'beta', kind: 'DEPARTURE', subjectId: 's4' }],
            });
        });

        it('keeps the mark at the start when the changes of a member then meet at one item, and asks for it', async () => {
            const { rerender } = renderPanel();
            await addChange('Arrived', 2);
            await addChange('Left', 3);
            rerender(panel(without(2)));
            expect(screen.getByRole('checkbox', { name: 'Alpha' })).not.toBeChecked();
            expect(screen.getByRole('status')).toHaveTextContent('They are now marked absent.');
        });

        it('keeps the absence that the office marked when a departure typed by mistake goes with the last item', async () => {
            const { rerender } = renderPanel();
            await userEvent.click(screen.getByRole('checkbox', { name: 'Alpha' }));
            await addChange('Left', 5);
            rerender(panel(without(5)));
            expect(screen.getByText(ONE_ABSENT)).toBeInTheDocument();
            expect(screen.queryByRole('status')).not.toBeInTheDocument();
        });

        it('keeps the absence of a member whose arrival has no effect once the last item is withdrawn', async () => {
            const { rerender } = renderPanel();
            await addChange('Arrived', 5);
            withdrawn = ['s5'];
            rerender(panel());
            expect(screen.getByText(ONE_ABSENT)).toBeInTheDocument();
            expect(screen.queryByRole('status')).not.toBeInTheDocument();
        });

        it('drops what is typed at the last item, and offers the removed item no more', async () => {
            const { rerender } = renderPanel();
            await addChange('Left', 5);
            await choose(0, 'Beta');
            await choose(2, 'Item 5');
            // The page renders its items again after the order.
            rerender(panel({ discussionOrder: without(5).discussionOrder }));
            expect(screen.queryByText('Alpha left: absent from Item 5')).not.toBeInTheDocument();
            expect(screen.getByRole('button', { name: admin.decisionsPage.entry.add })).toBeDisabled();
            await userEvent.click(screen.getAllByRole('combobox')[2]);
            expect(await screen.findByRole('option', { name: 'Item 4' })).toBeInTheDocument();
            expect(screen.queryByRole('option', { name: 'Item 5' })).not.toBeInTheDocument();
        });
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
