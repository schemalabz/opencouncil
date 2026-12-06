/** @jest-environment node */
import { ADDRESS_CAPS, CLIENT_CAPS } from '@/lib/rate-limit/publicWork';
import { claimMagicLinkSend } from '../magicLinkLimit';

jest.mock('@/env.mjs', () => ({ env: { NEXTAUTH_SECRET: 'test-secret' } }));
// No Valkey: the real limiter counts in this process, as on a preview.
jest.mock('@/lib/cache/valkey', () => ({ isCacheConfigured: () => false, cacheIncrWindow: jest.fn() }));
jest.mock('@/lib/cache/alertWindow', () => ({ claimAlertWindow: async () => false }));
jest.mock('@/lib/discord-core', () => ({ sendAdminAlert: jest.fn() }));

// The counts live for the whole file, so each test uses its own clients and addresses.
const from = (ip: string) => new Headers({ 'do-connecting-ip': ip });

describe('claimMagicLinkSend', () => {
    it('stops the links to one address at its cap, from any client', async () => {
        const max = ADDRESS_CAPS['magic-link'].max;
        for (let i = 0; i < max; i++) {
            expect((await claimMagicLinkSend('Anna@example.org', from(`198.51.100.${i + 1}`))).ok).toBe(true);
        }
        const refused = await claimMagicLinkSend('anna@example.org ', from('198.51.100.99'));
        expect(refused).toMatchObject({ ok: false, cap: { name: 'address' } });
    });

    it('stops the links of one client at its cap, to any address', async () => {
        const max = CLIENT_CAPS['magic-link'].max;
        for (let i = 0; i < max; i++) {
            expect((await claimMagicLinkSend(`reader${i}@example.org`, from('192.0.2.44'))).ok).toBe(true);
        }
        const refused = await claimMagicLinkSend('reader99@example.org', from('192.0.2.44'));
        expect(refused).toMatchObject({ ok: false, cap: { name: 'client' } });
    });

    // Or a script could lock the owner of an address out of the sign-in.
    it('does not use up the count of an address when the client is refused', async () => {
        for (let i = 0; i < CLIENT_CAPS['magic-link'].max; i++) await claimMagicLinkSend(`filler${i}@example.org`, from('192.0.2.55'));
        for (let i = 0; i < ADDRESS_CAPS['magic-link'].max; i++) {
            expect((await claimMagicLinkSend('owner@example.org', from('192.0.2.55'))).ok).toBe(false);
        }
        expect((await claimMagicLinkSend('owner@example.org', from('192.0.2.56'))).ok).toBe(true);
    });

    it('applies no client cap to a request without the edge header, and still counts the address', async () => {
        const max = ADDRESS_CAPS['magic-link'].max;
        for (let i = 0; i < max; i++) expect((await claimMagicLinkSend('local@example.org', new Headers())).ok).toBe(true);
        expect((await claimMagicLinkSend('local@example.org', new Headers())).ok).toBe(false);
    });
});
