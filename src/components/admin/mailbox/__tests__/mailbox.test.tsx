import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { SidebarProvider } from '@/components/ui/sidebar';
import messages from '../../../../../messages/en/admin.json';
import { AdminSidebar } from '../../sidebar';
import { HeldEmailView } from '../held-email-view';
import { MailboxWithoutStorage } from '../mailbox-page';
import { SendTestForm } from '../send-test-form';

jest.mock('@/i18n/routing', () => ({ Link: 'a', usePathname: () => '/admin' }));
const mockSendTest = jest.fn();
jest.mock('@/lib/actions/heldEmails', () => ({ sendHeldEmailTest: (...args: unknown[]) => mockSendTest(...args) }));
const mockToast = jest.fn();
jest.mock('@/hooks/use-toast', () => ({ toast: (args: unknown) => mockToast(args) }));

const show = (ui: React.ReactElement) =>
    render(<NextIntlClientProvider locale="en" timeZone="Europe/Athens" messages={{ admin: messages }}>{ui}</NextIntlClientProvider>);

beforeAll(() => {
    window.matchMedia = jest.fn().mockReturnValue({ matches: false, addEventListener: jest.fn(), removeEventListener: jest.fn() });
});

it('shows an email in a frame that runs no script and has no access to the session', () => {
    show(<HeldEmailView email={{
        id: '1800000000000-abcdef12', heldAt: new Date('2027-01-02T10:00:00Z'), sender: 'operations', from: 'a@example.org',
        to: 'b@example.org', cc: [], replyTo: [], subject: 'Minutes', html: '<p/>', attachments: [],
    }} />);
    const sandbox = screen.getByTitle(messages.mailbox.content).getAttribute('sandbox');
    expect(sandbox).not.toBeNull();
    expect(sandbox).not.toMatch(/allow-scripts|allow-same-origin/);
});

it.each([[true, 1], [false, 0]])('has the mailbox in the menu: %s', (mailbox, count) => {
    show(<SidebarProvider><AdminSidebar superadmin mailbox={mailbox} /></SidebarProvider>);
    expect(document.querySelectorAll('a[href="/admin/mailbox"]')).toHaveLength(count);
});

it('names the missing storage keys', () => {
    show(<MailboxWithoutStorage />);
    expect(screen.getByText(/DO_SPACES_KEY and DO_SPACES_SECRET.*nix run \.#dev/)).toBeInTheDocument();
});

it.each([
    [{ success: false, invalidAddress: true }, messages.mailbox.test.invalidAddress],
    [{ success: false }, messages.mailbox.test.failed],
])('after the result %j of a test send, says "%s"', async (result, title) => {
    mockToast.mockClear();
    mockSendTest.mockResolvedValue(result);
    show(<SendTestForm id="1" />);
    await userEvent.type(screen.getByLabelText(messages.mailbox.test.address), 'name@gmail');
    await userEvent.click(screen.getByRole('button', { name: messages.mailbox.test.send }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith({ title, variant: 'destructive' }));
});
