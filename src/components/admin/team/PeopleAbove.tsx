"use client";

import { useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { holdsSuperAdmin, nameOf, type ScopeText, type TeamPerson } from "@/components/admin/team/teamFilter";

/** Long enough to move the pointer from the line to the names. */
const CLOSE_DELAY_MS = 150;

type PeopleAboveProps = {
    /** At least one. */
    people: TeamPerson[];
    /** The scope as the rows of the list show it. */
    scopeText: ScopeText;
};

/**
 * Who has access to the chosen city from above it. That access is no role in the
 * city, so the list and its counts do not show it. A mouse shows the names on
 * hover; a click, a tap or the keyboard opens them and keeps them open.
 */
export function PeopleAbove({ people, scopeText }: PeopleAboveProps) {
    const t = useTranslations("team");
    const locale = useLocale();
    const [names, setNames] = useState<"closed" | "hovered" | "kept">("closed");
    const line = useRef<HTMLButtonElement>(null);
    const closing = useRef<ReturnType<typeof setTimeout>>(undefined);
    const tookFocus = useRef(false);

    const superadmins = people.filter(holdsSuperAdmin).length;
    const inRealm = people.length - superadmins;
    const groups = [
        superadmins > 0 && t("above.superadmins", { count: superadmins }),
        inRealm > 0 && t("above.realm", { count: inRealm }),
    ].filter((group) => group !== false);

    // A touch also sends pointer events: its tap is a click, and opens by that.
    const enter = (event: PointerEvent) => {
        if (event.pointerType === 'touch') return;
        clearTimeout(closing.current);
        setNames((now) => (now === "closed" ? "hovered" : now));
    };
    const leave = () => {
        clearTimeout(closing.current);
        closing.current = setTimeout(() => setNames((now) => (now === "hovered" ? "closed" : now)), CLOSE_DELAY_MS);
    };
    // A press inside takes the focus: the names stay, so that a person can select an email.
    const keep = () => {
        tookFocus.current = true;
        setNames("kept");
    };
    // The popover's own click would close what the hover opened.
    const toggle = (event: MouseEvent) => {
        event.preventDefault();
        if (names === "kept") setNames("closed");
        else keep();
    };
    // Radix knows that the line is not outside, but first records the press as one
    // outside: Escape then gives no focus back, and Tab away leaves the names open.
    const ignoreLine = (event: Event) => {
        if (event.target instanceof Node && line.current?.contains(event.target)) event.preventDefault();
    };
    // A hover must not take the focus from where the person types, and gives back only what a click or a key took.
    const takeFocus = (event: Event) => {
        tookFocus.current = names === "kept";
        if (!tookFocus.current) event.preventDefault();
    };
    const giveFocusBack = (event: Event) => {
        if (!tookFocus.current) event.preventDefault();
    };

    return (
        <p className="border-t py-3.5 text-xs text-muted-foreground">
            {t("above.lead")}{" "}
            <Popover open={names !== "closed"} onOpenChange={(open) => { if (!open) setNames("closed"); }}>
                <PopoverTrigger
                    ref={line}
                    className="rounded-sm text-left underline decoration-dotted underline-offset-4 transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                    onPointerEnter={enter}
                    onPointerLeave={leave}
                    onClick={toggle}
                >
                    {new Intl.ListFormat(locale).format(groups)}
                </PopoverTrigger>
                <PopoverContent
                    align="start"
                    aria-label={t("above.lead")}
                    className="max-h-72 w-80 overflow-y-auto"
                    onPointerEnter={enter}
                    onPointerLeave={leave}
                    onPointerDown={keep}
                    onInteractOutside={ignoreLine}
                    onOpenAutoFocus={takeFocus}
                    onCloseAutoFocus={giveFocusBack}
                >
                    <ul className="space-y-3 text-sm">
                        {people.map(({ user, grants }) => (
                            <li key={user.id} className="wrap-anywhere">
                                <div className="font-medium">{nameOf({ user })}</div>
                                {user.name && <div className="text-xs text-muted-foreground">{user.email}</div>}
                                {grants.map((row) => (
                                    <div key={row.id} className="text-xs">
                                        {t(`role.${row.role}`)}<span className="text-muted-foreground"> · {scopeText(row)}</span>
                                    </div>
                                ))}
                            </li>
                        ))}
                    </ul>
                </PopoverContent>
            </Popover>
        </p>
    );
}
