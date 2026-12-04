/** @jest-environment node */
import { ADDRESS_CAPS, SHARED_BUDGETS } from '@/lib/rate-limit/publicWork';
import { submitContactForm } from '../contact';

const mockSendContactEmail = jest.fn();
let requestHeaders: Record<string, string> = {};
jest.mock('@/lib/email/contact', () => ({
    sendContactEmail: (...args: unknown[]) => mockSendContactEmail(...args),
}));
jest.mock('next/headers', () => ({
    headers: async () => new Headers(requestHeaders),
}));
jest.mock('@/env.mjs', () => ({ env: { NEXTAUTH_SECRET: 'test-secret' } }));
// No Valkey: the real limiter counts in this process, as on a preview.
jest.mock('@/lib/cache/valkey', () => ({ isCacheConfigured: () => false, cacheIncrWindow: jest.fn() }));
jest.mock('@/lib/cache/alertWindow', () => ({ claimAlertWindow: async () => false }));
jest.mock('@/lib/discord-core', () => ({ sendAdminAlert: jest.fn() }));

const FORM = { contactName: 'Maria', contactPosition: 'Mayor', contactMunicipality: 'Athens', contactPhone: '', calculatedPrice: 1200 };

function submitFrom(ip: string, contactEmail: string) {
    requestHeaders = { 'do-connecting-ip': ip };
    return submitContactForm({ ...FORM, contactEmail });
}

// In its own file: the counts live for the whole file, and this case counts on the budget of the form.
describe('submitContactForm, the order of the address cap and the budget of the form', () => {
    // A run from many clients at one address is stopped by the cap of that
    // address. It must not also close the form for every other sender.
    it('spends none of the budget of the form on an email that the cap of its address refused', async () => {
        mockSendContactEmail.mockResolvedValue({ success: true, message: 'sent' });
        const budget = SHARED_BUDGETS['contact-form'].max;
        const perAddress = ADDRESS_CAPS['contact-form'].max;

        for (let i = 0; i < perAddress; i++) expect((await submitFrom(`198.51.100.${i + 1}`, 'victim@example.org')).success).toBe(true);
        // The address is past its cap. Each try comes from a client of its own.
        for (let i = 0; i < budget; i++) expect((await submitFrom(`203.0.113.${i + 1}`, 'victim@example.org')).success).toBe(false);

        expect((await submitFrom('192.0.2.77', 'reader@example.org')).success).toBe(true);
        expect(mockSendContactEmail).toHaveBeenCalledTimes(perAddress + 1);
    });
});
