"use client";
import { useTranslations } from 'next-intl';
import { useSelectedLayoutSegment } from 'next/navigation';
import { Link } from '@/i18n/routing';
import { ReactNode } from 'react';
import type { AuthorityType } from '@prisma/client';
import { authorityKey } from '@/lib/utils/authority';
import { ShieldCheck } from 'lucide-react';

type CityNavigationProps = {
    cityId: string;
    city: { consultationsEnabled: boolean; authorityType: AuthorityType };
    /** Consultations that take comments now; the tab shows the number in orange. */
    openConsultations?: number;
    /** The Team tab (#875), for an admin of the city or of one of its bodies. */
    showTeam?: boolean;
};

// Custom NavLink component to handle active state styling
type NavLinkProps = {
    href: string;
    children: ReactNode;
    segment: string | null;
    matchSegment: string | null;
    activeClassName?: string;
    inactiveClassName?: string;
};

function NavLink({
    href,
    children,
    segment,
    matchSegment,
    // An underline rather than a pill: the bar now sits left-aligned on a rule
    // under the identity band, where a floating pill reads as a separate control.
    activeClassName = 'text-foreground border-[hsl(var(--orange-deep))]',
    inactiveClassName = 'text-muted-foreground border-transparent hover:text-foreground',
}: NavLinkProps) {
    const isActive = segment === matchSegment;
    const className = `px-1 pb-3 text-sm md:text-base whitespace-nowrap transition-colors border-b-2 flex-shrink-0 hover:no-underline ${isActive ? activeClassName : inactiveClassName
        }`;

    return (
        <Link href={href} className={className} aria-current={isActive ? 'page' : undefined}>
            {children}
        </Link>
    );
}

export function CityNavigation({ cityId, city, openConsultations = 0, showTeam = false }: CityNavigationProps) {
    const t = useTranslations('City');
    const segment = useSelectedLayoutSegment();

    // The overview lives at the tab group's index route, so it has no segment of
    // its own. Every other tab is a folder and reports its own name.
    const currentSegment = segment || 'overview';

    return (
        // No entrance animation: this used to fade in on a 0.7s delay as the tail
        // of the old hero's choreography, which left the page's primary navigation
        // invisible on arrival — and permanently so if hydration was slow.
        <div className="mb-6 md:mb-8 border-b border-border">
            {/* `relative` makes the nav the containing block of the badge's
                `sr-only` span, which is absolutely positioned. Without it the
                span escapes the nav's overflow clipping, sits past the last
                tab and widens the whole page on a phone. */}
            <nav aria-label={t(authorityKey('citySections', city))} className="relative flex gap-4 sm:gap-6 md:gap-7 overflow-x-auto scrollbar-hide -mb-px">
                <NavLink
                    href={`/${cityId}`}
                    segment={currentSegment}
                    matchSegment="overview"
                >
                    {t('overview')}
                </NavLink>
                <NavLink
                    href={`/${cityId}/meetings`}
                    segment={currentSegment}
                    matchSegment="meetings"
                >
                    {t('councilMeetings')}
                </NavLink>
                <NavLink
                    href={`/${cityId}/people`}
                    segment={currentSegment}
                    matchSegment="people"
                >
                    {t('people')}
                </NavLink>
                <NavLink
                    href={`/${cityId}/parties`}
                    segment={currentSegment}
                    matchSegment="parties"
                >
                    {t('parties')}
                </NavLink>
                <NavLink
                    href={`/${cityId}/map`}
                    segment={currentSegment}
                    matchSegment="map"
                >
                    {t('map')}
                </NavLink>
                {city.consultationsEnabled && (
                    <NavLink
                        href={`/${cityId}/consultations`}
                        segment={currentSegment}
                        matchSegment="consultations"
                    >
                        <span className="inline-flex items-center gap-1.5">
                            {t('consultations')}
                            {openConsultations > 0 && (
                                <span
                                    title={t('openConsultations', { count: openConsultations })}
                                    className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[hsl(var(--orange-deep))] px-1.5 text-xs font-bold tabular-nums text-white"
                                >
                                    <span aria-hidden="true">{openConsultations}</span>
                                    <span className="sr-only">{t('openConsultations', { count: openConsultations })}</span>
                                </span>
                            )}
                        </span>
                    </NavLink>
                )}
                {showTeam && (
                    // Last and marked with a shield: the one tab that is not
                    // for the citizens the others serve.
                    <NavLink
                        href={`/${cityId}/team`}
                        segment={currentSegment}
                        matchSegment="team"
                    >
                        <span className="inline-flex items-center gap-1.5">
                            <ShieldCheck className="h-3.5 w-3.5 text-[hsl(var(--orange-deep))]" aria-hidden="true" />
                            {t('team')}
                        </span>
                    </NavLink>
                )}
            </nav>
        </div>
    );
} 