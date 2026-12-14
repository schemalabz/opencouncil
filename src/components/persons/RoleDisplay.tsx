import React from 'react';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/routing';
import { Badge } from '../ui/badge';
import { cn, sortRolesByPriority, getPrimaryRole, getRoleText } from '@/lib/utils';
import { useRoleTitles } from '@/hooks/useRoleTitles';
import { Star, Building, Users } from 'lucide-react';
import { RoleWithRelations } from '@/lib/db/types';
import type { RoleTitleCity } from '@/lib/utils/roles';
const BADGE_MAX_CHARS_SMALL = 40;
const BADGE_MAX_CHARS_LG = 70;

const truncateWithEllipsis = (text: string, max: number) =>
    text.length > max ? `${text.slice(0, max)}…` : text;

interface RoleDisplayProps {
    roles: RoleWithRelations[];
    roleCity: RoleTitleCity;
    size?: 'sm' | 'md' | 'lg';
    layout?: 'inline' | 'stacked' | 'compact';
    maxDisplay?: number;
    showIcons?: boolean;
    borderless?: boolean;
    /**
     * When true, the badge shows the full role text (no char cap), wraps long text,
     * and renders with rounded corners instead of the pill shape. Use on detail pages
     * where there's room for the full label.
     */
    fullText?: boolean;
    className?: string;
}

const getRoleIcon = (role: RoleWithRelations) => {
    if (role.isHead) return Star;
    if (role.cityId) return Building;
    if (role.administrativeBodyId) return Users;
    return null;
};

const getRoleIconColor = (role: RoleWithRelations) => {
    if (role.isHead) return "text-[#fc550a]";
    if (role.cityId) return "text-[#a4c0e1]";
    if (role.administrativeBodyId) return "text-muted-foreground/70";
    return "text-muted-foreground/70";
};

const getRoleVariant = (role: RoleWithRelations) => {
    if (role.isHead) return 'default';
    if (role.partyId) return 'secondary';
    if (role.cityId) return 'outline';
    return 'outline';
};

export function RoleDisplay({
    roles,
    roleCity,
    size = 'md',
    layout = 'inline',
    maxDisplay,
    showIcons = false,
    borderless = false,
    fullText = false,
    className
}: RoleDisplayProps) {
    const t = useTranslations('Person');
    const roleTitles = useRoleTitles(roleCity);

    if (!roles.length) return null;

    const displayRoles = sortRolesByPriority(roles);

    const sizeClasses = {
        sm: 'text-xs gap-1',
        md: 'text-sm gap-1.5',
        lg: 'text-base gap-2'
    };

    const layoutClasses = {
        inline: 'flex flex-wrap items-center',
        stacked: 'flex flex-col',
        compact: 'flex flex-wrap items-center'
    };

    if (layout === 'compact') {
        // For compact layout, show only the highest-priority role
        const primaryRole = getPrimaryRole(roles);
        if (!primaryRole) return null;

        return (
            <div className={cn("flex items-center min-w-0", sizeClasses[size], className)}>
                {primaryRole.partyId && primaryRole.party ? (
                    <Link
                        href={`/${primaryRole.city?.id || primaryRole.party.cityId}/parties/${primaryRole.party.id}`}
                        className="no-underline hover:no-underline unstyled min-w-0"
                    >
                        <Badge
                            variant="secondary"
                            className={cn(
                                "flex items-center gap-1 sm:gap-1.5 text-muted-foreground hover:bg-accent cursor-pointer font-normal px-1.5 sm:px-2.5 py-0.5 sm:py-1 max-w-full",
                                borderless && "border-0 bg-muted/50 hover:bg-muted"
                            )}
                        >
                            <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
                                <div
                                    className="w-1.5 h-1.5 sm:w-2 sm:h-2 rounded-full shrink-0"
                                    aria-hidden="true"
                                    style={{ backgroundColor: primaryRole.party.colorHex }}
                                />
                                {showIcons && primaryRole.isHead && (
                                    <Star className="w-2 h-2 sm:w-3 sm:h-3 text-[#fc550a]" />
                                )}
                            </div>
                            <span className={cn(
                                "truncate min-w-0",
                                borderless && "text-sm"
                            )}>
                                {primaryRole.party.name_short}
                                {primaryRole.isHead && <span className="hidden sm:inline"> ({t('partyLeaderShort')})</span>}
                            </span>
                        </Badge>
                    </Link>
                ) : (
                    <div className="flex items-center gap-1 sm:gap-1.5 min-w-0">
                        {showIcons && primaryRole.isHead && (
                            <Star className="w-2 h-2 sm:w-3 sm:h-3 text-[#fc550a] shrink-0" />
                        )}
                        <span className={cn(
                            "text-muted-foreground truncate min-w-0",
                            borderless && "text-sm"
                        )}>
                            {getRoleText(primaryRole, roleTitles)}
                        </span>
                    </div>
                )}
            </div>
        );
    }

    return (
        <div className={cn(layoutClasses[layout], sizeClasses[size], className)}>
            {displayRoles.map((role, index) => {
                const RoleIcon = showIcons ? getRoleIcon(role) : null;
                const roleText = getRoleText(role, roleTitles);
                const textSmall = truncateWithEllipsis(roleText, BADGE_MAX_CHARS_SMALL);
                const textLg = truncateWithEllipsis(roleText, BADGE_MAX_CHARS_LG);
                const displayText = fullText ? (
                    roleText
                ) : (
                    <>
                        <span className="lg:hidden" aria-hidden="true">{textSmall}</span>
                        <span className="hidden lg:inline" aria-hidden="true">{textLg}</span>
                    </>
                );
                const displayAsBox = fullText && roleText.length > BADGE_MAX_CHARS_LG;
                const badgeShapeClass = displayAsBox ? "rounded-md! text-left" : "";
                const textSpanClass = "wrap-break-word whitespace-normal";

                return (
                    <React.Fragment key={role.id}>

                        {role.partyId && role.party ? (
                            <Link
                                href={`/${role.city?.id || role.party.cityId}/parties/${role.party.id}`}
                                className="no-underline hover:no-underline unstyled"
                            >
                                <Badge
                                    variant={getRoleVariant(role)}
                                    className={cn(
                                        "flex items-center gap-1.5 text-muted-foreground relative overflow-hidden hover:bg-accent cursor-pointer font-normal",
                                        borderless && "border-0 bg-muted/50 hover:bg-muted",
                                        (role.isHead || role.cityId) && "bg-linear-to-r/srgb from-[#fc550a]/10 to-[#a4c0e1]/10"
                                    )}
                                >
                                    {(role.isHead || role.cityId) && (
                                        <span className="absolute inset-0 bg-linear-to-r/srgb from-[#fc550a]/5 to-[#a4c0e1]/5"></span>
                                    )}
                                    <span className="relative z-10 flex items-center gap-1.5">
                                        <div className="flex items-center gap-1.5 w-6 shrink-0">
                                            <div
                                                className="w-2 h-2 rounded-full shrink-0"
                                                aria-hidden="true"
                                                style={{ backgroundColor: role.party.colorHex }}
                                            />
                                            {RoleIcon ? (
                                                <RoleIcon className={cn("w-3 h-3", getRoleIconColor(role))} />
                                            ) : (
                                                <div className="w-3 h-3" />
                                            )}
                                        </div>
                                        {getRoleText(role, roleTitles)}
                                    </span>
                                </Badge>
                            </Link>
                        ) : (
                            <Badge
                                variant={getRoleVariant(role)}
                                title={roleText}
                                aria-label={roleText}
                                className={cn(
                                    "flex items-center gap-1.5 text-muted-foreground relative overflow-hidden hover:bg-accent font-normal max-w-full",
                                    borderless && "border-0 bg-muted/50 hover:bg-muted",
                                    (role.isHead || role.cityId) && "bg-linear-to-r/srgb from-[#fc550a]/10 to-[#a4c0e1]/10",
                                    badgeShapeClass
                                )}
                            >
                                {(role.isHead || role.cityId) && (
                                    <span className="absolute inset-0 bg-linear-to-r/srgb from-[#fc550a]/5 to-[#a4c0e1]/5"></span>
                                )}
                                <span className="relative z-10 flex items-center gap-1.5 min-w-0">
                                    {!displayAsBox && (
                                        <div className="w-3 h-3 flex items-center justify-center shrink-0">
                                            {RoleIcon && <RoleIcon className={cn("w-3 h-3", getRoleIconColor(role))} />}
                                        </div>
                                    )}
                                    <span className={textSpanClass}>{displayText}</span>
                                </span>
                            </Badge>
                        )}
                    </React.Fragment>
                );
            })}
        </div>
    );
}
