"use client";

import { forwardRef, useRef, type ComponentPropsWithoutRef, type Ref } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ChevronDown, Search } from "lucide-react";
import type { GrantRole } from "@prisma/client";
import { CityCombobox, type CityOption } from "@/components/cities/CityCombobox";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { filterChoices, type ScopeText, type TeamFilter } from "@/components/admin/team/teamFilter";
import { cn } from "@/lib/utils";
import type { GrantRow } from "@/lib/db/grants";

type TeamFiltersProps = {
    /** The rows of the open tab, before the filter: the menus count these. Null when the page does not know them: the menus then show no number. */
    rows: GrantRow[] | null;
    /** The rows of every tab: the city menu keeps its cities from tab to tab. */
    everyRow: GrantRow[];
    filter: TeamFilter;
    onChange: (filter: TeamFilter) => void;
    /** The Team tab of a city offers no city filter. */
    withCity: boolean;
    /** The scope as the rows show it: the counts follow the search over it. */
    scopeText: ScopeText;
    searchRef: Ref<HTMLInputElement>;
};

/** The search and the menus over the team list, on one line. The counts stay inside the menus. */
export function TeamFilters({ rows, everyRow, filter, onChange, withCity, scopeText, searchRef }: TeamFiltersProps) {
    const locale = useLocale();
    const t = useTranslations("team");
    const { roles, cities } = filterChoices(rows, everyRow, filter, locale, scopeText);
    const cityChoice = (cityId: string | null) => cities.find(({ city }) => (city?.id ?? null) === cityId);
    const roleButton = useRef<HTMLButtonElement>(null);
    const roleName = (role: GrantRole | null) => (role ? t(`role.${role}`) : t("filters.allRoles"));

    return (
        <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-80">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <Input
                    ref={searchRef}
                    type="search"
                    aria-label={t("filters.search")}
                    placeholder={t("filters.search")}
                    value={filter.query}
                    onChange={(event) => onChange({ ...filter, query: event.target.value })}
                    className="pl-9"
                />
            </div>
            {withCity && (
                <CityCombobox
                    cities={cities.flatMap(({ city }) => city ?? [])}
                    value={filter.city?.id ?? null}
                    onChange={(cityId: string | null) => onChange({ ...filter, city: cityChoice(cityId)?.city ?? null })}
                    nullOption={t("filters.allCities")}
                    placeholder={t("dialog.city")}
                    searchPlaceholder={t("filters.searchCity")}
                    emptyMessage={t("filters.noCity")}
                    renderOption={({ city, label }) => (
                        <span className="flex w-full items-center justify-between gap-4">
                            {label}{" "}
                            <Count people={cityChoice(city?.id ?? null)?.people ?? null} />
                        </span>
                    )}
                    TriggerComponent={CityTrigger}
                    align="start"
                    className="w-88 [&_[data-selected=true]]:bg-muted"
                />
            )}
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <MenuButton ref={roleButton} menu={t("dialog.role")} chosen={filter.role && roleName(filter.role)} />
                </DropdownMenuTrigger>
                {/* The shared menu leaves the focus alone, for a menu inside a dialog. This one stands on a page. */}
                <DropdownMenuContent align="start" className="w-56" onCloseAutoFocus={() => roleButton.current?.focus()}>
                    {roles.map(({ value, people }) => (
                        <DropdownMenuItem
                            key={value ?? "all"}
                            role="menuitemradio"
                            aria-checked={value === filter.role}
                            className={cn("justify-between", value === filter.role && "bg-muted")}
                            onSelect={() => onChange({ ...filter, role: value })}
                        >
                            {roleName(value)}{" "}
                            <Count people={people} />
                        </DropdownMenuItem>
                    ))}
                </DropdownMenuContent>
            </DropdownMenu>
        </div>
    );
}

const Count = ({ people }: { people: number | null }) => people !== null && <span className="tabular-nums text-muted-foreground">{people}</span>;

/** A button that opens a filter menu. It reads the menu, or the choice that stands. */
const MenuButton = forwardRef<HTMLButtonElement, { menu: string; chosen: string | null } & ComponentPropsWithoutRef<typeof Button>>(
    ({ menu, chosen, className, ...props }, ref) => (
        <Button ref={ref} type="button" variant="outline" aria-label={chosen ? `${menu}: ${chosen}` : menu} className={cn("gap-1.5 px-3 font-normal", chosen && "border-foreground", className)} {...props}>
            {chosen ?? menu}
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
        </Button>
    ),
);
MenuButton.displayName = "MenuButton";

// Combobox compares its parts by reference: the button stays outside the render.
const CityTrigger = ({ item, placeholder, isOpen }: { item: CityOption | null; placeholder: string; isOpen: boolean }) => (
    <MenuButton menu={placeholder} chosen={item?.city?.name ?? null} role="combobox" aria-expanded={isOpen} />
);
