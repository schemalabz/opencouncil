/** @jest-environment node */
/// <reference types="node" />
import { createServer, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { postAlert } from '../alert-webhook'

const label = { category: 'todo', kind: 'task-failed', subject: 'rhodes/dec28_2026/transcribe' }
const LINE = '[alert] category=todo kind=task-failed subject=rhodes/dec28_2026/transcribe'
/** The text of an alert. None of it may reach the log. */
const payload = {
    content: 'canary-content',
    embeds: [{ title: 'canary-title', description: 'canary-description', fields: [{ name: 'canary-name', value: 'canary@example.org' }] }],
}

let logged: { level: 'log' | 'error'; line: string }[]
let server: Server | undefined

beforeEach(() => {
    logged = []
    for (const level of ['log', 'error'] as const) {
        jest.spyOn(console, level).mockImplementation((...args: unknown[]) => { logged.push({ level, line: args.join(' ') }) })
    }
})

afterEach(async () => {
    jest.restoreAllMocks()
    server?.closeAllConnections()
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)))
    server = undefined
})

/** A webhook on this machine, so that the test sees the real errors of fetch. */
async function webhook(answer: RequestListener): Promise<string> {
    server = createServer(answer)
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/canary-token`
}

const post = (webhookUrl: string | undefined, over: Partial<Parameters<typeof postAlert>[0]> = {}) =>
    postAlert({ label, webhookUrl, payload, timeoutMs: 2000, ...over })

describe('postAlert writes one line with the result', () => {
    it('sent, and the webhook gets the payload', async () => {
        let body = ''
        await post(await webhook((req, res) => {
            req.on('data', (chunk) => { body += chunk })
            req.on('end', () => res.writeHead(204).end())
        }))
        expect(JSON.parse(body)).toEqual(payload)
        expect(logged).toEqual([{ level: 'log', line: `${LINE} result=sent` }])
    })

    it('refused, with the status', async () => {
        await post(await webhook((_req, res) => res.writeHead(429).end('{"message":"canary-answer"}')))
        expect(logged).toEqual([{ level: 'error', line: `${LINE} result=refused status=429` }])
    })

    it('failed, when the webhook does not answer in time', async () => {
        await post(await webhook(() => {}), { timeoutMs: 50 })
        expect(logged).toEqual([{ level: 'error', line: `${LINE} result=failed error=TimeoutError` }])
    })

    it('failed, when nothing listens', async () => {
        const url = await webhook(() => {})
        await new Promise((resolve) => server!.close(resolve))
        server = undefined
        await post(url)
        expect(logged).toEqual([{ level: 'error', line: `${LINE} result=failed error=ECONNREFUSED` }])
    })

    it('failed, without the webhook URL, when the URL is not valid', async () => {
        await post('not a url/canary-token')
        expect(logged).toEqual([{ level: 'error', line: `${LINE} result=failed error=ERR_INVALID_URL` }])
    })

    it('no-webhook, when none is set', async () => {
        await post(undefined)
        expect(logged).toEqual([{ level: 'log', line: `${LINE} result=no-webhook` }])
    })
})

describe('the subject', () => {
    it.each([[null], ['']])('is a dash for %p, so that every line has the same fields', async (subject) => {
        await post(undefined, { label: { ...label, subject } })
        expect(logged[0].line).toBe('[alert] category=todo kind=task-failed subject=- result=no-webhook')
    })

    it('holds no space and no line break, so that it cannot add a field or a line', async () => {
        await post(undefined, { label: { ...label, subject: 'a b\nresult=sent' } })
        expect(logged[0].line).toBe('[alert] category=todo kind=task-failed subject=a_b_result=sent result=no-webhook')
    })
})
