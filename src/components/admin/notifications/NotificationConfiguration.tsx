"use client";

import { Fragment, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { CityStatus, NotificationBehavior } from "@prisma/client";
import { CheckCircle, Send, XCircle } from "lucide-react";
import { AdminEmpty, AdminSection, CITY_STATUS_TONE, StatusDot } from "@/components/admin/AdminPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TripleToggle, type TripleToggleOption } from "@/components/ui/triple-toggle";
import { useToast } from "@/hooks/use-toast";
import { isCustomer } from "@/lib/cityStatus";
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

const bodyIdsOf = (cities: NotificationConfigCity[]) => cities.flatMap(city => city.administrativeBodies.map(body => body.id));
const bodiesOf = (city: NotificationConfigCity): BodyOfCity[] =>
    city.administrativeBodies.map(body => ({ ...body, cityId: city.id, cityName: city.name }));

/**
 * The setting of one body. A change is written at once, except a change that
 * leaves Disabled: the person confirms that one first.
 */
function BodySetting({ body, onConfirm }: { body: BodyOfCity; onConfirm: (change: SettingChange) => void }) {
    const router = useRouter();
    const { toast } = useToast();
    // The transition holds the write and the refresh of the list. The toggle
    // stays locked until it shows the stored setting, so a second click
    // cannot start from an old value and miss the confirmation below.
    const [saving, startSaving] = useTransition();

    const change = (target: NotificationBehavior) => {
        if (target === body.notificationBehavior) return;
        // A body that leaves Disabled lets Notis send news, so the person confirms it first.
        if (body.notificationBehavior === "NOTIFICATIONS_DISABLED") {
            onConfirm({ target, bodies: [body] });
            return;
        }
        startSaving(async () => {
            const write = await changeNotificationSetting([body.id], target);
            toast(write.ok
                ? { title: "Notification setting changed", description: `${body.name} (${body.cityName}) is now on ${notificationSettingLabel(target)}.` }
                : { title: "Notification setting not changed", description: write.message, variant: "destructive" });
            // After a failed write also: the list can be out of date. React
            // drops the transition after an await, so the refresh starts it again.
            startSaving(() => router.refresh());
        });
    };

    return (
        <div role="group" aria-label={`Notification setting of ${body.name} of ${body.cityName}`}>
            <TripleToggle value={body.notificationBehavior} onChange={change} options={TOGGLE_OPTIONS} disabled={saving} />
        </div>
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
    const [showOthers, setShowOthers] = useState(false);
    const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
    const [change, setChange] = useState<SettingChange | null>(null);

    const sorted = useMemo(
        () => [...cities].sort((a, b) => STATUS[a.status].rank - STATUS[b.status].rank || compareNames(a.name, b.name)),
        [cities],
    );
    const supported = useMemo(() => sorted.filter(city => isCustomer(city.status)), [sorted]);
    const visible = showOthers ? sorted : supported;
    const visibleBodyIds = useMemo(() => bodyIdsOf(visible), [visible]);
    const selectedBodies = visible.flatMap(city => bodiesOf(city).filter(body => selected.has(body.id)));

    const toggleOthers = (show: boolean) => {
        setShowOthers(show);
        // Without this, a hidden body shows as selected again when the other cities come back.
        if (!show) {
            const stillShown = new Set(bodyIdsOf(supported));
            setSelected(new Set([...selected].filter(id => stillShown.has(id))));
        }
    };

    const finishChange = (done: SettingChange) => {
        const changed = new Set(done.bodies.map(body => body.id));
        setChange(null);
        // A change of one body from its row leaves the other selected bodies selected.
        setSelected(new Set([...selected].filter(id => !changed.has(id))));
        router.refresh();
    };

    const dropStaleChange = () => {
        setChange(null);
        router.refresh();
    };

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
                        disabled={selectedBodies.length === 0}
                        onClick={() => setChange({ target: "NOTIFICATIONS_DISABLED", bodies: selectedBodies })}
                    >
                        <XCircle className="mr-2 h-4 w-4" />
                        Disable notifications
                    </Button>
                    <Button
                        size="sm"
                        disabled={selectedBodies.length === 0}
                        onClick={() => setChange({ target: "NOTIFICATIONS_AUTO", bodies: selectedBodies })}
                    >
                        <Send className="mr-2 h-4 w-4" />
                        Set to Automatic
                    </Button>
                </div>
                <div className="flex items-center gap-2">
                    <Switch id="show-other-cities" checked={showOthers} onCheckedChange={toggleOthers} />
                    <Label htmlFor="show-other-cities" className="text-sm font-normal">Show other cities</Label>
                </div>
            </div>

            {groups.map(group => (
                <AdminSection
                    key={group.title}
                    title={group.title}
                    description={group.description}
                    aside={<span className="whitespace-nowrap text-sm tabular-nums text-muted-foreground">{plural(group.cities.length, "city", "cities")}</span>}
                >
                    {group.cities.length === 0 ? (
                        <AdminEmpty>{group.empty}</AdminEmpty>
                    ) : (
                        <Card>
                            <CardContent className="p-0">
                                <Table aria-label={`Cities with ${group.title.toLowerCase()}`}>
                                    <TableHeader>
                                        <TableRow>
                                            <TableHead className="w-12"></TableHead>
                                            <TableHead>City and body</TableHead>
                                            <TableHead className="w-20 text-right">Email</TableHead>
                                            <TableHead className="w-20 text-right">Phone</TableHead>
                                            <TableHead className="w-[21.5rem]">Setting</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {group.cities.map(city => {
                                            const cityBodyIds = city.administrativeBodies.map(body => body.id);
                                            return (
                                                <Fragment key={city.id}>
                                                    <TableRow className="bg-muted/40 hover:bg-muted/40">
                                                        <TableCell>
                                                            <Checkbox
                                                                checked={headerCheckState(cityBodyIds, selected)}
                                                                onCheckedChange={() => setSelected(toggleAll(cityBodyIds, selected))}
                                                                disabled={cityBodyIds.length === 0}
                                                                aria-label={`Select all bodies of ${city.name}`}
                                                            />
                                                        </TableCell>
                                                        <TableCell>
                                                            <span className="font-medium">{city.name}</span>
                                                            {showOthers && (
                                                                <StatusDot tone={CITY_STATUS_TONE[city.status]} className="ml-3 text-muted-foreground">
                                                                    {STATUS[city.status].label}
                                                                </StatusDot>
                                                            )}
                                                        </TableCell>
                                                        <TableCell className="text-right tabular-nums">
                                                            {city._count.notificationPreferences}
                                                        </TableCell>
                                                        <TableCell className="text-right tabular-nums">
                                                            {phoneSubscribersByCity === null ? "—" : phoneSubscribersByCity[city.id] ?? 0}
                                                        </TableCell>
                                                        <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                                                            {cityBodyIds.length === 0 && "No bodies"}
                                                        </TableCell>
                                                    </TableRow>
                                                    {bodiesOf(city).map(body => (
                                                        <TableRow key={body.id}>
                                                            <TableCell className="py-2">
                                                                <Checkbox
                                                                    checked={selected.has(body.id)}
                                                                    onCheckedChange={() => setSelected(toggleAll([body.id], selected))}
                                                                    aria-label={`Select ${body.name} of ${city.name}`}
                                                                />
                                                            </TableCell>
                                                            <TableCell colSpan={3} className="py-2">
                                                                <div className="pl-5">
                                                                    {body.name}
                                                                    {isSecondaryBody(body) && <Badge variant="outline" className="ml-2">followers only</Badge>}
                                                                </div>
                                                            </TableCell>
                                                            <TableCell className="py-2">
                                                                <BodySetting body={body} onConfirm={setChange} />
                                                            </TableCell>
                                                        </TableRow>
                                                    ))}
                                                </Fragment>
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
