import type { PrismaClient } from '@prisma/client';
// No `server-only`: the seed commands import this module through tsx, outside Next.js.
import { ensureTestUsers, type TestUserState } from '@/lib/db/testUsers';
import { ensureSerbianFixture } from '@/lib/db/serbianFixture';
import { ensureRegionFixture } from '@/lib/db/regionFixture';
import { ensureConsultationFixture } from '@/lib/db/consultationFixture';

/**
 * The one list of fixtures: the data that a check needs and that the seed
 * artifact cannot carry. `npm run seed` (setup, reset, fixtures; a preview
 * runs `seed setup`) and the legacy `prisma/seed.ts` both call this, so a
 * fixture added here reaches every database that either of them prepares.
 * The test accounts come last, so that their grants and signups also cover
 * a supported city that a fixture adds.
 */
export async function ensureFixtures(db: PrismaClient, log: (line: string) => void = () => {}): Promise<TestUserState[]> {
    await ensureSerbianFixture(db, log);
    await ensureRegionFixture(db, log);
    await ensureConsultationFixture(db, log);
    return ensureTestUsers(db);
}
