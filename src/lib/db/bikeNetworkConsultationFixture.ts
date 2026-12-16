import type { PrismaClient } from '@prisma/client';
// No `server-only`: `npm run seed` imports this module through tsx, outside Next.js.

export const BIKE_NETWORK_CONSULTATION_ID = 'bike-network';

/** The regulation of the review consultation: a path under `public/`, which the app serves. */
export const BIKE_NETWORK_CONSULTATION_JSON = '/consultations/athens-bike-network.json';

/**
 * Review fixture for the Athens consultation on the local bicycle network
 * (11–26/12/2026), from `public/consultations/athens-bike-network.json`. It
 * lets a preview show the consultation before the launch on production, where
 * an administrator uploads the JSON in `/admin/consultations`.
 *
 * `seed setup`, `seed reset` and `seed fixtures` add the consultation to
 * Athens and turn on consultations for that city. A second run changes nothing.
 */
export async function ensureBikeNetworkConsultationFixture(db: PrismaClient, log: (line: string) => void = () => {}): Promise<void> {
    const athens = await db.city.findUnique({ where: { id: 'athens' }, select: { id: true } });
    if (!athens) {
        log('Athens is not in this database: skipping the bicycle network consultation fixture.');
        return;
    }
    log('Seeding consultation review fixture (athens/bike-network)...');

    await db.city.update({ where: { id: 'athens' }, data: { consultationsEnabled: true } });

    const consultation = {
        name: 'Τοπικό Δίκτυο Ποδηλάτου Αθήνας',
        jsonUrl: BIKE_NETWORK_CONSULTATION_JSON,
        // The end date holds the city's wall time in the UTC fields: 09:00 on 26/12/2026.
        endDate: new Date('2026-12-26T09:00:00Z'),
        isActive: true,
        cityId: 'athens',
    };
    await db.consultation.upsert({
        where: { id: BIKE_NETWORK_CONSULTATION_ID },
        update: consultation,
        create: { id: BIKE_NETWORK_CONSULTATION_ID, ...consultation },
    });
    log('Consultation review fixture seeded.');
}
