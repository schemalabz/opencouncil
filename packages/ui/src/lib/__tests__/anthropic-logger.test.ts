import { messageOnlyLogger } from '../anthropic-logger';

describe('messageOnlyLogger', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    it.each(['error', 'warn', 'info', 'debug'] as const)("%s writes the SDK's message, and never the data that comes with it", (level) => {
        const logged = jest.spyOn(console, level).mockImplementation(() => {});
        // The SDK calls it with the data as extra arguments, through its own wider type.
        const write: (message: string, ...rest: unknown[]) => void = messageOnlyLogger[level];

        write('Could not parse message into JSON:', 'Καλημέρα Μαρία');

        expect(logged.mock.calls).toEqual([['[anthropic] Could not parse message into JSON:']]);
    });
});
