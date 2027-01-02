import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { NotificationBehavior } from '@prisma/client';
import type { NotificationConfigCity } from '@/lib/db/types';
import { NotificationConfiguration } from '../NotificationConfiguration';

const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mockRefresh }) }));
const mockToast = jest.fn();
jest.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mockToast }) }));

const ORIGINAL_FETCH = global.fetch;
const mockFetch = jest.fn();

const body = (id: string, name: string, notificationBehavior: NotificationBehavior, tier: 'primary' | 'secondary' = 'primary') =>
    ({ id, name, tier, notificationBehavior });

const city = (row: Partial<NotificationConfigCity> & Pick<NotificationConfigCity, 'id' | 'name'>, emailSubscribers = 0): NotificationConfigCity => ({
    status: 'supported',
    supportsNotifications: true,
    administrativeBodies: [],
    _count: { notificationPreferences: emailSubscribers },
    ...row,
});

const CITIES: NotificationConfigCity[] = [
    city({
        id: 'athens', name: 'Athens',
        administrativeBodies: [
            body('athens-council', 'Council', 'NOTIFICATIONS_AUTO'),
            body('athens-committee', 'Committee', 'NOTIFICATIONS_DISABLED'),
            body('athens-youth', 'Youth council', 'NOTIFICATIONS_APPROVAL', 'secondary'),
        ],
    }, 12),
    city({ id: 'chania', name: 'Chania', administrativeBodies: [body('chania-council', 'Council', 'NOTIFICATIONS_APPROVAL')] }, 3),
    city({ id: 'sparta', name: 'Sparta', supportsNotifications: false, administrativeBodies: [body('sparta-council', 'Council', 'NOTIFICATIONS_AUTO')] }),
    city({ id: 'demoville', name: 'Demoville', status: 'demo', supportsNotifications: false, administrativeBodies: [body('demo-council', 'Council', 'NOTIFICATIONS_APPROVAL')] }),
    city({ id: 'pendington', name: 'Pendington', status: 'pending', supportsNotifications: false }),
];

const PHONE = { athens: 7, chania: 2 };

const renderFolded = (phoneSubscribersByCity: Record<string, number> | null = PHONE, cities = CITIES) =>
    render(<NotificationConfiguration cities={cities} phoneSubscribersByCity={phoneSubscribersByCity} />);
/** The tab with each city open, so that the controls of the bodies show. */
const renderTab = (...args: Parameters<typeof renderFolded>) => {
    renderFolded(...args);
    screen.queryAllByRole('button', { name: 'Expand row' }).forEach(button => fireEvent.click(button));
};

const group = (name: 'on' | 'off') => screen.getByRole('table', { name: `Cities with sign-up ${name}` });
const setting = (bodyOfCity: string) => screen.getByRole('group', { name: `Notification setting of ${bodyOfCity}` });
const chosenSetting = (bodyOfCity: string) => within(setting(bodyOfCity)).getByRole('button', { pressed: true });
const lastRequest = () => JSON.parse(mockFetch.mock.calls[mockFetch.mock.calls.length - 1][1].body);
const cityRow = (name: string) => screen.getByText(name).closest('tr')!;
/** The Email and the Phone cell of the row of a city. */
const counts = (name: string) => {
    const cells = within(cityRow(name)).getAllByRole('cell');
    return { email: cells[3].textContent, phone: cells[4].textContent };
};
const citiesInOrder = (name: 'on' | 'off') => within(group(name))
    .getAllByRole('button', { name: / details$/ })
    .map(row => row.getAttribute('aria-label')!.replace(/ - (Expand|Collapse) details$/, ''));
const failWith = (status: number) => mockFetch.mockResolvedValue({ ok: false, status, json: async () => ({ error: 'refused' }) });

beforeEach(() => {
    jest.clearAllMocks();
    mockFetch.mockImplementation(async (_url: string, init: { body: string }) => ({
        ok: true,
        status: 200,
        json: async () => ({ updated: JSON.parse(init.body).bodyIds.length }),
    }));
    global.fetch = mockFetch as unknown as typeof fetch;
});

afterAll(() => {
    global.fetch = ORIGINAL_FETCH;
});

describe('the list of cities', () => {
    it('lists the supported cities and no other city, with no status', () => {
        renderTab();

        expect(screen.getByText('Athens')).toBeInTheDocument();
        expect(screen.getByText('Chania')).toBeInTheDocument();
        expect(screen.getByText('Sparta')).toBeInTheDocument();
        expect(screen.queryByText('Demoville')).not.toBeInTheDocument();
        expect(screen.queryByText('Pendington')).not.toBeInTheDocument();
        expect(screen.queryByText('Supported')).not.toBeInTheDocument();
    });

    it('shows the subscriber counts of a city and the setting of each body', () => {
        renderTab();

        expect(counts('Athens')).toEqual({ email: '12', phone: '7' });
        expect(chosenSetting('Council of Athens')).toHaveTextContent('Automatic');
        expect(chosenSetting('Committee of Athens')).toHaveTextContent('Disabled');
        expect(chosenSetting('Youth council of Athens')).toHaveTextContent('With Approval');
    });

    it('counts the bodies of a city on each setting, and the cities and bodies of a group', () => {
        renderTab();

        const athens = within(cityRow('Athens'));
        expect(athens.getByText('1 Automatic')).toBeInTheDocument();
        expect(athens.getByText('1 With Approval')).toBeInTheDocument();
        expect(athens.getByText('1 Disabled')).toBeInTheDocument();
        expect(within(cityRow('Chania')).getByText('1 With Approval')).toBeInTheDocument();
        expect(within(cityRow('Chania')).queryByText(/Automatic|Disabled/)).not.toBeInTheDocument();
        expect(screen.getByText('2 cities · 4 bodies')).toBeInTheDocument();
        expect(screen.getByText('1 city · 1 body')).toBeInTheDocument();
    });

    it('shows 0 for a city that the roster of Notis does not have', () => {
        renderTab();

        expect(counts('Sparta').phone).toBe('0');
    });

    it('shows a dash for each phone count when Notis did not answer', () => {
        renderTab(null);

        expect(counts('Athens')).toEqual({ email: '12', phone: '—' });
        expect(counts('Sparta').phone).toBe('—');
        expect(chosenSetting('Council of Athens')).toHaveTextContent('Automatic');
    });

    it('puts the cities with sign-up off in their own group', () => {
        renderTab();

        expect(within(group('on')).getByText('Athens')).toBeInTheDocument();
        expect(within(group('on')).queryByText('Sparta')).not.toBeInTheDocument();
        expect(within(group('off')).getByText('Sparta')).toBeInTheDocument();
        expect(within(group('off')).queryByText('Athens')).not.toBeInTheDocument();
    });

    it('marks a body of the secondary tier', () => {
        renderTab();

        expect(screen.getAllByText('followers only', { selector: '[data-slot="badge"]' })).toHaveLength(1);
    });

    it('adds the pending and demo cities, each with its status, when the person asks for them', async () => {
        const user = userEvent.setup();
        renderTab();

        await user.click(screen.getByRole('switch', { name: 'Include demo and pending cities' }));

        expect(within(cityRow('Demoville')).getByText('Demo')).toBeInTheDocument();
        expect(within(cityRow('Pendington')).getByText('Pending')).toBeInTheDocument();
        expect(within(cityRow('Athens')).getByText('Supported')).toBeInTheDocument();
        expect(within(cityRow('Pendington')).getByText('No bodies')).toBeInTheDocument();
    });

    it('orders the cities by status, then by name in the Greek order, whatever order the server gives', async () => {
        const user = userEvent.setup();
        renderTab(PHONE, [
            city({ id: 'open', name: 'Open town' }),
            city({ id: 'zakynthos', name: 'Ζάκυνθος' }),
            city({ id: 'athina', name: 'Αθήνα', status: 'demo' }),
            city({ id: 'andros', name: 'Άνδρος' }),
            city({ id: 'pending', name: 'Αίγινα', status: 'pending' }),
        ]);

        await user.click(screen.getByRole('switch', { name: 'Include demo and pending cities' }));

        expect(citiesInOrder('on')).toEqual(['Άνδρος', 'Ζάκυνθος', 'Open town', 'Αθήνα', 'Αίγινα']);
    });
});

describe('the folded cities', () => {
    it('shows each city folded, and the bodies of a city when the person opens it', async () => {
        const user = userEvent.setup();
        renderFolded();

        expect(within(cityRow('Athens')).getByText('1 With Approval')).toBeInTheDocument();
        expect(screen.queryByRole('group', { name: /^Notification setting of / })).not.toBeInTheDocument();

        await user.click(screen.getByText('Athens'));

        expect(within(screen.getByRole('list', { name: 'Bodies of Athens' })).getAllByRole('listitem')).toHaveLength(3);
        expect(screen.queryByRole('list', { name: 'Bodies of Chania' })).not.toBeInTheDocument();
    });

    it('selects the bodies of a folded city with the keyboard, and does not open the city', async () => {
        const user = userEvent.setup();
        renderFolded();

        screen.getByRole('checkbox', { name: 'Select Athens' }).focus();
        await user.keyboard(' ');

        expect(screen.getByRole('checkbox', { name: '3 of 5 bodies selected' })).toBeInTheDocument();
        expect(screen.queryByRole('list', { name: 'Bodies of Athens' })).not.toBeInTheDocument();
    });

    it('has nothing to select in a city with no body', async () => {
        const user = userEvent.setup();
        renderFolded(PHONE, [city({ id: 'empty', name: 'Empty' })]);

        expect(screen.getByRole('checkbox', { name: 'Select Empty' })).toBeDisabled();
        await user.click(screen.getByText('Empty'));
        expect(screen.getByText('This city has no bodies.')).toBeInTheDocument();
    });
});

describe('the totals', () => {
    it('counts the bodies of the cities that the list shows on each setting', async () => {
        const user = userEvent.setup();
        renderFolded();
        const totals = () => screen.getByRole('group', { name: 'All bodies' }).textContent;

        expect(totals()).toBe('5 bodies in 3 cities2 Automatic2 With Approval1 Disabled');

        await user.click(screen.getByRole('switch', { name: 'Include demo and pending cities' }));

        expect(totals()).toBe('6 bodies in 5 cities2 Automatic3 With Approval1 Disabled');
    });
});

describe('what each setting sends', () => {
    it('says what happens to email and to WhatsApp for each setting', () => {
        renderTab();
        const legend = screen.getAllByRole('table')[0];
        const cells = (name: string) =>
            within(within(legend).getByRole('cell', { name }).closest('tr')!).getAllByRole('cell').map(cell => cell.textContent);

        expect(cells('Automatic')).toEqual(['Automatic', 'Goes out', 'Goes out']);
        expect(cells('With Approval')).toEqual(['With Approval', 'Waits for the approval of an admin', 'Goes out without approval']);
        expect(cells('Disabled')).toEqual(['Disabled', 'Does not go out', 'Does not go out']);
    });

    it('says that Notis can send the recent news when a body leaves Disabled', () => {
        renderTab();

        expect(screen.getByText(/When a body leaves Disabled: Notis can then send the recent news .* on WhatsApp/)).toBeInTheDocument();
    });
});

describe('a change of one body', () => {
    it('writes at once when the body does not leave Disabled', async () => {
        const user = userEvent.setup();
        renderTab();

        await user.click(within(setting('Council of Athens')).getByRole('button', { name: 'With Approval' }));

        await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
        expect(mockFetch).toHaveBeenCalledWith('/api/admin/notifications/configuration', expect.objectContaining({ method: 'PATCH' }));
        expect(lastRequest()).toEqual({ bodyIds: ['athens-council'], notificationBehavior: 'NOTIFICATIONS_APPROVAL' });
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('does not write when the person picks the setting that the body has', async () => {
        const user = userEvent.setup();
        renderTab();

        await user.click(within(setting('Council of Athens')).getByRole('button', { name: 'Automatic' }));

        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('asks first when the body leaves Disabled, and says what Notis can send', async () => {
        const user = userEvent.setup();
        renderTab();

        await user.click(within(setting('Committee of Athens')).getByRole('button', { name: 'With Approval' }));

        const dialog = screen.getByRole('dialog', { name: 'Set to With Approval' });
        expect(mockFetch).not.toHaveBeenCalled();
        expect(within(dialog).getByRole('alert')).toHaveTextContent(/This body is Disabled now\. Notis can then send the recent news .* on WhatsApp/);
        expect(within(dialog).getByText('Committee (Athens) moves from Disabled to With Approval.')).toBeInTheDocument();
        expect(within(dialog).queryByRole('list', { name: 'Bodies to change' })).not.toBeInTheDocument();

        await user.click(within(dialog).getByRole('button', { name: 'Set 1 body to With Approval' }));

        await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
        expect(lastRequest()).toEqual({ bodyIds: ['athens-committee'], notificationBehavior: 'NOTIFICATIONS_APPROVAL' });
    });

    it('tells the person when the write fails, and loads the list again', async () => {
        failWith(500);
        const user = userEvent.setup();
        renderTab();

        await user.click(within(setting('Council of Athens')).getByRole('button', { name: 'Disabled' }));

        await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
            variant: 'destructive', description: 'The notification setting did not change. Try again.',
        })));
        await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
    });

    it('locks the setting of a body while its write runs, and lets another body change', async () => {
        const answers: Array<() => void> = [];
        mockFetch.mockImplementation(() => new Promise(resolve => {
            answers.push(() => resolve({ ok: true, status: 200, json: async () => ({ updated: 1 }) }));
        }));
        const user = userEvent.setup();
        renderTab();
        const buttons = (bodyOfCity: string) => within(setting(bodyOfCity)).getAllByRole('button');

        await user.click(within(setting('Council of Athens')).getByRole('button', { name: 'With Approval' }));
        await user.click(within(setting('Council of Chania')).getByRole('button', { name: 'Automatic' }));

        expect(mockFetch).toHaveBeenCalledTimes(2);
        buttons('Council of Athens').forEach(button => expect(button).toBeDisabled());
        buttons('Council of Chania').forEach(button => expect(button).toBeDisabled());
        buttons('Council of Sparta').forEach(button => expect(button).toBeEnabled());

        await user.click(within(setting('Council of Athens')).getByRole('button', { name: 'Disabled' }));
        expect(mockFetch).toHaveBeenCalledTimes(2);

        answers.forEach(answer => answer());
        await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(2));
        await waitFor(() => buttons('Council of Athens').forEach(button => expect(button).toBeEnabled()));
    });

    it('locks the body and the bulk actions during the write of a row, also when the person folds the city', async () => {
        let answer = () => {};
        mockFetch.mockImplementation(() => new Promise(resolve => {
            answer = () => resolve({ ok: true, status: 200, json: async () => ({ updated: 1 }) });
        }));
        const user = userEvent.setup();
        renderTab();
        await user.click(screen.getByRole('checkbox', { name: 'Select Council of Chania' }));
        expect(screen.getByRole('button', { name: 'Set to Automatic' })).toBeEnabled();

        await user.click(within(setting('Council of Chania')).getByRole('button', { name: 'Disabled' }));
        await user.click(screen.getByText('Chania'));
        await user.click(screen.getByText('Chania'));

        // The row still shows With Approval, but the body can be Disabled now.
        within(setting('Council of Chania')).getAllByRole('button').forEach(button => expect(button).toBeDisabled());
        expect(screen.getByRole('button', { name: 'Set to Automatic' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Disable notifications' })).toBeDisabled();

        answer();
        await waitFor(() => expect(screen.getByRole('button', { name: 'Set to Automatic' })).toBeEnabled());
        expect(mockRefresh).toHaveBeenCalledTimes(1);
    });

    it('keeps the other selected bodies selected after a change that the person confirms from a row', async () => {
        const user = userEvent.setup();
        renderTab();

        await user.click(screen.getByRole('checkbox', { name: 'Select Council of Chania' }));
        await user.click(screen.getByRole('checkbox', { name: 'Select Committee of Athens' }));
        await user.click(within(setting('Committee of Athens')).getByRole('button', { name: 'Automatic' }));
        await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Set 1 body to Automatic' }));

        await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
        expect(screen.getByRole('checkbox', { name: 'Select Council of Chania' })).toHaveAttribute('aria-checked', 'true');
        expect(screen.getByRole('checkbox', { name: 'Select Committee of Athens' })).toHaveAttribute('aria-checked', 'false');
    });
});

describe('a change of many bodies', () => {
    it('has no bulk action before a body is selected', () => {
        renderTab();

        expect(screen.getByRole('button', { name: 'Disable notifications' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Set to Automatic' })).toBeDisabled();
    });

    it('shows a city as partly selected when some of its bodies are selected', async () => {
        const user = userEvent.setup();
        renderTab();

        await user.click(screen.getByRole('checkbox', { name: 'Select Council of Athens' }));

        expect(screen.getByRole('checkbox', { name: 'Select Athens' })).toHaveAttribute('aria-checked', 'mixed');
        expect(screen.getByRole('checkbox', { name: /bodies selected/ })).toHaveAttribute('aria-checked', 'mixed');

        await user.click(screen.getByRole('checkbox', { name: 'Select Athens' }));

        expect(screen.getByRole('checkbox', { name: 'Select Athens' })).toHaveAttribute('aria-checked', 'true');
        expect(screen.getByRole('checkbox', { name: 'Select Youth council of Athens' })).toHaveAttribute('aria-checked', 'true');
        expect(screen.getByRole('checkbox', { name: 'Select Council of Chania' })).toHaveAttribute('aria-checked', 'false');
        expect(screen.getByRole('checkbox', { name: '3 of 5 bodies selected' })).toBeInTheDocument();
    });

    it('disables every selected body that is not Disabled, after one confirmation', async () => {
        const user = userEvent.setup();
        renderTab();

        await user.click(screen.getByRole('checkbox', { name: 'Select all bodies' }));
        await user.click(screen.getByRole('button', { name: 'Disable notifications' }));

        const dialog = screen.getByRole('dialog', { name: 'Disable notifications' });
        expect(dialog).toHaveTextContent('4 bodies in 3 cities stop sending. No email and no WhatsApp message goes out for the meetings of these bodies.');
        expect(dialog).toHaveTextContent('A pending email stays in Deliveries');
        expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
        expect(mockFetch).not.toHaveBeenCalled();

        await user.click(within(dialog).getByRole('button', { name: 'Disable 4 bodies' }));

        await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
        expect(lastRequest()).toEqual({
            bodyIds: ['athens-council', 'athens-youth', 'chania-council', 'sparta-council'],
            notificationBehavior: 'NOTIFICATIONS_DISABLED',
        });
        expect(screen.getByRole('checkbox', { name: 'Select all bodies' })).toHaveAttribute('aria-checked', 'false');
    });

    it('locks the settings and the bulk actions after a confirmed change, until the new list arrives', async () => {
        // The refresh stays in flight until the test lets the new list arrive.
        let arrive = () => {};
        mockRefresh.mockReturnValueOnce(new Promise<void>(resolve => { arrive = resolve; }));
        const user = userEvent.setup();
        renderTab();
        const buttons = (bodyOfCity: string) => within(setting(bodyOfCity)).getAllByRole('button');

        await user.click(screen.getByRole('checkbox', { name: 'Select Youth council of Athens' }));
        await user.click(screen.getByRole('checkbox', { name: 'Select Council of Chania' }));
        await user.click(screen.getByRole('button', { name: 'Disable notifications' }));
        await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Disable 2 bodies' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

        // The row still shows With Approval, but the body is Disabled now. A
        // click here must not write Automatic without the confirmation.
        expect(chosenSetting('Youth council of Athens')).toHaveTextContent('With Approval');
        buttons('Youth council of Athens').forEach(button => expect(button).toBeDisabled());
        await user.click(within(setting('Youth council of Athens')).getByRole('button', { name: 'Automatic' }));
        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

        await user.click(screen.getByRole('checkbox', { name: 'Select Youth council of Athens' }));
        expect(screen.getByRole('button', { name: 'Set to Automatic' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Disable notifications' })).toBeDisabled();

        await act(async () => arrive());

        await waitFor(() => buttons('Youth council of Athens').forEach(button => expect(button).toBeEnabled()));
        expect(screen.getByRole('button', { name: 'Set to Automatic' })).toBeEnabled();
    });

    it('uses the singular for one body', async () => {
        const user = userEvent.setup();
        renderTab();

        await user.click(screen.getByRole('checkbox', { name: 'Select Council of Chania' }));
        await user.click(screen.getByRole('button', { name: 'Disable notifications' }));

        expect(screen.getByRole('dialog')).toHaveTextContent(
            '1 body in 1 city stops sending. No email and no WhatsApp message goes out for the meetings of this body.',
        );
    });

    it('keeps the dialog open when the write fails, so the person can try again', async () => {
        failWith(500);
        const user = userEvent.setup();
        renderTab();

        await user.click(screen.getByRole('checkbox', { name: 'Select all bodies' }));
        await user.click(screen.getByRole('button', { name: 'Disable notifications' }));
        await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Disable 4 bodies' }));

        await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' })));
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(mockRefresh).not.toHaveBeenCalled();
        // The open dialog hides the rest of the page from the accessibility tree.
        expect(screen.getByRole('checkbox', { name: 'Select Council of Chania', hidden: true })).toHaveAttribute('aria-checked', 'true');
    });

    it('closes the dialog and loads the list again when a body of the change no longer exists', async () => {
        failWith(404);
        const user = userEvent.setup();
        renderTab();

        await user.click(screen.getByRole('checkbox', { name: 'Select all bodies' }));
        await user.click(screen.getByRole('button', { name: 'Disable notifications' }));
        await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Disable 4 bodies' }));

        await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
        expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({
            variant: 'destructive', description: expect.stringContaining('no longer exists'),
        }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('sets the selected bodies to Automatic, without the body that the person unticks', async () => {
        const user = userEvent.setup();
        renderTab();

        await user.click(screen.getByRole('checkbox', { name: 'Select all bodies' }));
        await user.click(screen.getByRole('button', { name: 'Set to Automatic' }));

        const dialog = screen.getByRole('dialog', { name: 'Set to Automatic' });
        const list = within(dialog).getByRole('list', { name: 'Bodies to change' });
        // The bodies that are Automatic already are not in the list.
        expect(within(list).getAllByRole('listitem').map(item => item.textContent)).toEqual([
            'Athens · CommitteeDisabled',
            'Athens · Youth councilWith Approval',
            'Chania · CouncilWith Approval',
        ]);
        expect(within(dialog).getByRole('alert')).toHaveTextContent('1 of the 3 bodies is Disabled now. Notis can then send the recent news');

        await user.click(within(list).getByRole('checkbox', { name: 'Chania · Council' }));
        await user.click(within(dialog).getByRole('button', { name: 'Set 2 bodies to Automatic' }));

        await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
        expect(lastRequest()).toEqual({ bodyIds: ['athens-committee', 'athens-youth'], notificationBehavior: 'NOTIFICATIONS_AUTO' });
    });

    it('locks the choices of the dialog during the write', async () => {
        mockFetch.mockImplementation(() => new Promise(() => {}));
        const user = userEvent.setup();
        renderTab();

        await user.click(screen.getByRole('checkbox', { name: 'Select all bodies' }));
        await user.click(screen.getByRole('button', { name: 'Set to Automatic' }));
        const dialog = screen.getByRole('dialog');
        await user.click(within(dialog).getByRole('button', { name: 'Set 3 bodies to Automatic' }));

        within(dialog).getAllByRole('checkbox').forEach(box => expect(box).toBeDisabled());
    });

    it('drops the warning about Notis when the person unticks the Disabled body', async () => {
        const user = userEvent.setup();
        renderTab();

        await user.click(screen.getByRole('checkbox', { name: 'Select all bodies' }));
        await user.click(screen.getByRole('button', { name: 'Set to Automatic' }));
        const dialog = screen.getByRole('dialog');
        await user.click(within(dialog).getByRole('checkbox', { name: 'Athens · Committee' }));

        expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    });

    it('says so when every selected body has the setting already, and writes nothing', async () => {
        const user = userEvent.setup();
        renderTab();

        await user.click(screen.getByRole('checkbox', { name: 'Select Council of Athens' }));
        await user.click(screen.getByRole('button', { name: 'Set to Automatic' }));

        const dialog = screen.getByRole('dialog');
        expect(dialog).toHaveTextContent('Every selected body is already on Automatic.');
        expect(within(dialog).queryByRole('button', { name: /^Set / })).not.toBeInTheDocument();

        await user.click(within(dialog).getByText('Close', { selector: 'button' }));

        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('leaves a body out of the change when the list no longer shows its city', async () => {
        const user = userEvent.setup();
        renderTab();

        await user.click(screen.getByRole('switch', { name: 'Include demo and pending cities' }));
        await user.click(screen.getByRole('checkbox', { name: 'Select all bodies' }));
        expect(screen.getByRole('checkbox', { name: '6 of 6 bodies selected' })).toBeInTheDocument();

        await user.click(screen.getByRole('switch', { name: 'Include demo and pending cities' }));
        expect(screen.getByRole('checkbox', { name: '5 of 5 bodies selected' })).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Disable notifications' }));
        await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Disable 4 bodies' }));

        await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
        expect(lastRequest().bodyIds).not.toContain('demo-council');
    });
});
