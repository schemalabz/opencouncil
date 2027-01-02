"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { CityStatus, NotificationBehavior } from "@prisma/client";
import { CheckCircle, Send, XCircle } from "lucide-react";
import { AdminEmpty, AdminSection, CITY_STATUS_TONE, StatusDot } from "@/components/admin/AdminPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ExpandableTableRow } from "@/components/ui/expandable-table-row";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TripleToggle, type TripleToggleOption } from "@/components/ui/triple-toggle";
import { useToast } from "@/hooks/use-toast";
import { isCustomer } from "@/lib/cityStatus";
import { cn } from "@/lib/utils";
import type { NotificationConfig, NotificationConfigCity } from "@/lib/db/types";
import { compareNames } from "@/lib/sorting/names";
import { isSecondaryBody } from "@/lib/utils/bodyTier";
import { headerCheckState, toggleAll } from "@/lib/utils/bulkSelection";
import { NotificationSettingDialog, plural, type BodyOfCity, type SettingChange } from "./NotificationSettingDialog";
import { changeNotificationSetting, LEAVES_DISABLED_NOTE, NOTIFICATION_SETTINGS, notificationSettingLabel } from "./notificationSettings";

const STATUS: Record<CityStatus, { label: string; rank: number }> = {
    supported: { label: "Supported", rank: 0 },
    demo: { label: "Demo", rank: 1 },
    pending: { label: "Pending", rank: 2 },
};

// The order and the icons of the body form (AdministrativeBodiesList), so a
// setting looks the same in both places.
type ToggleOption = TripleToggleOption<NotificationBehavior>;
const TOGGLE_OPTIONS: [ToggleOption, ToggleOption, ToggleOption] = [
    { value: "NOTIFICATIONS_DISABLED", label: notificationSettingLabel("NOTIFICATIONS_DISABLED"), icon: <XCircle className="h-3 w-3" /> },
    { value: "NOTIFICATIONS_AUTO", label: notificationSettingLabel("NOTIFICATIONS_AUTO"), icon: <Send className="h-3 w-3" /> },
    { value: "NOTIFICATIONS_APPROVAL", label: notificationSettingLabel("NOTIFICATIONS_APPROVAL"), icon: <CheckCircle className="h-3 w-3" /> },
];

// The colours of TripleToggle, so the summary of a city reads like the toggles below it.
const SETTING_DOT: Record<NotificationBehavior, string> = {
    NOTIFICATIONS_AUTO: "bg-green-600",
    NOTIFICATIONS_APPROVAL: "bg-blue-600",
    NOTIFICATIONS_DISABLED: "bg-gray-900",
};

const bodyIdsOf = (cities: NotificationConfigCity[]) => cities.flatMap(city => city.administrativeBodies.map(body => body.id));
const bodiesOf = (city: NotificationConfigCity): BodyOfCity[] =>
    city.administrativeBodies.map(body => ({ ...body, cityId: city.id, cityName: city.name }));

/** The control for the setting of one body. */
function BodySetting({ body, locked, onChange }: {
    body: BodyOfCity;
    locked: boolean;
    onChange: (target: NotificationBehavior) => void;
}) {
    return (
        <div role="group" aria-label={`Notification setting of ${body.name} of ${body.cityName}`}>
            <TripleToggle
                value={body.notificationBehavior}
                onChange={onChange}
                options={TOGGLE_OPTIONS}
                disabled={locked}
                className="p-0.5 [&>button]:px-2.5"
            />
        </div>
    );
}

/** How many of the bodies are on each setting. A setting with no body is left out. */
function SettingSummary({ bodies, className }: { bodies: BodyOfCity[]; className?: string }) {
    return (
        <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground", className)}>
            {NOTIFICATION_SETTINGS.map(setting => {
                const count = bodies.filter(body => body.notificationBehavior === setting.value).length;
                return count > 0 && (
                    <span key={setting.value} className="inline-flex items-center gap-1.5 whitespace-nowrap tabular-nums">
                        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", SETTING_DOT[setting.value])} />
                        {count} {setting.label}
                    </span>
                );
            })}
        </div>
    );
}

/** A subscriber count. A zero and a missing count step back, so the cities with readers stand out. */
function Count({ value }: { value: number | null }) {
    return (
        <TableCell className={cn("py-2.5 text-right tabular-nums", !value && "text-muted-foreground/60")}>
            {value ?? "—"}
        </TableCell>
    );
}

/**
 * The Configuration tab of /admin/notifications (#1032): what each body of
 * each city sends, and the controls that change it for one body or for many.
 * The default view lists the supported cities. The other cities, and the
 * status of each city, show only when the person asks for them.
 */
export function NotificationConfiguration({ cities, phoneSubscribersByCity }: NotificationConfig) {
    const router = useRouter();
    const { toast } = useToast();
    const [showOthers, setShowOthers] = useState(false);
    const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
    const [change, setChange] = useState<SettingChange | null>(null);
    // The bodies whose setting a row writes now. The state is here and not in
    // the row, because a person can fold the city of the row during the write.
    const [writing, setWriting] = useState<ReadonlySet<string>>(new Set());
    // The refresh after a change. Until the new list arrives, a row still
    // shows the setting from before the change. The settings and the bulk
    // actions stay locked for that time, so a change cannot start from an old
    // value and miss the confirmation.
    const [refreshing, startRefresh] = useTransition();

    const sorted = useMemo(
        () => [...cities].sort((a, b) => STATUS[a.status].rank - STATUS[b.status].rank || compareNames(a.name, b.name)),
        [cities],
    );
    const supported = useMemo(() => sorted.filter(city => isCustomer(city.status)), [sorted]);
    const visible = showOthers ? sorted : supported;
    const visibleBodies = useMemo(() => visible.flatMap(bodiesOf), [visible]);
    const visibleBodyIds = useMemo(() => visibleBodies.map(body => body.id), [visibleBodies]);
    const selectedBodies = visibleBodies.filter(body => selected.has(body.id));

    const toggleOthers = (show: boolean) => {
        setShowOthers(show);
        // Without this, a hidden body shows as selected again when the other cities come back.
        if (!show) {
            const stillShown = new Set(bodyIdsOf(supported));
            setSelected(new Set([...selected].filter(id => stillShown.has(id))));
        }
    };

    /**
     * The change of one body from its row. It is written at once, except a
     * change that leaves Disabled: Notis can then send news, so the person
     * confirms that one first.
     */
    const changeBody = async (body: BodyOfCity, target: NotificationBehavior) => {
        if (target === body.notificationBehavior) return;
        if (body.notificationBehavior === "NOTIFICATIONS_DISABLED") {
            setChange({ target, bodies: [body] });
            return;
        }
        setWriting(ids => new Set(ids).add(body.id));
        const write = await changeNotificationSetting([body.id], target);
        toast(write.ok
            ? { title: "Notification setting changed", description: `${body.name} (${body.cityName}) is now on ${notificationSettingLabel(target)}.` }
            : { title: "Notification setting not changed", description: write.message, variant: "destructive" });
        setWriting(ids => new Set([...ids].filter(id => id !== body.id)));
        // After a failed write also: the list can be out of date.
        startRefresh(() => router.refresh());
    };

    const finishChange = (done: SettingChange) => {
        const changed = new Set(done.bodies.map(body => body.id));
        setChange(null);
        // A change of one body from its row leaves the other selected bodies selected.
        setSelected(new Set([...selected].filter(id => !changed.has(id))));
        startRefresh(() => router.refresh());
    };

    const dropStaleChange = () => {
        setChange(null);
        startRefresh(() => router.refresh());
    };

    const bulkLocked = selectedBodies.length === 0 || writing.size > 0 || refreshing;

    const groups = [
        {
            title: "Sign-up on",
            description: "Readers can sign up for the notifications of these cities.",
            empty: "No city has sign-up on.",
            cities: visible.filter(city => city.supportsNotifications),
        },
        {
            title: "Sign-up off",
            description: "Readers cannot sign up for these cities, so a body here sends to nobody, whatever its setting. A “followers only” body is the exception: readers can follow it while it is not Disabled, and it sends to them.",
            empty: "No city has sign-up off.",
            cities: visible.filter(city => !city.supportsNotifications),
        },
    ];

    return (
        <div className="space-y-8">
            <div role="group" aria-label="All bodies" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                <span>
                    {plural(visibleBodies.length, "body", "bodies")} in {plural(visible.length, "city", "cities")}
                </span>
                <SettingSummary bodies={visibleBodies} className="gap-x-4 text-sm" />
            </div>

            <AdminSection title="What each setting sends" description="A setting belongs to a body. It decides what the meetings of the body send.">
                <Card>
                    <CardContent className="p-0">
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead className="w-48">Setting</TableHead>
                                    <TableHead>Email</TableHead>
                                    <TableHead>WhatsApp (Notis)</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {NOTIFICATION_SETTINGS.map(setting => (
                                    <TableRow key={setting.value}>
                                        <TableCell className="font-medium">{setting.label}</TableCell>
                                        <TableCell>{setting.email}</TableCell>
                                        <TableCell>{setting.whatsapp}</TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </CardContent>
                </Card>
                <div className="space-y-1 text-sm text-muted-foreground">
                    <p>When a body leaves Disabled: {LEAVES_DISABLED_NOTE}</p>
                    <p>
                        A “followers only” body is of the secondary tier. It sends only to the readers who follow it,
                        in every city. The subscriber counts of the city are not its audience.
                    </p>
                    {phoneSubscribersByCity === null && <p>Notis did not answer, so the phone counts are missing.</p>}
                </div>
            </AdminSection>

            <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-4">
                    <div className="flex items-center gap-2">
                        <Checkbox
                            id="select-all-bodies"
                            checked={headerCheckState(visibleBodyIds, selected)}
                            onCheckedChange={() => setSelected(toggleAll(visibleBodyIds, selected))}
                            disabled={visibleBodyIds.length === 0}
                        />
                        <Label htmlFor="select-all-bodies" className="text-sm font-normal text-muted-foreground">
                            {selectedBodies.length > 0
                                ? `${selectedBodies.length} of ${visibleBodyIds.length} bodies selected`
                                : "Select all bodies"}
                        </Label>
                    </div>
                    <Button
                        variant="destructive"
                        size="sm"
                        disabled={bulkLocked}
                        onClick={() => setChange({ target: "NOTIFICATIONS_DISABLED", bodies: selectedBodies })}
                    >
                        <XCircle className="mr-2 h-4 w-4" />
                        Disable notifications
                    </Button>
                    <Button
                        size="sm"
                        disabled={bulkLocked}
                        onClick={() => setChange({ target: "NOTIFICATIONS_AUTO", bodies: selectedBodies })}
                    >
                        <Send className="mr-2 h-4 w-4" />
                        Set to Automatic
                    </Button>
                </div>
                <div className="flex items-center gap-2">
                    <Switch id="show-other-cities" checked={showOthers} onCheckedChange={toggleOthers} />
                    <Label htmlFor="show-other-cities" className="text-sm font-normal">Include demo and pending cities</Label>
                </div>
            </div>

            {groups.map(group => (
                <AdminSection
                    key={group.title}
                    title={group.title}
                    description={group.description}
                    aside={
                        <span className="whitespace-nowrap text-sm tabular-nums text-muted-foreground">
                            {plural(group.cities.length, "city", "cities")} · {plural(bodyIdsOf(group.cities).length, "body", "bodies")}
                        </span>
                    }
                >
                    {group.cities.length === 0 ? (
                        <AdminEmpty>{group.empty}</AdminEmpty>
                    ) : (
                        <Card>
                            <CardContent className="p-0">
                                <Table aria-label={`Cities with ${group.title.toLowerCase()}`}>
                                    <TableHeader>
                                        <TableRow className="hover:bg-transparent">
                                            <TableHead className="w-12"></TableHead>
                                            <TableHead className="w-12"></TableHead>
                                            <TableHead>City</TableHead>
                                            <TableHead className="w-20 text-right">Email</TableHead>
                                            <TableHead className="w-20 text-right">Phone</TableHead>
                                            <TableHead className="w-[21.5rem]">Setting</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {group.cities.map(city => {
                                            const cityBodies = bodiesOf(city);
                                            const cityBodyIds = cityBodies.map(body => body.id);
                                            return (
                                                <ExpandableTableRow
                                                    key={city.id}
                                                    rowId={city.id}
                                                    ariaLabel={city.name}
                                                    isSelected={headerCheckState(cityBodyIds, selected)}
                                                    onSelect={() => setSelected(toggleAll(cityBodyIds, selected))}
                                                    selectDisabled={cityBodyIds.length === 0}
                                                    expandedContent={cityBodies.length === 0
                                                        ? <p className="text-sm text-muted-foreground">This city has no bodies.</p>
                                                        : (
                                                            <ul aria-label={`Bodies of ${city.name}`} className="divide-y">
                                                                {cityBodies.map(body => (
                                                                    <li key={body.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2 first:pt-0 last:pb-0">
                                                                        <Checkbox
                                                                            checked={selected.has(body.id)}
                                                                            onCheckedChange={() => setSelected(toggleAll([body.id], selected))}
                                                                            aria-label={`Select ${body.name} of ${city.name}`}
                                                                        />
                                                                        <div className="min-w-0 flex-1 text-sm">
                                                                            {body.name}
                                                                            {isSecondaryBody(body) && <Badge variant="outline" className="ml-2">followers only</Badge>}
                                                                        </div>
                                                                        <BodySetting
                                                                            body={body}
                                                                            locked={writing.has(body.id) || refreshing}
                                                                            onChange={target => changeBody(body, target)}
                                                                        />
                                                                    </li>
                                                                ))}
                                                            </ul>
                                                        )}
                                                >
                                                    <TableCell className="py-2.5">
                                                        <span className="font-semibold">{city.name}</span>
                                                        {showOthers && (
                                                            <StatusDot tone={CITY_STATUS_TONE[city.status]} className="ml-3 text-muted-foreground">
                                                                {STATUS[city.status].label}
                                                            </StatusDot>
                                                        )}
                                                    </TableCell>
                                                    <Count value={city._count.notificationPreferences} />
                                                    <Count value={phoneSubscribersByCity && (phoneSubscribersByCity[city.id] ?? 0)} />
                                                    <TableCell className="py-2.5">
                                                        {cityBodies.length === 0
                                                            ? <span className="whitespace-nowrap text-xs text-muted-foreground">No bodies</span>
                                                            : <SettingSummary bodies={cityBodies} />}
                                                    </TableCell>
                                                </ExpandableTableRow>
                                            );
                                        })}
                                    </TableBody>
                                </Table>
                            </CardContent>
                        </Card>
                    )}
                </AdminSection>
            ))}

            {change && (
                <NotificationSettingDialog
                    change={change}
                    onClose={() => setChange(null)}
                    onDone={() => finishChange(change)}
                    onStale={dropStaleChange}
                />
            )}
        </div>
    );
}
