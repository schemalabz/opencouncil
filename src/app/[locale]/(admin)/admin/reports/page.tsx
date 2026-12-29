import { ReportForm, ReportContract } from "@/components/admin/reports/ReportForm";
import { withUserAuthorizedToEdit } from "@/lib/auth";
import prisma from "@/lib/db/prisma";
import { getReportContracts } from "@/lib/offers/state";
import { CUSTOMER_CITY_WHERE } from "@/lib/cityStatus";

export default async function Page() {
    await withUserAuthorizedToEdit({});
    const cities = await prisma.city.findMany({
        where: CUSTOMER_CITY_WHERE,
        select: { id: true, name: true, name_municipality: true, timezone: true },
        orderBy: { name: 'asc' }
    });

    // The contracts of a city drive the default period, the half-year presets
    // and the ΑΔΑΜ prefill.
    const offers = await prisma.offer.findMany({
        where: { cityId: { in: cities.map(c => c.id) } },
        orderBy: { startDate: 'desc' },
    });

    const contracts: Record<string, ReportContract[]> = {};
    for (const city of cities) {
        contracts[city.id] = getReportContracts(offers.filter(offer => offer.cityId === city.id), city.timezone)
            .map(({ offer, startDay, lastDay }) => ({ id: offer.id, adam: offer.adam, startDay, lastDay }));
    }

    return <ReportForm cities={cities} contracts={contracts} />;
}
