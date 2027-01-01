import { MEDIA_FAILURE_RESPONSE_PREFIX } from "@/lib/tasks/taskResponse";
import React, { useEffect, useRef, useState } from "react";
import { TaskStatus } from "@prisma/client";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { CheckCircle2, CircleStop, Loader2, Ban, Trash2, XCircle, HelpCircle, ChevronDown, ChevronUp, Code, RefreshCw } from "lucide-react";
import { Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { RelativeTime } from "@/components/RelativeTime";
import { motion, AnimatePresence } from "framer-motion";
import { cancelTask, processTaskResponse } from "@/lib/actions/tasks";
import { CANCELLING_STAGE, isTaskDeletable, isTaskRunning } from "@/lib/tasks/resultStage";
import { deleteLetsCronRestart, isTaskFinished } from "@/lib/tasks/types";
import { toast } from "@/hooks/use-toast";
import { CancelTaskDialog } from "./CancelTaskDialog";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { useTranslations } from "next-intl";
import { JsonMetadataDialog } from "@/components/ui/json-metadata-dialog";

interface TaskStatusComponentProps {
    task: TaskStatus
    /** Absent for a reader who may not delete. The cancel of a running task asks for the same right. */
    onDelete?: (taskId: string) => void
    showMeetingInfo?: boolean
}

/**
 * Whether a task whose card is gone ended, and not as cancelled. The card also
 * goes when the admin leaves the page, and the list does not say which it was.
 */
async function endedWithoutCancel({ id, cityId, councilMeetingId }: TaskStatus): Promise<boolean> {
    try {
        const response = await fetch(`/api/cities/${cityId}/meetings/${councilMeetingId}/taskStatuses/${id}`, { cache: 'no-store' });
        // Only an ended task can be deleted.
        if (response.status === 404) return true;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const { status }: Pick<TaskStatus, 'status'> = await response.json();
        return isTaskFinished(status) && status !== 'cancelled';
    } catch (error) {
        console.error(`Error reading the end of task ${id}:`, error);
        return false;
    }
}

export function TaskStatusComponent({ task, onDelete, showMeetingInfo }: TaskStatusComponentProps) {
    const t = useTranslations('admin.taskStatus.reprocessDialog');
    const tStatus = useTranslations('admin.taskStatus');
    const [isExpanded, setIsExpanded] = useState(false);
    const [showReprocessDialog, setShowReprocessDialog] = useState(false);
    const [showDeleteDialog, setShowDeleteDialog] = useState(false);
    const [showCancelDialog, setShowCancelDialog] = useState(false);
    const [isRequestingCancel, setIsRequestingCancel] = useState(false);
    const [cancelError, setCancelError] = useState<string | null>(null);
    // Covers the time until the next poll of the list brings the stored stage.
    const [cancelRequested, setCancelRequested] = useState(false);
    const [showJsonDialog, setShowJsonDialog] = useState(false);
    const [isReprocessing, setIsReprocessing] = useState(false);
    const [reprocessError, setReprocessError] = useState<string | null>(null);
    const [reprocessSuccess, setReprocessSuccess] = useState(false);

    const isRunning = isTaskRunning(task);
    const isCancelling = isRunning && (cancelRequested || task.stage === CANCELLING_STAGE);
    const step = task.status === 'pending' && !isCancelling ? task.stage : null;
    // 0 also means that the step has no count: an empty bar would read as a stuck task.
    // While the app writes the result, the stored percent is that of the step before.
    const stepPercent = step && isRunning ? Math.round(task.percentComplete ?? 0) : 0;

    const isMounted = useRef(false);
    const onUnmount = useRef<(() => void) | null>(null);

    // A toast, because the card can leave the list together with the task.
    const tellEnded = () => toast({ title: tStatus('endedBeforeCancel') });
    const tellIfEnded = async () => {
        if (await endedWithoutCancel(task)) tellEnded();
    };

    // While a cancel request is open, its answer decides what to tell.
    useEffect(() => {
        if (!showCancelDialog || isRequestingCancel || (isRunning && !isCancelling)) return;
        setShowCancelDialog(false);
        if (!isRunning && task.status !== 'cancelled') tellEnded();
    });

    useEffect(() => {
        onUnmount.current = showCancelDialog && !isRequestingCancel ? tellIfEnded : null;
    });

    useEffect(() => {
        isMounted.current = true;
        return () => {
            isMounted.current = false;
            onUnmount.current?.();
        };
    }, []);

    const requestCancel = async () => {
        setIsRequestingCancel(true);
        setCancelError(null);
        try {
            const outcome = await cancelTask(task.id);
            if (outcome === 'starting' || outcome === 'unavailable') {
                setCancelError(tStatus(`cancelErrors.${outcome}`));
                if (!isMounted.current) await tellIfEnded();
                return;
            }
            if (outcome === 'notRunning') tellEnded();
            setCancelRequested(outcome !== 'notRunning');
            setShowCancelDialog(false);
        } catch (error) {
            console.error('Error cancelling task:', error);
            setCancelError(tStatus('cancelErrors.unavailable'));
            if (!isMounted.current) await tellIfEnded();
        } finally {
            setIsRequestingCancel(false);
        }
    };

    const handleReprocess = async (force: boolean) => {
        setIsReprocessing(true);
        setReprocessError(null);
        setReprocessSuccess(false);

        try {
            await processTaskResponse(task.type, task.id, { force });
            setReprocessSuccess(true);
        } catch (error) {
            setReprocessError(error instanceof Error ? error.message : t('feedback.error'));
        } finally {
            setIsReprocessing(false);
        }
    };

    const onReprocessClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        setShowReprocessDialog(true);
        setReprocessError(null);
        setReprocessSuccess(false);
    };

    const isTranscribeTask = task.type === 'transcribe';
    // Stored source failures are canonical envelopes; do not parse whole transcripts for a button.
    const hasResult = task.responseBody !== null && !task.responseBody.startsWith(MEDIA_FAILURE_RESPONSE_PREFIX);

    const getStatusColor = (status: TaskStatus['status']) => {
        switch (status) {
            case 'pending': return 'text-yellow-500'
            case 'succeeded': return 'text-green-500'
            case 'failed': return 'text-red-500'
            default: return 'text-gray-500'
        }
    }

    const StatusIcon = () => {
        switch (task.status) {
            case 'pending':
                return <Loader2 className={`h-3 w-3 animate-spin ${isCancelling ? 'text-gray-500' : getStatusColor(task.status)}`} />
            case 'succeeded':
                return <CheckCircle2 className={`h-3 w-3 ${getStatusColor(task.status)}`} />
            case 'failed':
                return <XCircle className={`h-3 w-3 ${getStatusColor(task.status)}`} />
            case 'cancelled':
                return <Ban className={`h-3 w-3 ${getStatusColor(task.status)}`} />
            default:
                return <HelpCircle className={`h-3 w-3 ${getStatusColor(task.status)}`} />
        }
    }

    const parseJson = (str: string | null) => {
        if (!str) return null;
        try { return JSON.parse(str); } catch { return str; }
    };

    return (
        <>
        <Card className="mb-2 cursor-pointer" onClick={() => setIsExpanded(!isExpanded)}>
            <CardContent className="p-2 flex flex-col">
                <div className="flex items-center justify-between gap-4">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1">
                        <StatusIcon />
                        <Badge variant="outline" className="text-xs font-normal">
                            {task.type}
                        </Badge>
                        {task.status === 'succeeded' && task.version !== null && (
                            <span className="text-xs text-muted-foreground font-mono">v{task.version}</span>
                        )}
                        {showMeetingInfo && (
                            <a
                                href={`/${task.cityId}/${task.councilMeetingId}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-mono text-xs underline-offset-2 hover:underline"
                                onClick={(e) => e.stopPropagation()}
                            >
                                {task.cityId}/{task.councilMeetingId}
                            </a>
                        )}
                        {!step && <span className="text-xs font-medium">{tStatus(isCancelling ? 'cancelling' : task.status)}</span>}
                        {step && !isExpanded && <span className="min-w-0 flex-1 basis-32 truncate text-xs">{step}</span>}
                    </div>
                    <div className="flex shrink-0 items-center space-x-4">
                        <div className="flex items-center space-x-1">
                            <Clock className="h-3 w-3 text-muted-foreground" />
                            <span className={`text-xs text-muted-foreground ${step ? 'max-w-20 sm:max-w-none' : ''}`}><RelativeTime date={task.updatedAt} /></span>
                        </div>
                        {onDelete && isTaskDeletable(task) && <Button
                            variant="ghost"
                            size="sm"
                            className="h-5 w-5 p-0"
                            aria-label={tStatus('deleteDialog.confirm')}
                            title={tStatus('deleteDialog.confirm')}
                            onClick={(e) => {
                                e.stopPropagation();
                                setShowDeleteDialog(true);
                            }}
                        >
                            <Trash2 className="h-3 w-3" />
                        </Button>}
                        {onDelete && isRunning && !isCancelling && <Button
                            variant="ghost"
                            size="sm"
                            className="h-5 w-5 p-0"
                            aria-label={tStatus('cancelTask')}
                            title={tStatus('cancelTask')}
                            onClick={(e) => {
                                e.stopPropagation();
                                setCancelError(null);
                                setShowCancelDialog(true);
                            }}
                        >
                            <CircleStop className="h-3 w-3" />
                        </Button>}
                        <button
                            type="button"
                            aria-expanded={isExpanded}
                            aria-label={tStatus('details')}
                            className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                            {isExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                        </button>
                    </div>
                </div>
                <AnimatePresence>
                    {isExpanded && (
                        <motion.div
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: "auto" }}
                            exit={{ opacity: 0, height: 0 }}
                            transition={{ duration: 0.3 }}
                            className="mt-2 text-xs text-muted-foreground"
                        >
                            {step && (
                                <div className="space-y-2 pl-7">
                                    <p className="break-words text-foreground">{step}</p>
                                    {stepPercent > 0 && (
                                        <div className="flex items-center gap-3">
                                            <Progress value={stepPercent} className="h-1.5" aria-hidden />
                                            <span className="tabular-nums">{stepPercent}%</span>
                                        </div>
                                    )}
                                </div>
                            )}
                            {isCancelling && (
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div>
                                        <p>{tStatus('cancellingInfo')}</p>
                                        {cancelError && !showCancelDialog && <p role="alert" className="text-destructive">{cancelError}</p>}
                                    </div>
                                    {/* The task server can restart and lose the task: a second request finds that out and ends it. */}
                                    {onDelete && <Button
                                        variant="ghost"
                                        size="sm"
                                        className="h-7 px-2 text-xs"
                                        disabled={isRequestingCancel}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            requestCancel();
                                        }}
                                    >
                                        <RefreshCw className={`mr-1 h-3 w-3 ${isRequestingCancel ? 'animate-spin' : ''}`} />
                                        {tStatus('checkCancel')}
                                    </Button>}
                                </div>
                            )}
                            {task.status === 'failed' && (
                                <div className="flex items-center justify-between">
                                    <code className="font-mono truncate block max-w-[300px]">
                                        {task.failureReason ?? tStatus('unknownError')}
                                    </code>
                                    <div className="flex space-x-1">
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            className="h-5 w-5 p-0"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setShowJsonDialog(true);
                                            }}
                                        >
                                            <Code className="h-3 w-3" />
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            className="h-5 w-5 p-0"
                                            onClick={onReprocessClick}
                                            disabled={!hasResult}
                                        >
                                            <RefreshCw className="h-3 w-3" />
                                        </Button>
                                    </div>
                                </div>
                            )}
                            {task.status === 'succeeded' && hasResult && (
                                <div className="flex items-center justify-between">
                                    <code className="font-mono truncate block max-w-[300px]">
                                        {task.responseBody}
                                    </code>
                                    <div className="flex space-x-1">
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            className="h-5 w-5 p-0"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setShowJsonDialog(true);
                                            }}
                                        >
                                            <Code className="h-3 w-3" />
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            className="h-5 w-5 p-0"
                                            onClick={onReprocessClick}
                                        >
                                            <RefreshCw className="h-3 w-3" />
                                        </Button>
                                    </div>
                                </div>
                            )}
                        </motion.div>
                    )}
                </AnimatePresence>
            </CardContent>
            <Dialog open={showReprocessDialog} onOpenChange={setShowReprocessDialog}>
                <DialogContent onClick={(e: React.MouseEvent) => e.stopPropagation()}>
                    <DialogHeader>
                        <DialogTitle>{t('title', { taskType: task.type })}</DialogTitle>
                        <DialogDescription>
                            <div className="space-y-3">
                                <div className="text-sm text-muted-foreground bg-muted/50 p-3 rounded-md">
                                    {t('explanation')}
                                </div>
                                {isTranscribeTask ? (
                                    <div>
                                        <p>{t('transcribe.description')}</p>
                                        <p className="mt-2 text-orange-600 font-medium">
                                            {t('transcribe.warning')}
                                        </p>
                                    </div>
                                ) : (
                                    <div>
                                        <p>{t('default.description')}</p>
                                        <p className="mt-2 text-muted-foreground">
                                            {t('default.info')}
                                        </p>
                                    </div>
                                )}
                            </div>
                        </DialogDescription>
                    </DialogHeader>

                    {reprocessSuccess && (
                        <div className="flex items-center gap-2 text-green-600">
                            <CheckCircle2 className="h-4 w-4" />
                            <span>{t('feedback.success')}</span>
                        </div>
                    )}

                    {reprocessError && (
                        <div className="flex items-center gap-2 text-red-600">
                            <XCircle className="h-4 w-4" />
                            <span className="text-sm">{reprocessError}</span>
                        </div>
                    )}

                    <DialogFooter className="flex flex-wrap gap-2 sm:justify-end">
                        <Button 
                            variant="outline" 
                            onClick={() => setShowReprocessDialog(false)}
                            disabled={isReprocessing}
                            className="w-full sm:w-auto"
                        >
                            {t('buttons.cancel')}
                        </Button>
                        
                        {isTranscribeTask ? (
                            <Button
                                variant="destructive"
                                onClick={() => handleReprocess(true)}
                                disabled={isReprocessing || reprocessSuccess}
                                className="w-full sm:w-auto whitespace-normal text-center"
                            >
                                {isReprocessing ? (
                                    <>
                                        <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                                        {t('buttons.processing')}
                                    </>
                                ) : reprocessSuccess ? (
                                    <>
                                        <CheckCircle2 className="h-4 w-4 mr-2" />
                                        {t('buttons.done')}
                                    </>
                                ) : (
                                    t('buttons.deleteAndReprocess')
                                )}
                            </Button>
                        ) : (
                            <Button
                                onClick={() => handleReprocess(false)}
                                disabled={isReprocessing || reprocessSuccess}
                                className="w-full sm:w-auto whitespace-normal text-center"
                            >
                                {isReprocessing ? (
                                    <>
                                        <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                                        {t('buttons.reprocessing')}
                                    </>
                                ) : reprocessSuccess ? (
                                    <>
                                        <CheckCircle2 className="h-4 w-4 mr-2" />
                                        {t('buttons.done')}
                                    </>
                                ) : (
                                    t('buttons.reprocess')
                                )}
                            </Button>
                        )}
                    </DialogFooter>
                </DialogContent>
            </Dialog>
            <JsonMetadataDialog
                open={showJsonDialog}
                onOpenChange={setShowJsonDialog}
                title={`${task.type} — ${task.status}`}
                views={[
                    { label: 'Request', data: parseJson(task.requestBody) },
                    { label: 'Response', data: parseJson(task.responseBody) },
                    ...(task.failureReason
                        ? [{ label: 'Failure Reason', data: task.failureReason }]
                        : []),
                ]}
                metadata={[
                    { label: 'Task ID', value: task.id },
                ]}
            />
            <Dialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
                <DialogContent onClick={(e: React.MouseEvent) => e.stopPropagation()}>
                    <DialogHeader>
                        <DialogTitle>{tStatus('deleteDialog.title')}</DialogTitle>
                        <DialogDescription className="space-y-2">
                            <p>{tStatus('deleteDialog.description')}</p>
                            {deleteLetsCronRestart(task) && <p>{tStatus('deleteDialog.transcriptionCanRestart')}</p>}
                            <p className="text-muted-foreground">{tStatus('deleteDialog.warning')}</p>
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="flex flex-wrap gap-2 sm:justify-end">
                        <Button
                            variant="outline"
                            onClick={(e) => {
                                e.stopPropagation();
                                setShowDeleteDialog(false);
                            }}
                        >
                            {tStatus('deleteDialog.cancel')}
                        </Button>
                        <Button
                            variant="destructive"
                            onClick={(e) => {
                                e.stopPropagation();
                                onDelete?.(task.id);
                                setShowDeleteDialog(false);
                            }}
                        >
                            {tStatus('deleteDialog.confirm')}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </Card>
        {/* Outside the card: a click in it, or on its backdrop, would toggle the card. */}
        <CancelTaskDialog
            task={task}
            open={showCancelDialog && isRunning && !isCancelling}
            onOpenChange={setShowCancelDialog}
            onConfirm={requestCancel}
            busy={isRequestingCancel}
            error={cancelError}
        />
        </>
    )
}
