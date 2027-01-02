"use client";

import { useState } from "react";
import type { NotificationBehavior } from "@prisma/client";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import type { NotificationConfigBody } from "@/lib/db/types";
import { changeNotificationSetting, LEAVES_DISABLED_NOTE, notificationSettingLabel } from "./notificationSettings";

export type BodyOfCity = NotificationConfigBody & { cityId: string; cityName: string };

/** A change of setting that waits for the person to confirm it. */
export interface SettingChange {
    target: NotificationBehavior;
    /** The bodies that the person picked. Those already on the target are left out of the write. */
    bodies: BodyOfCity[];
}

export const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * Confirms a change of the notification setting of one body or of many.
 * A change to Disabled is one confirmation. A change to another setting lists
 * each body that it moves, so that the person can keep a body as it is, and
 * says what Notis does for a body that leaves Disabled.
 */
export function NotificationSettingDialog({ change, onClose, onDone, onStale }: {
    change: SettingChange;
    onClose: () => void;
    onDone: () => void;
    /** The write found that a body of the change no longer exists. */
    onStale: () => void;
}) {
    const { target } = change;
    const label = notificationSettingLabel(target);
    const toChange = change.bodies.filter(body => body.notificationBehavior !== target);
    const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
    const [saving, setSaving] = useState(false);
    const { toast } = useToast();

    const disables = target === 'NOTIFICATIONS_DISABLED';
    // One body that changes needs no list: there is no other body to keep.
    const single = toChange.length === 1 && change.bodies.length === 1 ? toChange[0] : null;
    const chosen = toChange.filter(body => !kept.has(body.id));
    const leavingDisabled = chosen.filter(body => body.notificationBehavior === 'NOTIFICATIONS_DISABLED').length;
    const cityCount = new Set(chosen.map(body => body.cityId)).size;

    const toggleKept = (bodyId: string) => {
        const next = new Set(kept);
        if (next.has(bodyId)) next.delete(bodyId);
        else next.add(bodyId);
        setKept(next);
    };

    const confirm = async () => {
        setSaving(true);
        const write = await changeNotificationSetting(chosen.map(body => body.id), target);
        setSaving(false);
        if (!write.ok) {
            toast({ title: "Notification setting not changed", description: write.message, variant: "destructive" });
            // The bodies of this dialog are out of date, so a second try would fail the same way.
            if (write.gone) onStale();
            return;
        }
        toast({ title: "Notification setting changed", description: `${plural(write.updated, "body is", "bodies are")} now on ${label}.` });
        onDone();
    };

    return (
        <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
            <DialogContent className="max-w-xl">
                <DialogHeader>
                    <DialogTitle>{disables ? "Disable notifications" : `Set to ${label}`}</DialogTitle>
                    <DialogDescription>
                        {toChange.length === 0
                            ? `Every selected body is already on ${label}.`
                            : disables
                                ? `${plural(chosen.length, "body", "bodies")} in ${plural(cityCount, "city", "cities")} ${chosen.length === 1 ? "stops" : "stop"} sending. No email and no WhatsApp message goes out for the meetings of ${chosen.length === 1 ? "this body" : "these bodies"}.`
                                : single
                                    ? `${single.name} (${single.cityName}) moves from ${notificationSettingLabel(single.notificationBehavior)} to ${label}.`
                                    : `These bodies are not on ${label} now. Untick a body to keep its setting.`}
                    </DialogDescription>
                </DialogHeader>

                {disables && toChange.length > 0 && (
                    <p className="text-sm text-muted-foreground">
                        This does not recall what is already in a queue. A pending email stays in Deliveries, and a
                        message that Notis has already queued still goes out.
                    </p>
                )}

                {!disables && !single && toChange.length > 0 && (
                    <ul className="max-h-72 space-y-1 overflow-y-auto rounded-md border p-2" aria-label="Bodies to change">
                        {toChange.map(body => (
                            <li key={body.id} className="flex items-center gap-3 rounded px-2 py-1.5 text-sm">
                                <Checkbox
                                    id={`change-${body.id}`}
                                    checked={!kept.has(body.id)}
                                    onCheckedChange={() => toggleKept(body.id)}
                                    disabled={saving}
                                />
                                <label htmlFor={`change-${body.id}`} className="min-w-0 flex-1 cursor-pointer">
                                    <span className="text-muted-foreground">{body.cityName} · </span>
                                    {body.name}
                                </label>
                                <span className="whitespace-nowrap text-xs text-muted-foreground">
                                    {notificationSettingLabel(body.notificationBehavior)}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}

                {leavingDisabled > 0 && (
                    <Alert variant="warning">
                        <AlertTriangle className="h-4 w-4" />
                        <AlertDescription>
                            {chosen.length === 1
                                ? "This body is Disabled now."
                                : `${leavingDisabled} of the ${chosen.length} bodies ${leavingDisabled === 1 ? "is" : "are"} Disabled now.`}
                            {" "}{LEAVES_DISABLED_NOTE}
                        </AlertDescription>
                    </Alert>
                )}

                <DialogFooter>
                    <Button variant="outline" onClick={onClose} disabled={saving}>{toChange.length === 0 ? "Close" : "Cancel"}</Button>
                    {toChange.length > 0 && (
                        <Button
                            variant={disables ? "destructive" : "default"}
                            onClick={confirm}
                            disabled={saving || chosen.length === 0}
                        >
                            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                            {disables ? `Disable ${plural(chosen.length, "body", "bodies")}` : `Set ${plural(chosen.length, "body", "bodies")} to ${label}`}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
