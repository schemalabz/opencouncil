jest.mock('@/env.mjs', () => ({ env: { RESEND_API_KEY: 're_test' } }))
jest.mock('@/lib/email/render', () => ({
    renderReactEmailToHtml: jest.fn(async () => '<p>link</p>'),
}))
// next-auth ships ESM only. The stand-in keeps the shape that Auth.js's Resend()
// returns: the provider defaults at the top level, the app's config under `options`.
jest.mock('next-auth/providers/resend', () => ({
    __esModule: true,
    default: (options: Record<string, unknown>) => ({
        id: 'resend', type: 'email', name: 'Resend', from: 'Auth.js <no-reply@authjs.dev>', options,
    }),
}))

// The Google provider ships ESM only too. No client is configured here, so the
// config imports the module and never calls it.
jest.mock('next-auth/providers/google', () => ({
    __esModule: true,
    default: () => ({ id: 'google', type: 'oidc', name: 'Google' }),
}))

import { isValidElement, type ReactNode } from 'react'
import type { EmailProviderSendVerificationRequestParams } from 'next-auth/providers/email'
import authConfig, { resendProvider } from '@/auth.config'
import { renderReactEmailToHtml } from '@/lib/email/render'

// Auth.js merges the provider's options over its defaults before it calls the handler.
function sendSignInEmail(identifier: string) {
    // Resend is first; Google follows it only when its client is configured.
    const provider = authConfig.providers[0]
    if (provider.type !== 'email') throw new Error('expected the Resend provider first')
    const params = {
        identifier,
        url: 'http://localhost:3000/api/auth/callback/resend?token=t',
        provider: { ...provider, ...provider.options },
        request: new Request('http://localhost:3000/api/auth/signin/resend'),
        expires: new Date(),
        token: 't',
        theme: {},
    } as unknown as EmailProviderSendVerificationRequestParams
    return provider.options!.sendVerificationRequest!(params)
}

function respondWith(response: Response) {
    const fetchMock = jest.fn(async (..._args: [RequestInfo | URL, RequestInit?]) => response)
    global.fetch = fetchMock as unknown as typeof fetch
    return fetchMock
}

describe('sign-in email (Resend provider)', () => {
    const realFetch = global.fetch
    afterEach(() => {
        global.fetch = realFetch
    })

    it('sends from the auth mailbox', async () => {
        const fetchMock = respondWith(new Response('{}', { status: 200 }))
        await sendSignInEmail('someone@real.org')
        const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body))
        expect(body.from).toBe('OpenCouncil <auth@opencouncil.gr>')
        expect(body.to).toBe('someone@real.org')
    })

    it("reports a failed send with the status and Resend's response as it is", async () => {
        const resendBody = JSON.stringify({
            name: 'validation_error',
            message: 'You can only send testing emails to your own email address (owner@real.org).',
        })
        respondWith(new Response(resendBody, { status: 403 }))
        await expect(sendSignInEmail('someone@real.org')).rejects.toThrow(
            `Resend error (403): ${resendBody} See docs/environment-variables.md#resend-setup-for-local-development`,
        )
    })

    it('reports a failed send whose response is not JSON', async () => {
        respondWith(new Response('<html>Bad Gateway</html>', { status: 502 }))
        await expect(sendSignInEmail('someone@real.org')).rejects.toThrow(
            'Resend error (502): <html>Bad Gateway</html>',
        )
    })
})

/** Every string in an element tree that is not rendered yet. */
function textsOf(node: ReactNode): string[] {
    if (typeof node === 'string') return [node]
    if (Array.isArray(node)) return node.flatMap(textsOf)
    if (isValidElement<{ children?: ReactNode }>(node)) return textsOf(node.props.children)
    return []
}

describe('the email that confirms a comment (Resend provider)', () => {
    const realFetch = global.fetch
    afterEach(() => {
        global.fetch = realFetch
    })

    const confirmationUrl = `http://localhost:3000/api/auth/callback/resend?token=t&callbackUrl=${encodeURIComponent('/attica/consultation/k1?view=comment&entity=g1&pending=p1')}`

    async function sendConfirmation(lookup: Parameters<typeof resendProvider>[0]) {
        respondWith(new Response('{}', { status: 200 }))
        const provider = resendProvider(lookup)
        const params = {
            identifier: 'maria@example.org',
            url: confirmationUrl,
            provider: { ...provider, ...provider.options },
            request: new Request('http://localhost:3000/api/auth/signin/resend'),
            expires: new Date(),
            token: 't',
            theme: {},
        } as unknown as EmailProviderSendVerificationRequestParams
        await provider.options!.sendVerificationRequest!(params)
        return textsOf(jest.mocked(renderReactEmailToHtml).mock.lastCall![0])
    }

    it('names the region when the consultation belongs to a region', async () => {
        const lookup = jest.fn(async () => ({ quote: 'Περισσότερα δέντρα', authorityType: 'region' as const }))
        const texts = await sendConfirmation(lookup)
        expect(lookup).toHaveBeenCalledWith(confirmationUrl, 'maria@example.org')
        expect(texts).toContain('Πατήστε το κουμπί για να δημοσιευτεί το σχόλιό σας στη διαβούλευση και να σταλεί στην Περιφέρεια.')
        expect(texts).toContain('Περισσότερα δέντρα')
    })

    it.each([
        ['finds no pending comment', async () => null],
        ['fails', async () => { throw new Error('database is away') }],
    ])('keeps the text of a municipality when the lookup %s', async (_case, lookup) => {
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined)
        const texts = await sendConfirmation(lookup)
        expect(texts).toContain('Πατήστε το κουμπί για να δημοσιευτεί το σχόλιό σας στη διαβούλευση και να σταλεί στον Δήμο.')
        errorSpy.mockRestore()
    })
})
