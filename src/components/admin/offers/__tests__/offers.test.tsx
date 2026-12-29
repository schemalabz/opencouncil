import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getOffers, updateOffer } from '@/lib/db/offers';
import { dayBounds } from '@/lib/dates/dayBounds';
import { makeOffer } from '../../../../../tests/helpers/builders';
import { MACHINE_ZONES, onMachineIn } from '../../../../../tests/helpers/machineZone';
import Offers from '../offers';

jest.mock('@/lib/db/offers', () => ({ getOffers: jest.fn(), updateOffer: jest.fn() }));
jest.mock('../offer-form', () => ({ __esModule: true, default: () => null }));

// 07:00 on 31 December in Toronto, the last day of the contract, 14:00 in Athens and 21:00 in Tokyo.
const NOW = new Date('2026-12-31T12:00:00Z');

beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getOffers).mockResolvedValue([]);
    jest.useFakeTimers({ now: NOW, doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'setImmediate', 'requestAnimationFrame', 'performance'] });
});
afterEach(() => jest.useRealTimers());

function openExtend(offer: React.ComponentProps<typeof Offers>['initialOffers'][number]) {
    render(<Offers initialOffers={[offer]} />);
    fireEvent.click(screen.getByRole('heading', { name: offer.cityId! }));
    fireEvent.click(screen.getByRole('button', { name: 'Extend until' }));
    return screen.getByLabelText<HTMLInputElement>('Extend until');
}

async function savedExtension() {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    await waitFor(() => expect(updateOffer).toHaveBeenCalledTimes(1));
    return jest.mocked(updateOffer).mock.calls[0][1].extendedUntil;
}

describe.each(MACHINE_ZONES)('the "Extend until" control in a browser in %s', (browserZone) => {
    onMachineIn(browserZone);

    describe.each([
        ['athens', 'Europe/Athens'],
        ['toronto', 'America/Toronto'],
        // Midnight in Tokyo is the day before in Athens.
        ['tokyo', 'Asia/Tokyo'],
    ])('for a city in %s', (cityId, timeZone) => {
        const contract = { ...makeOffer({ cityId, endDay: '2026-12-31', timeZone }), timeZone };

        it('stores the picked day as the midnight of the city, and starts at the day after the end', async () => {
            const input = openExtend(contract);
            expect(input.min).toBe('2027-01-01');
            fireEvent.change(input, { target: { value: '2027-03-31' } });
            expect(await savedExtension()).toEqual(dayBounds('2027-03-31', timeZone).start);
        });

        it('shows the stored day of the city, and a new ΑΔΑΜ does not move it', async () => {
            const extendedUntil = new Date(dayBounds('2027-03-31', timeZone).start.getTime() + 2 * 60 * 60 * 1000);
            const input = openExtend({ ...contract, extendedUntil });
            expect(input.value).toBe('2027-03-31');
            fireEvent.change(screen.getByLabelText('Extension ΑΔΑΜ (optional)'), { target: { value: '27SYMV1' } });
            expect(await savedExtension()).toEqual(extendedUntil);
        });

        it('lists the days of the city, and the contract as active on its last day', () => {
            openExtend(contract);
            expect(screen.getByText(/1 Ιανουαρίου 2026 →\s+31 Δεκεμβρίου 2026/)).toBeInTheDocument();
            expect(screen.getByRole('heading', { name: 'Active' })).toBeInTheDocument();
        });

        it('lists the last day of an extension', () => {
            openExtend({ ...contract, extendedUntil: dayBounds('2027-03-31', timeZone).start });
            expect(screen.getByText(/31 Δεκεμβρίου 2026 \(extended to 31 Μαρτίου 2027\)/)).toBeInTheDocument();
        });
    });
});
