import type { ReactNode } from "react";
import type { CityStatus } from "@prisma/client";
import { cn } from "@/lib/utils";

const WIDTH = {
    /** Tables and dashboards. */
    wide: "max-w-[1320px]",
    /** Lists that are read rather than scanned. */
    medium: "max-w-5xl",
    /** A single form. */
    narrow: "max-w-2xl",
} as const;

/**
 * The column every admin page sits in: one gutter, one rhythm. A narrower page
 * keeps the left edge of a wide one, so the title stays put between pages.
 */
export function AdminPage({ width = "wide", className, children }: {
    width?: keyof typeof WIDTH;
    className?: string;
    children: ReactNode;
}) {
    return (
        <div className={cn("mx-auto w-full px-4 pb-24 pt-6 sm:px-8 sm:pt-8", WIDTH.wide)}>
            <div className={cn("space-y-8", WIDTH[width], className)}>{children}</div>
        </div>
    );
}

/** What the page is, how much of it there is, and the one or two things to do on it. */
export function AdminPageHeader({ title, count, description, actions }: {
    title: ReactNode;
    /** A quiet figure beside the title. */
    count?: ReactNode;
    description?: ReactNode;
    actions?: ReactNode;
}) {
    return (
        <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
            <div className="min-w-0 max-w-3xl">
                <div className="flex flex-wrap items-baseline gap-x-3">
                    <h1 className="text-[1.75rem] leading-9 tracking-[-0.02em]">{title}</h1>
                    {count !== undefined && <span className="text-lg tabular-nums text-muted-foreground">{count}</span>}
                </div>
                {description && <p className="mt-1 text-pretty text-sm leading-6 text-muted-foreground">{description}</p>}
            </div>
            {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
    );
}

/** A titled part of a page. The title labels what follows; it does not compete with it. */
export function AdminSection({ title, description, aside, className, children }: {
    title: ReactNode;
    description?: ReactNode;
    aside?: ReactNode;
    className?: string;
    children: ReactNode;
}) {
    return (
        <section className={cn("space-y-3", className)}>
            <div className="flex items-end justify-between gap-4">
                <div>
                    <h2 className="text-[1.0625rem] leading-6">{title}</h2>
                    {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
                </div>
                {aside}
            </div>
            {children}
        </section>
    );
}

const TONE = {
    good: "bg-green-600",
    waiting: "bg-orange",
    bad: "bg-red-600",
    neutral: "bg-stone-400",
    off: "bg-transparent ring-1 ring-inset ring-stone-400",
} as const;

export type StatusTone = keyof typeof TONE;

/** The tone of the status of a city, the same on every admin page that shows it. */
export const CITY_STATUS_TONE: Record<CityStatus, StatusTone> = {
    supported: "good",
    demo: "neutral",
    pending: "off",
};

/** A state as a dot and a word: scans down a column without shouting from every row. */
export function StatusDot({ tone, className, children }: { tone: StatusTone; className?: string; children: ReactNode }) {
    return (
        <span className={cn("inline-flex items-center gap-2 whitespace-nowrap text-sm", className)}>
            <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", TONE[tone])} />
            {children}
        </span>
    );
}

/** What a list says when it has nothing to list. */
export function AdminEmpty({ children }: { children: ReactNode }) {
    return (
        <div className="rounded-xl border border-dashed px-6 py-14 text-center text-sm text-muted-foreground">
            {children}
        </div>
    );
}
