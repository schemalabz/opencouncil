// Almost every client component imports `cn`, so a module that `@/lib/utils`
// loads is in the JavaScript of every page.
jest.mock('zod', () => {
    throw new Error('@/lib/utils loads zod');
});

import { cn } from '@/lib/utils';

it('loads without zod', () => {
    expect(cn('p-2', 'p-4')).toBe('p-4');
});
