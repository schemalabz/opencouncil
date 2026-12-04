/** @jest-environment node */
import { CLIENT_CAPS, SHARED_BUDGETS } from '@/lib/rate-limit/publicWork';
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

// In its own file: the counts live for the whole file, and this case spends the budget of the form.
describe('submitContactForm, the budget of the whole form', () => {
    it('stops the form at its budget, and a client past its own cap spends none of it', async () => {
        mockSendContactEmail.mockResolvedValue({ success: true, message: 'sent' });
        const budget = SHARED_BUDGETS['contact-form'].max;
        const perClient = CLIENT_CAPS['contact-form'].max;

        for (let i = 0; i < perClient; i++) expect((await submitFrom('192.0.2.10', `first${i}@example.org`)).success).toBe(true);
        // This client is past its cap. Its tries count nothing for the form.
        for (let i = 0; i < budget; i++) expect((await submitFrom('192.0.2.10', `refused${i}@example.org`)).success).toBe(false);

        for (let i = 0; i < budget - perClient; i++) {
            expect((await submitFrom(`198.51.100.${i + 1}`, `other${i}@example.org`)).success).toBe(true);
        }
        expect(await submitFrom('203.0.113.200', 'last@example.org')).toEqual({ success: false, message: 'Too many requests' });
        expect(mockSendContactEmail).toHaveBeenCalledTimes(budget);
    });
});
