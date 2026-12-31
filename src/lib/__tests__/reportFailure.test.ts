/** @jest-environment node */
// The three new callers (transcription start, pasted agenda, auto-release)
// mock reportFailure, so nothing checks that it alerts or that the failure
// of the alert stays inside it.
const mockSendErrorAdminAlert = jest.fn();
jest.mock('server-only', () => ({}));
jest.mock('@/lib/discord-core', () => ({ sendErrorAdminAlert: (...args: unknown[]) => mockSendErrorAdminAlert(...args) }));

import { reportFailure } from '@/lib/reportFailure';

beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

describe('reportFailure', () => {
    it('alerts the operators with the source, the message of the error and the context', () => {
        mockSendErrorAdminAlert.mockResolvedValue(undefined);
        reportFailure({
            category: 'todo', kind: 'release-failed', subject: 'chania/m1', source: 'Unattended release',
            message: 'Failed to release chania/m1', error: new Error('database down'), context: { cityId: 'chania', meetingId: 'm1' },
        });
        expect(mockSendErrorAdminAlert).toHaveBeenCalledWith({
            category: 'todo', kind: 'release-failed', subject: 'chania/m1', source: 'Unattended release',
            error: 'database down', context: { cityId: 'chania', meetingId: 'm1' },
        });
    });

    it('keeps the failure of the alert inside: the caller goes on, and nothing is left unhandled', async () => {
        const unhandled = jest.fn();
        process.on('unhandledRejection', unhandled);
        mockSendErrorAdminAlert.mockRejectedValue(new Error('Discord down'));
        expect(() => reportFailure({
            category: 'todo', kind: 'agenda-text-failed', subject: 'chania/m1', source: 'Pasted agenda',
            message: 'Failed', error: 'not an Error', context: { cityId: 'chania' },
        })).not.toThrow();
        await new Promise(resolve => setImmediate(resolve));
        process.off('unhandledRejection', unhandled);
        expect(unhandled).not.toHaveBeenCalled();
        expect(console.error).toHaveBeenCalledWith('Failed to send the Pasted agenda alert:', expect.any(Error));
    });
});
