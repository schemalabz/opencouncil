/** @jest-environment node */
// The server is the only thing that deletes the held emails after 7 days (#1222).
jest.mock('@fortedigital/nextjs-cache-handler/instrumentation', () => ({ registerInitialCache: jest.fn() }));
jest.mock('../../cache-handler.mjs', () => ({ __esModule: true, default: class {} }));
jest.mock('@/lib/db/prisma', () => ({ __esModule: true, default: { $queryRaw: async () => [] } }));
const mockSweep = jest.fn();
jest.mock('@/lib/email/heldEmails', () => ({ startHeldEmailsSweep: () => mockSweep() }));
const mockStorage = jest.fn();
jest.mock('@/lib/s3', () => ({ isStorageConfigured: () => mockStorage() }));

import { runNodeInstrumentation } from '@/instrumentation-node';

beforeEach(() => {
    mockSweep.mockClear();
    jest.spyOn(console, 'info').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
    delete process.env.DEPLOYMENT_ENV;
    jest.restoreAllMocks();
});

it.each([
    ['staging', true, 1],
    ['staging', false, 0],
    ['production', true, 0],
])('on %s, with storage keys %s, starts the delete of expired emails %i times', async (deployment, storage, times) => {
    process.env.DEPLOYMENT_ENV = deployment;
    mockStorage.mockReturnValue(storage);
    await runNodeInstrumentation();
    expect(mockSweep).toHaveBeenCalledTimes(times);
});
