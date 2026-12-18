import { formatWithOptions } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';

jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('@/env.mjs', () => ({ env: { ANTHROPIC_API_KEY: 'key' } }));

// What goes to Claude and what comes back: none of it may reach the console,
// which the log stores (Better Stack, PostHog Logs) read. The answer starts with
// its canary, because JSON.parse quotes the first characters of a bad answer.
const SYSTEM_TEXT = 'SYSTEM-CANARY';
const USER_TEXT = 'Κανάρια, οδός Καναρινιού 77';
const ANSWER_TEXT = 'Μαρία';
const CANARIES = [SYSTEM_TEXT, USER_TEXT, ANSWER_TEXT];

const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

/** The whole of each argument: console.* alone stops at depth 2, which hides the messages by chance. */
function captureConsole(): () => string {
    const lines: string[] = [];
    for (const method of CONSOLE_METHODS) {
        jest.spyOn(console, method).mockImplementation((...args: unknown[]) => {
            lines.push(formatWithOptions({ depth: Infinity }, ...args));
        });
    }
    return () => lines.join('\n');
}

const found = (text: string) => CANARIES.filter(canary => text.includes(canary));

// The real SDK, with a stub of fetch and ANTHROPIC_LOG=debug, so that the SDK
// logs every request and response.
describe('the log lines of aiChat', () => {
    const originalFetch = global.fetch;
    const originalLogLevel = process.env.ANTHROPIC_LOG;
    let aiChat: typeof import('../ai').aiChat;
    let answer = '';

    beforeAll(async () => {
        process.env.ANTHROPIC_LOG = 'debug';
        global.fetch = (async () => Response.json({
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            model: 'm',
            content: [{ type: 'text', text: answer }],
            stop_reason: 'end_turn',
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 1 },
        })) as typeof fetch;
        // After the two lines above: ai.ts builds its client when it loads, and
        // the client keeps the fetch and the log level of that moment.
        ({ aiChat } = await import('../ai'));
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    afterAll(() => {
        global.fetch = originalFetch;
        if (originalLogLevel === undefined) delete process.env.ANTHROPIC_LOG;
        else process.env.ANTHROPIC_LOG = originalLogLevel;
    });

    it("control: the SDK's own logger prints the request and the answer", async () => {
        answer = ANSWER_TEXT;
        const output = captureConsole();

        await new Anthropic({ apiKey: 'key', maxRetries: 0 }).messages.create({
            model: 'm',
            max_tokens: 10,
            system: SYSTEM_TEXT,
            messages: [{ role: 'user', content: USER_TEXT }],
        });

        expect(found(output())).toEqual(CANARIES);
    });

    it('hold neither the request nor the answer', async () => {
        answer = JSON.stringify({ name: ANSWER_TEXT });
        const output = captureConsole();

        const { result } = await aiChat(SYSTEM_TEXT, USER_TEXT);

        expect(result).toEqual({ name: ANSWER_TEXT });
        // The capture is live: the debug lines of the SDK are there.
        expect(output()).toMatch(/\[anthropic\] \[log_[^\]]+\] sending request/);
        expect(output()).toMatch(/\[anthropic\] \[log_[^\]]+\] response parsed/);
        expect(found(output())).toEqual([]);
    });

    it('do not quote an answer that is not valid JSON, and neither does the error', async () => {
        answer = `${ANSWER_TEXT} μένει στην οδό Ερμού, και αυτό δεν είναι JSON`;
        const output = captureConsole();

        const error: unknown = await aiChat(SYSTEM_TEXT, USER_TEXT).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toBe('Failed to parse JSON even after fixes');
        expect(output()).toContain(`content length: ${answer.length}`);
        expect(found(formatWithOptions({ depth: Infinity }, error) + output())).toEqual([]);
    });
});
