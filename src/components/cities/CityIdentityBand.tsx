import { useTranslations } from 'next-intl';
import type { CityMessage as CityMessageType } from '@prisma/client';
import type { CityWithCounts } from '@/lib/db/cities';
import { getLocalizedMunicipalityName } from '@/lib/formatters/name';
import { AdminOnly } from '@/components/admin/AdminStrip';
import { CityMessage } from '@/components/cities/CityMessage';
import { CitySearchForm } from '@/components/cities/CitySearchForm';
import { OfficialSupportBadge } from '@/components/cities/OfficialSupportBadge';
import { FactDot } from '@/components/ui/fact-dot';
import { isPublicThroughSecondaryOnly } from '@/lib/cityStatus';

type CityIdentityBandProps = {
    city: CityWithCounts;
    cityMessage: CityMessageType | null;
    showMessage: boolean;
    subjectCount: number;
    /** Whether a secondary body of the city has released a meeting (#829). */
    publicThroughSecondary: boolean;
    locale: string;
};

/**
 * Who this municipality is, and how to search it.
 *
 * It carries no logo. The global header already shows the city's seal in the
 * breadcrumb, and repeating it here was the page's most-noticed flaw — a second
 * copy at four times the size, above a mostly empty band.
 *
 * Deliberately short: everything else that belongs to the city rather than to
 * the tab — the meetings module, notifications, the operator tools — sits in
 * {@link CityRail} beside the content, so the page does not wait for it.
 *
 * A Server Component: everything it renders is text the server already has.
 */
export function CityIdentityBand({
    city,
    cityMessage,
    showMessage,
    subjectCount,
    publicThroughSecondary,
    locale,
}: CityIdentityBandProps) {
    const t = useTranslations('cityOverview');
    const tCommon = useTranslations('Common');

    // Rich text so the figure carries the weight and the noun stays quiet — the
    // three counts are read as numbers first.
    const numeral = (chunks: React.ReactNode) => (
        <span className="font-medium text-foreground">{chunks}</span>
    );
    const stats = [
        t.rich('statMeetings', { count: city._count.councilMeetings, n: numeral }),
        t.rich('statPeople', { count: city._count.persons, n: numeral }),
        t.rich('statParties', { count: city._count.parties, n: numeral }),
    ];

    return (
        <div className="space-y-6">
            <div className="min-w-0">
                <h1 className="text-3xl leading-none tracking-tight sm:text-4xl sm:leading-10 md:text-5xl md:leading-none">
                    {getLocalizedMunicipalityName(city, locale)}
                </h1>

                {/* One row, not two — the badge and the counts wrap together. */}
                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
                    <OfficialSupportBadge
                        status={city.status}
                        authorityType={city.authorityType}
                        cityId={city.id}
                        realm={city.realm}
                        publicThroughSecondaryOnly={isPublicThroughSecondaryOnly({ status: city.status, publicThroughSecondary })}
                        size="sm"
                    />
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        {stats.map((stat, i) => (
                            <span key={i} className="flex items-center gap-2">
                                {i > 0 && <FactDot className="text-muted-foreground/40" />}
                                {stat}
                            </span>
                        ))}
                    </span>
                </div>

                <div className="mt-5">
                    <CitySearchForm city={city} subjectCount={subjectCount} locale={locale} />
                </div>
            </div>

            {/* A draft is the same message, framed and named. It used to be
                marked by a faded dashed border alone, which says that something
                differs but never that the public cannot see it yet. */}
            {showMessage && cityMessage && (
                cityMessage.isActive ? (
                    <CityMessage message={cityMessage} />
                ) : (
                    <AdminOnly label={tCommon('adminOnly')} className="mb-4">
                        <CityMessage message={cityMessage} className="mb-0" />
                    </AdminOnly>
                )
            )}
        </div>
    );
}
