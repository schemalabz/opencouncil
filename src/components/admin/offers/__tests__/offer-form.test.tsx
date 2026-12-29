import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { Sheet } from '@/components/ui/sheet';
import { createOffer, updateOffer } from '@/lib/db/offers';
import { dayBounds } from '@/lib/dates/dayBounds';
import el from '../../../../../messages/el.json';
import elValidation from '../../../../../messages/el/validation.json';
import en from '../../../../../messages/en.json';
import enValidation from '../../../../../messages/en/validation.json';
import fr from '../../../../../messages/fr.json';
import frValidation from '../../../../../messages/fr/validation.json';
import sr from '../../../../../messages/sr.json';
import srValidation from '../../../../../messages/sr/validation.json';
import { makeOffer } from '../../../../../tests/helpers/builders';
import { MACHINE_ZONES, onMachineIn } from '../../../../../tests/helpers/machineZone';
import OfferForm from '../offer-form';

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }) }));
jest.mock('next-auth/react', () => ({
    useSession: () => ({ data: { user: { name: 'Υπεύθυνος', email: 'contact@example.com', phone: '2100000000' } } }),
}));
jest.mock('@/lib/db/offers', () => ({ createOffer: jest.fn(), updateOffer: jest.fn() }));
jest.mock('@/lib/db/cities', () => ({
    getCities: async () => [
        { id: 'athens', name: 'Αθήνα', population: 600000, timezone: 'Europe/Athens' },
        { id: 'patras', name: 'Πάτρα', population: 200000, timezone: 'Europe/Athens' },
        { id: 'toronto', name: 'Τορόντο', population: 2700000, timezone: 'America/Toronto' },
    ],
}));

beforeAll(() => {
    Element.prototype.hasPointerCapture = jest.fn(() => false);
    Element.prototype.setPointerCapture = jest.fn();
    Element.prototype.releasePointerCapture = jest.fn();
    window.innerWidth = 1024;
});

beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: new Date('2026-12-10T12:00:00Z'), doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'setImmediate', 'requestAnimationFrame', 'performance'] });
});
afterEach(() => jest.useRealTimers());

const MESSAGES = {
    en: { ...en, validation: enValidation },
    el: { ...el, validation: elValidation },
    fr: { ...fr, validation: frValidation },
    sr: { ...sr, validation: srValidation },
};

async function renderForm(props: React.ComponentProps<typeof OfferForm>, locale: keyof typeof MESSAGES = 'en') {
    render(
        <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} onError={() => undefined}>
            <Sheet open><OfferForm {...props} /></Sheet>
        </NextIntlClientProvider>,
    );
    // The cities load after the first render.
    await act(async () => {});
}

const picker = () => screen.getByRole('button', { name: / – / });

function pickDay(day: string) {
    if (!document.querySelector('[data-day]')) fireEvent.click(picker());
    const button = document.querySelector(`[data-day="${day}"]:not([data-outside]) button`);
    if (!button) throw new Error(`The calendar does not show ${day}`);
    fireEvent.click(button);
}

function pickCity(name: string) {
    // The button that opens the shared Combobox has no `type`. In jsdom its click
    // also submits the form, and in Chromium it does not: hold that submit back.
    const holdBack = (event: Event) => { event.preventDefault(); event.stopPropagation(); };
    window.addEventListener('submit', holdBack, true);
    fireEvent.click(screen.getByRole('combobox'));
    window.removeEventListener('submit', holdBack, true);
    fireEvent.click(within(screen.getByRole('listbox')).getByText(name));
}

async function saved(action: jest.MockedFunction<typeof createOffer> | jest.MockedFunction<typeof updateOffer>) {
    await act(async () => { fireEvent.submit(document.querySelector('form')!); });
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    const { startDate, endDate, extendedUntil } = action.mock.calls[0].at(-1) as ReturnType<typeof makeOffer>;
    return { startDate, endDate, extendedUntil };
}

const midnights = (timeZone: string, startDay: string, endDay: string, extendedUntilDay?: string) => ({
    startDate: dayBounds(startDay, timeZone).start,
    endDate: dayBounds(endDay, timeZone).start,
    extendedUntil: extendedUntilDay ? dayBounds(extendedUntilDay, timeZone).start : null,
});

const storedOffer = (cityId: string, timeZone: string) => ({
    ...makeOffer({ cityId, startDay: '2027-01-10', endDay: '2027-02-20', extendedUntilDay: '2027-04-30', timeZone }),
    timeZone,
});

describe.each(MACHINE_ZONES)('the offer form in a browser in %s', (browserZone) => {
    onMachineIn(browserZone);

    describe.each([
        ['athens', 'Europe/Athens'],
        ['toronto', 'America/Toronto'],
        // Midnight in Tokyo is the day before in Athens.
        ['tokyo', 'Asia/Tokyo'],
    ])('for a city in %s', (cityId, timeZone) => {
        it('shows the days of the city, and an edit of another term does not move them', async () => {
            await renderForm({ offer: storedOffer(cityId, timeZone) });
            expect(picker()).toHaveTextContent('10 Ιαν 2027 – 20 Φεβ 2027');
            expect(screen.getByLabelText('Extended until')).toHaveValue('2027-04-30');

            fireEvent.change(screen.getByLabelText('Recipient'), { target: { value: 'Another name' } });
            expect(await saved(jest.mocked(updateOffer))).toEqual(midnights(timeZone, '2027-01-10', '2027-02-20', '2027-04-30'));
        });

        it('stores the picked days as midnights of the city', async () => {
            await renderForm({ offer: storedOffer(cityId, timeZone) });
            pickDay('2027-01-05');
            pickDay('2027-02-25');
            fireEvent.change(screen.getByLabelText('Extended until'), { target: { value: '2027-05-31' } });
            expect(await saved(jest.mocked(updateOffer))).toEqual(midnights(timeZone, '2027-01-05', '2027-02-25', '2027-05-31'));
        });

        it('starts a renewal on the day after the effective end, for a year', async () => {
            await renderForm({ renewFrom: storedOffer(cityId, timeZone) });
            expect(await saved(jest.mocked(createOffer))).toEqual(midnights(timeZone, '2027-05-01', '2028-04-30'));
        });

        it('starts a renewal of an old contract today in the city', async () => {
            // 23:30 on 10 December in Toronto, and 11 December in Athens (06:30) and in Tokyo (13:30).
            jest.setSystemTime(new Date('2026-12-11T04:30:00Z'));
            const old = { ...makeOffer({ cityId, startDay: '2025-01-01', endDay: '2025-12-31', timeZone }), timeZone };
            await renderForm({ renewFrom: old });
            expect(await saved(jest.mocked(createOffer))).toEqual(cityId === 'toronto'
                ? midnights(timeZone, '2026-12-10', '2027-12-09')
                : midnights(timeZone, '2026-12-11', '2027-12-10'));
        });
    });

    it.each([
        ['Αθήνα', 'Europe/Athens'],
        ['Τορόντο', 'America/Toronto'],
        [null, 'Europe/Athens'],
    ])('stores the default days of a new offer in the zone of its city: %s', async (city, timeZone) => {
        await renderForm({});
        if (city) pickCity(city);
        fireEvent.change(screen.getByLabelText('Recipient'), { target: { value: 'Δήμος Δείγματος' } });
        expect(await saved(jest.mocked(createOffer))).toEqual(midnights(timeZone, '2027-01-01', '2027-12-31'));
    });

    // The clocks of Greece change on 28 March 2027, so the 5 days from 27 March to 1 April hold 119 hours.
    it.each([
        ['2027-03-27', '2027-04-01', '2028-03-31'],
        ['2027-03-28', '2027-05-01', '2028-04-30'],
    ])('on %s, starts a new offer on %s: the first of a month that is 5 days away or more', async (today, startDay, endDay) => {
        jest.setSystemTime(new Date(`${today}T12:00:00Z`));
        await renderForm({});
        fireEvent.change(screen.getByLabelText('Recipient'), { target: { value: 'Δήμος Δείγματος' } });
        expect(await saved(jest.mocked(createOffer))).toEqual(midnights('Europe/Athens', startDay, endDay));
    });

    // The midnight of Toronto is the same day in Athens, but it is not the midnight of Athens.
    it.each([
        ['athens', 'Europe/Athens', 'Τορόντο', 'America/Toronto'],
        ['toronto', 'America/Toronto', 'Αθήνα', 'Europe/Athens'],
    ])('keeps the days when the city changes from %s to one in another zone', async (cityId, timeZone, newCity, newZone) => {
        await renderForm({ offer: storedOffer(cityId, timeZone) });
        pickCity(newCity);
        expect(picker()).toHaveTextContent('10 Ιαν 2027 – 20 Φεβ 2027');
        expect(await saved(jest.mocked(updateOffer))).toEqual(midnights(newZone, '2027-01-10', '2027-02-20', '2027-04-30'));
    });

    // Some stored dates are not a midnight of the city, such as those of an import.
    it('does not move a stored date that is not a midnight, also when the city changes inside its zone', async () => {
        const dates = {
            startDate: new Date('2027-01-10T00:00:00Z'), endDate: new Date('2027-02-20T00:00:00Z'), extendedUntil: new Date('2027-04-30T00:00:00Z'),
        };
        await renderForm({ offer: { ...storedOffer('athens', 'Europe/Athens'), ...dates } });
        expect(picker()).toHaveTextContent('10 Ιαν 2027 – 20 Φεβ 2027');
        pickCity('Πάτρα');
        expect(await saved(jest.mocked(updateOffer))).toEqual(dates);
    });
});

describe('the "Extended until" field', () => {
    it.each([
        ['en', 'Enter a valid date.'],
        ['el', 'Η ημερομηνία δεν είναι έγκυρη.'],
        ['fr', "La date n'est pas valide."],
        ['sr', 'Датум није исправан.'],
    ] as const)('refuses a year with a digit too many, with an error in %s, and keeps the edits', async (locale, message) => {
        await renderForm({ offer: storedOffer('athens', 'Europe/Athens') }, locale);
        const recipient = document.querySelector<HTMLInputElement>('input[name="recipientName"]')!;
        const extendedUntil = document.querySelector<HTMLInputElement>('input[name="extendedUntil"]')!;
        fireEvent.change(recipient, { target: { value: 'Another name' } });
        fireEvent.change(extendedUntil, { target: { value: '20277-03-31' } });
        await act(async () => { fireEvent.submit(document.querySelector('form')!); });

        await waitFor(() => expect(extendedUntil).toHaveAccessibleDescription(expect.stringContaining(message)));
        expect(extendedUntil).toHaveValue('20277-03-31');
        expect(recipient).toHaveValue('Another name');
        expect(updateOffer).not.toHaveBeenCalled();

        fireEvent.change(extendedUntil, { target: { value: '2027-03-31' } });
        expect(await saved(jest.mocked(updateOffer))).toEqual(midnights('Europe/Athens', '2027-01-10', '2027-02-20', '2027-03-31'));
    });

    it('saves no extension when it is empty', async () => {
        await renderForm({ offer: storedOffer('athens', 'Europe/Athens') });
        fireEvent.change(screen.getByLabelText('Extended until'), { target: { value: '' } });
        expect(await saved(jest.mocked(updateOffer))).toEqual(midnights('Europe/Athens', '2027-01-10', '2027-02-20'));
    });
});
