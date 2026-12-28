/** @jest-environment node */
const mockFindUnique = jest.fn();
jest.mock('@/lib/db/prisma', () => ({ __esModule: true, default: { taskStatus: { findUnique: (...args: unknown[]) => mockFindUnique(...args) } } }));
jest.mock('@/env.mjs', () => ({ env: {} }));
jest.mock('@/lib/auth', () => ({ withUserAuthorizedToEdit: jest.fn() }));
jest.mock('../tasks', () => ({ handleTaskUpdate: jest.fn() }));

import { cancelTask } from '../cancelTask';

it.each([
    ['cancelled', 'cancelled'],
    ['succeeded', 'notRunning'],
    ['failed', 'notRunning'],
])('tells a task that was already %s apart: %s', async (status, outcome) => {
    mockFindUnique.mockResolvedValue({ type: 'transcribe', cityId: 'city', councilMeetingId: 'meeting', status, responseBody: null, createdAt: new Date(0) });
    expect(await cancelTask('task')).toBe(outcome);
});
