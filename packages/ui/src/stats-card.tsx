import { ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { cn } from "./lib/utils";

/**
 * Interface for individual statistics items displayed in the StatsCard component.
 */
export interface StatsCardItem {
    /** The title of the statistic */
    title: string;
    /** The main value to display (number or string) */
    value: number | string;
    /** Optional icon to display in the header */
    icon?: ReactNode;
    /** Optional description text below the value */
    description?: string;
    /** Optional percentage to display next to the value */
    percent?: number;
    /** Optional trend indicator with percentage and direction */
    trend?: {
        value: number;
        isPositive: boolean;
    };
}

interface StatsCardProps {
    /** Array of statistics items to display */
    items: StatsCardItem[];
    /** Number of columns in the grid layout (1-6) */
    columns?: 1 | 2 | 3 | 4 | 5 | 6;
    /** Additional CSS classes */
    className?: string;
}

/**
 * A reusable UI component for displaying statistics as one strip.
 * 
 * One surface, ruled into cells, rather than a card per figure: the figures are
 * read against each other. Supports icons, descriptions, percentages, and trend
 * indicators.
 * 
 * @example
 * ```tsx
 * import { StatsCard } from "./stats-card";
 * import { Users, TrendingUp } from "lucide-react";
 * 
 * const statsItems: StatsCardItem[] = [
 *   {
 *     title: "Total Users",
 *     value: 1234,
 *     icon: <Users className="h-4 w-4" />,
 *     description: "Registered users",
 *   },
 *   {
 *     title: "Active Users",
 *     value: 890,
 *     percent: 72.1,
 *     icon: <TrendingUp className="h-4 w-4" />,
 *     description: "Percentage of total users",
 *     trend: { value: 12.5, isPositive: true }
 *   },
 * ];
 * 
 * function MyComponent() {
 *   return <StatsCard items={statsItems} columns={2} />;
 * }
 * ```
 */
export function StatsCard({ items, columns = 3, className = "" }: StatsCardProps) {
    const gridCols = {
        1: "grid-cols-1",
        2: "grid-cols-2",
        3: "grid-cols-1 sm:grid-cols-3",
        4: "grid-cols-2 lg:grid-cols-4",
        5: "grid-cols-2 md:grid-cols-3 lg:grid-cols-5",
        6: "grid-cols-2 md:grid-cols-3 xl:grid-cols-6",
    };

    return (
        // Each cell draws its own top and left rule and is pulled 1px under its
        // neighbour, so the grid is ruled at every column count and an incomplete
        // last row stays blank.
        <div className={cn("overflow-hidden rounded-xl border bg-card", className)}>
            <dl className={cn("-ml-px -mt-px grid", gridCols[columns])}>
                {items.map((item) => (
                    <div key={item.title} className="flex flex-col border-l border-t px-4 py-4 sm:px-5">
                        <dt className="flex items-center gap-2 text-[13px] leading-5 text-muted-foreground [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:opacity-70">
                            {item.icon}
                            {item.title}
                        </dt>
                        <dd className="mt-2 flex flex-wrap items-baseline gap-x-2 text-[1.375rem] leading-8 sm:text-[1.75rem] tracking-[-0.02em]">
                            {item.value}
                            {item.percent !== undefined && (
                                <span className="text-sm tracking-normal text-muted-foreground">
                                    {item.percent}%
                                </span>
                            )}
                            {item.trend && (
                                <span className={cn(
                                    "inline-flex items-center gap-0.5 text-[13px] leading-none tracking-normal",
                                    item.trend.isPositive ? "text-green-700" : "text-red-700",
                                )}>
                                    {item.trend.isPositive
                                        ? <ArrowUpRight className="size-3.5" aria-hidden />
                                        : <ArrowDownRight className="size-3.5" aria-hidden />}
                                    {item.trend.isPositive ? '+' : ''}{item.trend.value}%
                                </span>
                            )}
                        </dd>
                        {item.percent !== undefined && (
                            <dd aria-hidden className="mt-2.5 h-1 overflow-hidden rounded-full bg-secondary">
                                <div
                                    className="h-full rounded-full bg-foreground/70"
                                    style={{ width: `${Math.min(100, Math.max(0, item.percent))}%` }}
                                />
                            </dd>
                        )}
                        {item.description && (
                            <dd className={cn("text-xs text-muted-foreground", item.percent === undefined ? "mt-1" : "mt-2")}>{item.description}</dd>
                        )}
                    </div>
                ))}
            </dl>
        </div>
    );
}
