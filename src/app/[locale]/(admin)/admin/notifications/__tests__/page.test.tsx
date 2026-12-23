import { render, screen } from '@testing-library/react';

const mockGetAdminRealms = jest.fn();
jest.mock('@/lib/auth', () => ({ getAdminRealms: () => mockGetAdminRealms() }));
const mockGetNotificationConfig = jest.fn();
jest.mock('@/lib/db/notificationConfig', () => ({ getNotificationConfig: () => mockGetNotificationConfig() }));
jest.mock('@/i18n/routing', () => ({
    Link: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => <a href={href} {...rest}>{children}</a>,
}));
jest.mock('@/components/admin/notifications/NotificationDeliveries', () => ({
    NotificationDeliveries: ({ tabs }: { tabs?: React.ReactNode }) => <div data-testid="deliveries">{tabs}</div>,
}));
jest.mock('@/components/admin/notifications/NotificationConfiguration', () => ({
    NotificationConfiguration: ({ phoneSubscribersByCity }: { phoneSubscribersByCity: unknown }) => (
        <div data-testid="configuration">{phoneSubscribersByCity === null ? 'no phone counts' : 'phone counts'}</div>
    ),
}));

import AdminNotificationsPage from '../page';

const open = async (tab?: string) => render(await AdminNotificationsPage({ searchParams: Promise.resolve({ tab }) }));

beforeEach(() => {
    jest.clearAllMocks();
    mockGetAdminRealms.mockResolvedValue(null);
    mockGetNotificationConfig.mockResolvedValue({ cities: [], phoneSubscribersByCity: {} });
});

describe('/admin/notifications', () => {
    it('opens on the deliveries list, with both tabs, for a superadmin', async () => {
        await open();

        expect(screen.getByTestId('deliveries')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Deliveries' })).toHaveAttribute('aria-current', 'page');
        expect(screen.getByRole('link', { name: 'Configuration' })).toHaveAttribute('href', '/admin/notifications?tab=configuration');
        expect(mockGetNotificationConfig).not.toHaveBeenCalled();
    });

    it('opens the Configuration tab from the URL, so a reload keeps it', async () => {
        await open('configuration');

        expect(screen.getByTestId('configuration')).toBeInTheDocument();
        expect(screen.queryByTestId('deliveries')).not.toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Configuration' })).toHaveAttribute('aria-current', 'page');
    });

    it('opens the deliveries list for a tab that does not exist', async () => {
        await open('other');

        expect(screen.getByTestId('deliveries')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Deliveries' })).toHaveAttribute('aria-current', 'page');
        expect(mockGetNotificationConfig).not.toHaveBeenCalled();
    });

    it('still loads the Configuration tab when Notis gave no phone counts', async () => {
        mockGetNotificationConfig.mockResolvedValue({ cities: [], phoneSubscribersByCity: null });

        await open('configuration');

        expect(screen.getByTestId('configuration')).toHaveTextContent('no phone counts');
    });

    it('gives a realm admin the deliveries list only, also for the URL of the other tab', async () => {
        mockGetAdminRealms.mockResolvedValue(['greece']);

        await open('configuration');

        expect(screen.getByTestId('deliveries')).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Configuration' })).not.toBeInTheDocument();
        expect(mockGetNotificationConfig).not.toHaveBeenCalled();
    });

    it('refuses a person who administers nothing', async () => {
        mockGetAdminRealms.mockRejectedValue(new Error('Forbidden'));

        await expect(AdminNotificationsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow('Forbidden');
    });
});
