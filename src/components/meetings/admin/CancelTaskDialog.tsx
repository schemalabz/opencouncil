import React, { useEffect, useId, useState } from "react";
import type { TaskStatus } from "@prisma/client";
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { RelativeTime } from "@/components/RelativeTime";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { cronRestartsCancelled } from "@/lib/tasks/types";

interface CancelTaskDialogProps {
    task: TaskStatus;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onConfirm: () => void;
    busy: boolean;
    error: string | null;
}

/**
 * A cancel is rare and throws away paid work, so the reader types the task's
 * type first. The way out says what it does: "Cancel" would mean both.
 */
export function CancelTaskDialog({ task, open, onOpenChange, onConfirm, busy, error }: CancelTaskDialogProps) {
    const t = useTranslations("admin.taskStatus.cancelDialog");
    const inputId = useId();
    const [typed, setTyped] = useState("");
    // 0 also means that the step has no count.
    const percent = Math.round(task.percentComplete ?? 0);
    const confirmed = typed.trim().toLowerCase() === task.type.toLowerCase();

    useEffect(() => {
        if (!open) setTyped("");
    }, [open]);

    return (
        <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
            <DialogContent className="sm:max-w-md">
                <form
                    className="grid gap-4 text-left"
                    onSubmit={(e) => {
                        e.preventDefault();
                        if (confirmed && !busy) onConfirm();
                    }}
                >
                    <DialogHeader className="text-left">
                        <DialogTitle>{t("title")}</DialogTitle>
                        <DialogDescription>
                            {t("description")}{" "}
                            {cronRestartsCancelled(task.type) ? t("restartedBySchedule") : t("notRestarted")}
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-1 rounded-md bg-muted px-3 py-2 text-sm">
                        <p className="font-medium">{task.type}</p>
                        <p className="break-words font-mono text-xs text-muted-foreground">
                            {task.cityId}/{task.councilMeetingId}
                        </p>
                        <p className="break-words text-xs text-muted-foreground">
                            {t("started")} <RelativeTime date={task.createdAt} />
                            {task.stage && <> · {task.stage}</>}
                            {percent > 0 && <> · {percent}%</>}
                        </p>
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor={inputId} className="font-normal">
                            {t.rich("typeToConfirm", {
                                taskType: task.type,
                                strong: (chunks) => <strong className="font-mono font-semibold">{chunks}</strong>,
                            })}
                        </Label>
                        <Input
                            id={inputId}
                            value={typed}
                            onChange={(e) => setTyped(e.target.value)}
                            disabled={busy}
                            autoComplete="off"
                            autoCapitalize="none"
                            spellCheck={false}
                        />
                    </div>
                    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                    <DialogFooter className="gap-2 sm:space-x-0">
                        <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
                            {t("keepRunning")}
                        </Button>
                        <Button type="submit" variant="destructive" disabled={!confirmed || busy}>
                            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                            {t("confirm")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
