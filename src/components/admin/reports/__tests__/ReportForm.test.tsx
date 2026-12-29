import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { format } from 'date-fns';
import { NextIntlClientProvider } from 'next-intl';
import messages from '../../../../../messages/en.json';
import validation from '../../../../../messages/en/validation.json';
import type { Offer } from '@prisma/client';
import { getReportContracts } from '@/lib/offers/state';
import { makeOffer } from '../../../../../tests/helpers/builders';
import { ReportForm, type ReportContract } from '../ReportForm';

// The combobox opens a popover; the test needs only the choice of a city.
jest.mock('@/components/cities/CityCombobox', () => ({
    CityCombobox: ({ cities, onChange }: { cities: Array<{ id: string; name: string }>; onChange: (id: string) => void }) => (
        <>{cities.map(city => <button key={city.id} type="button" onClick={() => onChange(city.id)}>{city.name}</button>)}</>
    ),
}));

// The calendar opens a popover; the test needs only the period it shows and the choice of a new one.
type Range = { from: Date; to?: Date };
let mockPick: (range: Range) => void;
const mockDay = (date?: Date) => date ? format(date, 'yyyy-MM-dd') : '';
jest.mock('@/components/ui/date-range-picker', () => ({
    DateRangePicker: ({ value, onChange }: { value?: Range; onChange: (range: Range) => void }) => {
        mockPick = onChange;
        return <output data-testid="period">{`${mockDay(value?.from)}..${mockDay(value?.to)}`}</output>;
    },
}));

/** The contracts of a city, as the page gives them to the form. */
const contractsOf = (...offers: Offer[]): ReportContract[] =>
    getReportContracts(offers, 'Europe/Athens').map(({ offer: { id, adam }, ...days }) => ({ id, adam, ...days }));

const ended = makeOffer({ id: 'ended', adam: '25SYMV1', startDay: '2025-12-04', endDay: '2026-12-03' });
const renewal = makeOffer({ id: 'renewal', adam: '26SYMV2', startDay: '2026-12-04', endDay: '2027-12-03' });
const cities = [
    { id: 'renewed', name: 'Renewed', name_municipality: 'Renewed' },
    { id: 'none', name: 'None', name_municipality: 'None' },
];

function renderForm(contracts: Record<string, ReportContract[]> = { renewed: contractsOf(renewal, ended), none: [] }, city: string | null = 'Renewed') {
    render(
        <NextIntlClientProvider locale="en" messages={{ ...messages, validation }} timeZone="Europe/Athens">
            <ReportForm cities={cities} contracts={contracts} />
        </NextIntlClientProvider>,
    );
    if (city) selectCity(city);
}

const selectCity = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const period = () => screen.getByTestId('period').textContent;
const reference = () => screen.getByPlaceholderText<HTMLInputElement>(/25SYMV/);
const halfYear = (contract: string, number: number) =>
    within(screen.getByRole('group', { name: contract })).getByRole('button', { name: new RegExp(`Half-year ${number}`) });

async function submittedBody() {
    fireEvent.submit(document.querySelector('form')!);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    return JSON.parse(jest.mocked(fetch).mock.calls[0][1]!.body as string);
}

const oneDay = 'The period must have at least two days.';

describe('ReportForm', () => {
    beforeEach(() => {
        jest.useFakeTimers({ now: new Date('2026-12-26T10:00:00Z'), doNotFake: ['setTimeout', 'setInterval', 'queueMicrotask', 'setImmediate'] });
        global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: 'refused' }) });
    });
    afterEach(() => jest.useRealTimers());

    it('starts with the contract that ended, not with the renewal of this month (#1086)', async () => {
        renderForm();

        expect(reference()).toHaveValue('25SYMV1');
        expect(await submittedBody()).toEqual({ cityId: 'renewed', startDate: '2025-12-04', endDate: '2026-11-30', contractReference: '25SYMV1' });
    });

    it('offers the half-years of each contract, and the ΑΔΑΜ follows the choice', async () => {
        renderForm();

        fireEvent.click(halfYear('Contract 26SYMV2', 1));
        expect(reference()).toHaveValue('26SYMV2');

        fireEvent.click(halfYear('Contract 25SYMV1', 2));
        expect(reference()).toHaveValue('25SYMV1');
        expect(await submittedBody()).toMatchObject({ startDate: '2026-06-04', endDate: '2026-12-03', contractReference: '25SYMV1' });
    });

    const halfYears = (contract: string) => within(screen.getByRole('group', { name: contract })).getAllByRole('button');

    it.each([
        ['on the day after its term', '2026-12-04', ['04/12/25 – 03/06/26', '04/06/26 – 03/12/26']],
        ['during its third half-year', '2026-12-21', ['04/12/25 – 03/06/26', '04/06/26 – 03/12/26', '04/12/26 – 20/12/26']],
    ])('gives an extended contract its own half-years only, when the renewal starts %s', (_name, startDay, periods) => {
        const extended = makeOffer({ id: 'extended', adam: '25SYMV1', startDay: '2025-12-04', endDay: '2026-12-03', extendedUntilDay: '2027-01-31' });
        const next = makeOffer({ id: 'next', adam: '26SYMV2', startDay, endDay: '2027-12-03' });
        renderForm({ renewed: contractsOf(next, extended), none: [] });

        for (const button of halfYears('Contract 25SYMV1')) {
            fireEvent.click(halfYear('Contract 26SYMV2', 1));
            expect(reference()).toHaveValue('26SYMV2');

            fireEvent.click(button);
            expect(reference()).toHaveValue('25SYMV1');
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        }
        expect(halfYears('Contract 25SYMV1').map(button => button.textContent)).toEqual(periods.map(period => expect.stringContaining(period)));
    });

    it('refuses the half-years and the default period with days of two terms', () => {
        const first = makeOffer({ id: 'first', adam: '25SYMV1', startDay: '2026-01-01', endDay: '2026-12-31' });
        const second = makeOffer({ id: 'second', adam: '26SYMV2', startDay: '2026-07-01', endDay: '2027-06-30' });
        renderForm({ renewed: contractsOf(second, first), none: [] });
        const expectRefusal = () => expect(screen.getByRole('alert')).toHaveTextContent(validation.reportPeriodSeveralContracts);

        // The default period is the newest contract until the end of last month: 1 July – 30 November.
        expectRefusal();
        expect(reference()).toHaveValue('');

        fireEvent.click(halfYear('Contract 25SYMV1', 1));
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(reference()).toHaveValue('25SYMV1');

        fireEvent.click(halfYear('Contract 25SYMV1', 2));
        expectRefusal();
        fireEvent.click(halfYear('Contract 26SYMV2', 1));
        expectRefusal();
    });

    it('keeps a number that the person typed while the contract stays the same', () => {
        renderForm();
        fireEvent.change(reference(), { target: { value: 'TYPED' } });

        fireEvent.click(halfYear('Contract 25SYMV1', 2));
        expect(reference()).toHaveValue('TYPED');
    });

    describe('a period of one day', () => {
        const expectOnlyReason = (text: string) => expect(screen.getByRole('alert').textContent).toBe(text);

        it('shows its reason as soon as the period is chosen, and loses it with a second day', () => {
            renderForm();
            act(() => mockPick({ from: new Date(2026, 10, 30) }));
            expectOnlyReason(oneDay);

            act(() => mockPick({ from: new Date(2026, 10, 29), to: new Date(2026, 10, 30) }));
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });

        it('shows its reason for a half-year button with the one day that is left of a contract', () => {
            const contract = makeOffer({ id: 'half-and-a-day', adam: '25SYMV1', startDay: '2026-01-01', endDay: '2026-07-01' });
            renderForm({ renewed: contractsOf(contract), none: [] });
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();

            fireEvent.click(halfYear('Contract 25SYMV1', 2));
            expect(period()).toBe('2026-07-01..2026-07-01');
            expect(reference()).toHaveValue('25SYMV1');
            expectOnlyReason(oneDay);
        });

        it('keeps the text about the contract when no contract covers the day', () => {
            renderForm();
            act(() => mockPick({ from: new Date(2025, 10, 1) }));
            expectOnlyReason(validation.reportPeriodNoContract);
        });
    });

    describe('a city with no signed contract', () => {
        const noContract = 'This municipality has no signed contract, so no report can be made.';
        const expectOnlyNoContract = () => {
            expect(screen.getByRole('alert')).toHaveTextContent(noContract);
            expect(screen.queryByText(validation.reportPeriodNoContract)).not.toBeInTheDocument();
            expect(screen.queryByText(oneDay)).not.toBeInTheDocument();
        };

        it('says so when it is the first city', () => {
            renderForm(undefined, 'None');
            expect(period()).toBe('..');
            expectOnlyNoContract();
        });

        it('clears the number of the previous city, and says so in place of the text about the period', () => {
            renderForm();
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();

            selectCity('None');
            expect(reference()).toHaveValue('');
            expect(period()).toBe('2025-12-04..2026-11-30');
            expectOnlyNoContract();

            selectCity('Renewed');
            expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        });

        it('keeps its own text for a period of one day', () => {
            renderForm(undefined, 'None');
            act(() => mockPick({ from: new Date(2026, 10, 30) }));
            expect(period()).toBe('2026-11-30..2026-11-30');
            expectOnlyNoContract();
        });

        it('does not ask for a period after a submit', async () => {
            renderForm(undefined, 'None');
            fireEvent.submit(document.querySelector('form')!);
            await waitFor(() => expect(screen.getByText(validation.contractReferenceRequired)).toBeInTheDocument());

            expectOnlyNoContract();
            expect(screen.queryByText(validation.periodRequired)).not.toBeInTheDocument();
        });
    });

    it('keeps the text about the period for a city with contracts', () => {
        renderForm();
        act(() => mockPick({ from: new Date(2025, 10, 1), to: new Date(2026, 1, 10) }));
        expect(screen.getByRole('alert')).toHaveTextContent(validation.reportPeriodNoContract);
    });

    it('starts with the period until the last day of the extension', () => {
        jest.setSystemTime(new Date('2027-03-10T10:00:00Z'));
        const extended = makeOffer({ id: 'extended', adam: '25SYMV1', startDay: '2025-12-04', endDay: '2026-12-03', extendedUntilDay: '2027-01-31' });
        renderForm({ renewed: contractsOf(extended), none: [] });
        expect(period()).toBe('2025-12-04..2027-01-31');
    });

    it('starts with the newest contract that has started, and not with the one before it', () => {
        jest.setSystemTime(new Date('2027-08-10T10:00:00Z'));
        renderForm();
        expect(period()).toBe('2026-12-04..2027-07-31');
        expect(reference()).toHaveValue('26SYMV2');
    });

    it('starts with the first half-year of the earliest contract when every contract starts later', () => {
        const third = makeOffer({ id: 'third', adam: '27SYMV3', startDay: '2027-12-04', endDay: '2028-12-03' });
        renderForm({ renewed: contractsOf(third, renewal), none: [] });
        expect(period()).toBe('2026-12-04..2027-06-03');
        expect(reference()).toHaveValue('26SYMV2');
    });

    it('fills the number of the contract of a period from the calendar', () => {
        renderForm();
        act(() => mockPick({ from: new Date(2026, 11, 10), to: new Date(2027, 1, 10) }));
        expect(period()).toBe('2026-12-10..2027-02-10');
        expect(reference()).toHaveValue('26SYMV2');
    });

    // The calendar gives no last day when the person clicks the last day of the period that it shows.
    it('takes a range with no last day as a period of one day', () => {
        renderForm();
        expect(period()).toBe('2025-12-04..2026-11-30');
        act(() => mockPick({ from: new Date(2026, 10, 30) }));
        expect(period()).toBe('2026-11-30..2026-11-30');
        expect(reference()).toHaveValue('25SYMV1');
    });

    it('removes the error of the period when the choice of a city fills the period after an empty submit', async () => {
        renderForm(undefined, null);
        fireEvent.submit(document.querySelector('form')!);
        await waitFor(() => expect(screen.getByText(validation.periodRequired)).toBeInTheDocument());

        selectCity('Renewed');
        await waitFor(() => expect(screen.queryByText(validation.periodRequired)).not.toBeInTheDocument());
    });

    it('fills the number again when the same city is selected a second time', () => {
        renderForm();
        fireEvent.change(reference(), { target: { value: 'TYPED' } });

        selectCity('Renewed');
        expect(reference()).toHaveValue('25SYMV1');
    });

    it('fills the number of a half-year again after a second selection of a city whose default period has no answer', () => {
        const first = makeOffer({ id: 'first', adam: '25SYMV1', startDay: '2026-01-01', endDay: '2026-12-31' });
        const second = makeOffer({ id: 'second', adam: '26SYMV2', startDay: '2026-07-01', endDay: '2027-06-30' });
        renderForm({ renewed: contractsOf(second, first), none: [] });
        fireEvent.click(halfYear('Contract 25SYMV1', 1));

        selectCity('Renewed');
        expect(reference()).toHaveValue('');
        fireEvent.click(halfYear('Contract 25SYMV1', 1));
        expect(reference()).toHaveValue('25SYMV1');
    });

    describe('the error of the contract number', () => {
        const withoutAdam = makeOffer({ id: 'without', adam: null, startDay: '2026-12-04', endDay: '2027-12-03' });
        const contracts = { renewed: contractsOf(withoutAdam, ended), none: [] };
        const required = () => screen.queryByText(validation.contractReferenceRequired);
        const submit = () => fireEvent.submit(document.querySelector('form')!);
        /** Lets the validation, which is asynchronous, finish. */
        const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

        it('goes away when a half-year fills the number after a submit', async () => {
            renderForm(contracts);
            fireEvent.click(halfYear('Contract without ΑΔΑΜ', 1));
            submit();
            await waitFor(() => expect(required()).toBeInTheDocument());

            fireEvent.click(halfYear('Contract 25SYMV1', 2));
            expect(reference()).toHaveValue('25SYMV1');
            await waitFor(() => expect(required()).not.toBeInTheDocument());
        });

        it('goes away when the choice of a city fills the number after an empty submit', async () => {
            renderForm(contracts, null);
            submit();
            await waitFor(() => expect(required()).toBeInTheDocument());

            selectCity('Renewed');
            expect(reference()).toHaveValue('25SYMV1');
            await waitFor(() => expect(required()).not.toBeInTheDocument());
        });

        it('goes away when the choice of a city clears the number, and no new error shows', async () => {
            renderForm(contracts);
            fireEvent.change(reference(), { target: { value: 'X'.repeat(201) } });
            submit();
            await waitFor(() => expect(reference()).toHaveAttribute('aria-invalid', 'true'));
            expect(required()).not.toBeInTheDocument();

            selectCity('None');
            expect(reference()).toHaveValue('');
            await settle();
            expect(reference()).toHaveAttribute('aria-invalid', 'false');
            expect(required()).not.toBeInTheDocument();
        });

        it('does not show before the first submit', async () => {
            renderForm(contracts);
            fireEvent.click(halfYear('Contract without ΑΔΑΜ', 1));
            await settle();
            expect(reference()).toHaveValue('');
            expect(required()).not.toBeInTheDocument();

            selectCity('None');
            await settle();
            expect(required()).not.toBeInTheDocument();
        });
    });
});
