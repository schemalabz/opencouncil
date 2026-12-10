"use client"
import React from 'react';
import { Slider } from '@/components/ui/slider';
import { useTranscriptOptions } from '@/components/meetings/options/OptionsContext';
import type { NotificationBehavior, TaskStatus } from '@prisma/client';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { requestTranscribe, requestSummarize, requestFixTranscript, requestProcessAgenda } from '@/lib/actions/tasks';
import TaskList from './TaskList';
import { getTasksForMeeting } from '@/lib/db/tasks';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { toggleMeetingRelease } from '@/lib/actions/meetings';
import { useCouncilMeetingData } from '../CouncilMeetingDataContext';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import AddMeetingForm from '@/components/meetings/AddMeetingForm';
import { Pencil, Bell } from 'lucide-react';
import { Link } from '@/i18n/routing';
import { LinkOrDrop } from '@/components/ui/link-or-drop';
import { MeetingExportButtons } from '../MeetingExportButtons';
import { CreateNotificationModal } from './CreateNotificationModal';
import { ReleaseMeetingDialog } from './ReleaseMeetingDialog';
import { useTranslations } from 'next-intl';
import MeetingOperator from './MeetingOperator';
import { transcriptionRefusal } from '@/lib/meetingLifecycleRules';
import { notificationOutcome } from '@/lib/notifications/freshness';
import { NotificationOutcomeIcon, NotificationOutcomeNote } from '@/components/notifications/NotificationOutcomeNote';

export default function AdminActions({
    notificationBehavior,
    editableBodyIds,
    cityAdmin,
    realmAdmin,
}: {
    /** The notification setting of the meeting's body, null without a body. The page reads it for an editor; the public meeting does not carry it. */
    notificationBehavior: NotificationBehavior | null;
    /** The bodies a body-level holder may move the meeting to; absent for a holder on the city. */
    editableBodyIds?: string[],
    /** The `admin` right on the city: the cache and the operator. */
    cityAdmin: boolean;
    /** The `admin` right on the city's realm: a send that skips the approval queue. */
    realmAdmin: boolean;
}) {
    const { toast } = useToast();
    const t = useTranslations('admin.adminActions');
    const { meeting, transcript, people, city, subjects } = useCouncilMeetingData();
    // One section per right: the page shows a holder of any of them what they may do.
    const { options: { can, editsAllowed: isAdmin } } = useTranscriptOptions();
    const canRunTasks = can('tasks.run');
    const transcriptionRefused = transcriptionRefusal(meeting) !== null;
    const [isTranscribing, setIsTranscribing] = React.useState(false);
    const [isSummarizing, setIsSummarizing] = React.useState(false);
    const [isProcessingAgenda, setIsProcessingAgenda] = React.useState(false);
    const [mediaUrl, setMediaUrl] = React.useState('');
    const [agendaUrl, setAgendaUrl] = React.useState(meeting.agendaUrl || '');
    const [isPopoverOpen, setIsPopoverOpen] = React.useState(false);
    const [isSummarizePopoverOpen, setIsSummarizePopoverOpen] = React.useState(false);
    const [isAgendaPopoverOpen, setIsAgendaPopoverOpen] = React.useState(false);
    const [taskStatuses, setTaskStatuses] = React.useState<TaskStatus[]>([]);
    const [isLoadingTasks, setIsLoadingTasks] = React.useState(true);
    const [forceTranscribe, setForceTranscribe] = React.useState(false);
    const [fastTranscribe, setFastTranscribe] = React.useState(false);
    const [topics, setTopics] = React.useState(['']);
    const [additionalInstructions, setAdditionalInstructions] = React.useState('');
    const [isReleased, setIsReleased] = React.useState(meeting.released);
    const [forceAgenda, setForceAgenda] = React.useState(false);
    const [forceSummarize, setForceSummarize] = React.useState(false);
    const [isNotificationModalOpen, setIsNotificationModalOpen] = React.useState(false);
    const [isReleaseDialogOpen, setIsReleaseDialogOpen] = React.useState(false);
    const [notificationType, setNotificationType] = React.useState<'beforeMeeting' | 'afterMeeting'>('beforeMeeting');
    React.useEffect(() => {
        setMediaUrl(meeting.youtubeUrl || '');
    }, [meeting.youtubeUrl]);

    // What each task would do with email if it succeeded now: the rule the task callback acts on.
    const notificationFacts = {
        released: isReleased, dateTime: meeting.dateTime, scheduleStatus: meeting.scheduleStatus, notificationBehavior,
        bodyTier: meeting.administrativeBody?.tier, supportsNotifications: city.supportsNotifications,
    };
    const now = new Date();
    const agendaNotifications = notificationOutcome(notificationFacts, 'processAgenda', now, now);
    const summaryNotifications = notificationOutcome(notificationFacts, 'summarize', now, now);
    const fetchTaskStatuses = React.useCallback(async () => {
        try {
            const tasks = await getTasksForMeeting(meeting.cityId, meeting.id);
            setTaskStatuses(tasks);
        } catch (error) {
            console.error('Error fetching task statuses:', error);
            toast({
                title: t('toasts.errorFetchingTaskStatuses.title'),
                description: error instanceof Error ? error.message : t('toasts.unknownError'),
                variant: 'destructive'
            });
        } finally {
            setIsLoadingTasks(false);
        }
    }, [meeting.cityId, meeting.id, toast, t]);

    React.useEffect(() => {
        if (!canRunTasks) return;
        fetchTaskStatuses();
        const intervalId = setInterval(fetchTaskStatuses, 3000);
        return () => clearInterval(intervalId);
    }, [fetchTaskStatuses, canRunTasks]);

    const handleTranscribe = async () => {
        setIsTranscribing(true);
        try {
            const result = await requestTranscribe(mediaUrl, meeting.id, meeting.cityId, { force: forceTranscribe, fast: fastTranscribe });
            if (!result.ok) {
                toast({
                    title: t('toasts.errorRequestingTranscription.title'),
                    description: result.message,
                    variant: 'destructive'
                });
                return;
            }
            toast({
                title: t('toasts.transcriptionRequested.title'),
                description: t('toasts.transcriptionRequested.description'),
            });
            setIsPopoverOpen(false);
        } catch (error) {
            console.log('toasting');
            toast({
                title: t('toasts.errorRequestingTranscription.title'),
                description: `${error}`,
                variant: 'destructive'
            });
        } finally {
            setIsTranscribing(false);
        }
    };

    const getMeetingData = () => ({
        city,
        meeting,
        transcript,
        people
    });


    const handleSummarize = async (force: boolean = false) => {
        setIsSummarizing(true);
        try {
            const result = await requestSummarize(meeting.cityId, meeting.id, topics.filter(t => t.trim() !== ''), additionalInstructions, { force });
            if (!result.ok) {
                toast({
                    title: t('toasts.errorRequestingSummarization.title'),
                    description: result.message,
                    variant: 'destructive'
                });
                return;
            }
            toast({
                title: t('toasts.summarizationRequested.title'),
                description: t('toasts.summarizationRequested.description'),
            });
            setIsSummarizePopoverOpen(false);
            setTopics(['']);
            setAdditionalInstructions('');
        } catch (error) {
            console.log('toasting');
            toast({
                title: t('toasts.errorRequestingSummarization.title'),
                description: `${error}`,
                variant: 'destructive'
            });
        } finally {
            setIsSummarizing(false);
        }
    };

    const handleFixTranscript = async () => {
        try {
            await requestFixTranscript(meeting.id, meeting.cityId);
            toast({
                title: t('toasts.fixTranscriptRequested.title'),
                description: t('toasts.fixTranscriptRequested.description'),
            });
        } catch (error) {
            toast({
                title: t('toasts.errorRequestingTranscriptFix.title'),
                description: `${error}`,
                variant: 'destructive'
            });
        }
    };

    const handleDeleteTask = async (taskId: string) => {
        try {
            const response = await fetch(`/api/cities/${meeting.cityId}/meetings/${meeting.id}/taskStatuses/${taskId}`, {
                method: 'DELETE',
            });

            if (!response.ok) {
                const errorData = await response.json();
                throw new Error(errorData.error || 'Failed to delete task');
            }

            toast({
                title: t('toasts.taskDeleted.title'),
                description: t('toasts.taskDeleted.description', { taskId }),
            });

            // Refresh task statuses after deletion
            fetchTaskStatuses();
        } catch (error) {
            console.error('Error deleting task:', error);
            toast({
                title: t('toasts.errorDeletingTask.title'),
                description: error instanceof Error ? error.message : t('toasts.unknownError'),
                variant: 'destructive'
            });
        }
    };

    const handleTopicChange = (index: number, value: string) => {
        const newTopics = [...topics];
        newTopics[index] = value;
        setTopics(newTopics);
    };

    const addTopic = () => {
        setTopics([...topics, '']);
    };

    const handleReleaseToggle = () => {
        // A release tells the subscribers; the dialog says what before it happens. Hiding needs no confirmation.
        if (isReleased) {
            void setRelease(false);
        } else {
            setIsReleaseDialogOpen(true);
        }
    };

    const setRelease = async (released: boolean) => {
        try {
            const result = await toggleMeetingRelease(meeting.cityId, meeting.id, released);
            if (!result.ok) {
                toast({
                    title: t('toasts.errorTogglingRelease.title'),
                    description: result.message,
                    variant: 'destructive'
                });
                return;
            }
            const updatedMeeting = result.meeting;
            setIsReleased(updatedMeeting.released);
            setIsReleaseDialogOpen(false);
            toast({
                title: updatedMeeting.released ? t('toasts.meetingReleased.title') : t('toasts.meetingUnreleased.title'),
                description: updatedMeeting.released ? t('toasts.meetingReleased.description') : t('toasts.meetingUnreleased.description'),
            });
        } catch (error) {
            console.error('Error toggling meeting release:', error);
            toast({
                title: t('toasts.errorTogglingRelease.title'),
                description: error instanceof Error ? error.message : t('toasts.unknownError'),
                variant: 'destructive'
            });
        }
    };

    const handleProcessAgenda = async (force: boolean = false) => {
        setIsProcessingAgenda(true);
        try {
            const result = await requestProcessAgenda(agendaUrl, meeting.id, meeting.cityId, { force });
            if (!result.ok) {
                toast({
                    title: t('toasts.errorProcessingAgenda.title'),
                    description: result.message,
                    variant: 'destructive'
                });
                return;
            }
            toast({
                title: t('toasts.agendaProcessingRequested.title'),
                description: t('toasts.agendaProcessingRequested.description'),
            });
            setIsAgendaPopoverOpen(false);
        } catch (error) {
            toast({
                title: t('toasts.errorProcessingAgenda.title'),
                description: `${error}`,
                variant: 'destructive'
            });
        } finally {
            setIsProcessingAgenda(false);
        }
    };

    const handleCreateNotifications = async (
        type: 'beforeMeeting' | 'afterMeeting',
        subjectImportances: Record<string, { topicImportance: string; proximityImportance: string }>,
        sendImmediately: boolean
    ) => {
        try {
            const response = await fetch(`/api/cities/${meeting.cityId}/meetings/${meeting.id}/notifications`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    type,
                    sendImmediately,
                    subjectImportances
                }),
            });

            if (!response.ok) {
                throw new Error('Failed to create notifications');
            }

            const result = await response.json();

            const immediateText = sendImmediately ? t('toasts.sentImmediately') : t('toasts.pendingApproval');
            toast({
                title: t('toasts.notificationsCreated.title'),
                description: t('toasts.notificationsCreated.description', { 
                    count: result.notificationsCreated, 
                    total: result.subjectsTotal,
                    immediate: immediateText
                }),
            });

            setIsNotificationModalOpen(false);
        } catch (error) {
            toast({
                title: t('toasts.errorCreatingNotifications.title'),
                description: `${error}`,
                variant: 'destructive'
            });
        }
    };

    return (<div>
        {can('meeting.manage') && <div className="mt-6">
            <div className="flex justify-between items-center mb-4">
                <h3 className="text-xl font-semibold">{t('sections.meetingDetails')}</h3>
                <Sheet>
                    <SheetTrigger asChild>
                        <Button variant="outline" size="sm">
                            <Pencil className="h-4 w-4 mr-2" />
                            {t('buttons.editMeeting')}
                        </Button>
                    </SheetTrigger>
                    <SheetContent side="right" className="sm:max-w-2xl overflow-y-auto">
                        <SheetHeader>
                            <SheetTitle>{t('buttons.editMeeting')}</SheetTitle>
                        </SheetHeader>
                        <div className="mt-4 pb-8">
                            <AddMeetingForm
                                cityId={meeting.cityId}
                                realm={city.realm}
                                authorityType={city.authorityType}
                                timezone={city.timezone}
                                meeting={meeting}
                                allowedBodyIds={editableBodyIds}
                                onSuccess={() => {
                                    // Refresh the page to show updated data
                                    window.location.reload();
                                }}
                            />
                        </div>
                    </SheetContent>
                </Sheet>
            </div>
        </div>}

        {canRunTasks && <div className="mt-6">
            <h3 className="text-lg font-semibold">{t('sections.taskStatuses')}</h3>
            <p className="text-sm text-muted-foreground mb-4">{t('sections.taskStatusesSubtitle')}</p>
            <TaskList tasks={taskStatuses} onDelete={isAdmin ? handleDeleteTask : undefined} isLoading={isLoadingTasks} />
        </div>}
        {canRunTasks && <div className="mt-6">
            <h3 className="text-lg font-semibold">{t('sections.requestNewTasks')}</h3>
            <p className="text-sm text-muted-foreground mb-4">{t('sections.requestNewTasksSubtitle')}</p>
            <div className="space-x-4">
                <Popover open={isPopoverOpen} onOpenChange={setIsPopoverOpen}>
                    <PopoverTrigger asChild>
                        {/* The server refuses the task too (requestTranscribeInternal). */}
                        <Button disabled={transcriptionRefused} title={transcriptionRefused ? t('transcribeRefused') : undefined}>
                            {t('buttons.transcribe')}
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-80">
                        <div className="space-y-4">
                            <h4 className="font-medium">{t('forms.enterMediaUrl')}</h4>
                            <LinkOrDrop
                                placeholder={t('forms.mediaUrlPlaceholder')}
                                value={mediaUrl}
                                onChange={(e) => setMediaUrl(e.target.value)}
                                onUrlChange={(url) => setMediaUrl(url)}
                                config={{ cityId: meeting.cityId, identifier: meeting.id, kind: 'recording', councilMeetingId: meeting.id }}
                            />
                            <div className="flex items-center space-x-4">
                                <div className="flex items-center space-x-2">
                                    <Switch
                                        id="force-transcribe"
                                        checked={forceTranscribe}
                                        onCheckedChange={setForceTranscribe}
                                    />
                                    <Label htmlFor="force-transcribe">{t('forms.force')}</Label>
                                </div>
                                <div className="flex items-center space-x-2">
                                    <Switch
                                        id="fast-transcribe"
                                        checked={fastTranscribe}
                                        onCheckedChange={setFastTranscribe}
                                    />
                                    <Label htmlFor="fast-transcribe">{t('forms.fast')}</Label>
                                </div>
                            </div>
                            {forceTranscribe && (
                                <p className="text-xs text-muted-foreground">{t('forms.forceDescription.transcribe')}</p>
                            )}
                            {fastTranscribe && (
                                <p className="text-xs text-muted-foreground">{t('forms.fastDescription')}</p>
                            )}
                            <div className="flex justify-end">
                                <Button onClick={handleTranscribe} disabled={isTranscribing}>
                                    {isTranscribing ? t('buttons.starting') : t('buttons.transcribe')}
                                </Button>
                            </div>
                        </div>
                    </PopoverContent>
                </Popover>
                <Popover open={isAgendaPopoverOpen} onOpenChange={setIsAgendaPopoverOpen}>
                    <PopoverTrigger asChild>
                        <Button>{t('buttons.processAgenda')}</Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-80">
                        <div className="space-y-4">
                            <h4 className="font-medium">{t('forms.enterAgendaUrl')}</h4>
                            <LinkOrDrop
                                placeholder={t('forms.agendaUrlPlaceholder')}
                                value={agendaUrl}
                                onChange={(e) => setAgendaUrl(e.target.value)}
                                onUrlChange={(url) => setAgendaUrl(url)}
                                config={{ cityId: meeting.cityId, identifier: meeting.id, kind: 'agenda', councilMeetingId: meeting.id }}
                            />
                            <div className="flex items-center justify-between space-x-2 w-full">
                                <div className="flex items-center space-x-2">
                                    <Switch
                                        id="force-agenda"
                                        checked={forceAgenda}
                                        onCheckedChange={setForceAgenda}
                                    />
                                    <Label htmlFor="force-agenda">{t('forms.force')}</Label>
                                </div>
                                <Button onClick={() => handleProcessAgenda(forceAgenda)} disabled={isProcessingAgenda}>
                                    {isProcessingAgenda ? t('buttons.starting') : t('buttons.process')}
                                    <NotificationOutcomeIcon outcome={agendaNotifications} className="ml-1.5 h-3 w-3" />
                                </Button>
                            </div>
                            <NotificationOutcomeNote outcome={agendaNotifications} phase="processAgenda" className="text-xs" />
                            {forceAgenda && (
                                <p className="text-xs text-muted-foreground">{t('forms.forceDescription.processAgenda')}</p>
                            )}
                        </div>
                    </PopoverContent>
                </Popover>
                <Popover open={isSummarizePopoverOpen} onOpenChange={setIsSummarizePopoverOpen}>
                    <PopoverTrigger asChild>
                        <Button>{t('buttons.summarize')}</Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-80">
                        <div className="space-y-4">
                            <h4 className="font-medium">{t('forms.enterTopics')}</h4>
                            {topics.map((topic, index) => (
                                <Input
                                    key={index}
                                    type="text"
                                    placeholder={t('forms.topicPlaceholder', { number: index + 1 })}
                                    value={topic}
                                    onChange={(e) => handleTopicChange(index, e.target.value)}
                                />
                            ))}
                            <Input
                                type="text"
                                placeholder={t('forms.additionalInstructions')}
                                value={additionalInstructions}
                                onChange={(e) => setAdditionalInstructions(e.target.value)}
                            />
                            <Button variant="outline" size="sm" onClick={addTopic}>
                                {t('buttons.addTopic')}
                            </Button>
                            <div className="flex items-center justify-between space-x-2 w-full">
                                <div className="flex items-center space-x-2">
                                    <Switch
                                        id="force-summarize"
                                        checked={forceSummarize}
                                        onCheckedChange={setForceSummarize}
                                    />
                                    <Label htmlFor="force-summarize">{t('forms.force')}</Label>
                                </div>
                                <Button onClick={() => handleSummarize(forceSummarize)} disabled={isSummarizing}>
                                    {isSummarizing ? t('buttons.starting') : t('buttons.summarize')}
                                    <NotificationOutcomeIcon outcome={summaryNotifications} className="ml-1.5 h-3 w-3" />
                                </Button>
                            </div>
                            <NotificationOutcomeNote outcome={summaryNotifications} phase="summarize" className="text-xs" />
                            {forceSummarize && (
                                <p className="text-xs text-muted-foreground">{t('forms.forceDescription.summarize')}</p>
                            )}
                        </div>
                    </PopoverContent>
                </Popover>
                <Button onClick={handleFixTranscript}>
                    {t('buttons.fixTranscript')}
                </Button>
            </div>
        </div>}
        {can('meeting.release') && <div className="mt-6">
            <h3 className="text-lg font-semibold">{t('sections.meetingRelease')}</h3>
            <p className="text-sm text-muted-foreground mb-4">{t('sections.meetingReleaseSubtitle')}</p>
            <div className="flex items-center space-x-2">
                <Switch
                    id="release-toggle"
                    // Releasing opens the confirmation dialog; hiding does not.
                    aria-haspopup={isReleased ? undefined : 'dialog'}
                    checked={isReleased}
                    onCheckedChange={handleReleaseToggle}
                />
                <Label htmlFor="release-toggle">{t('forms.released')}</Label>
            </div>
            <ReleaseMeetingDialog
                open={isReleaseDialogOpen}
                onOpenChange={setIsReleaseDialogOpen}
                cityId={meeting.cityId}
                meetingId={meeting.id}
                onConfirm={() => setRelease(true)}
            />
        </div>}

        {can('notification.send') && <div className="mt-6">
            <h3 className="text-lg font-semibold">{t('sections.notifications')}</h3>
            <p className="text-sm text-muted-foreground mb-4">
                {t('sections.notificationsSubtitle')}
            </p>
            <div className="flex gap-2">
                <Button
                    onClick={() => {
                        setNotificationType('beforeMeeting');
                        setIsNotificationModalOpen(true);
                    }}
                >
                    <Bell className="mr-2 h-4 w-4" />
                    {t('buttons.beforeMeeting')}
                </Button>
                <Button
                    variant="outline"
                    onClick={() => {
                        setNotificationType('afterMeeting');
                        setIsNotificationModalOpen(true);
                    }}
                >
                    <Bell className="mr-2 h-4 w-4" />
                    {t('buttons.afterMeeting')}
                </Button>
            </div>

            <CreateNotificationModal
                open={isNotificationModalOpen}
                onOpenChange={setIsNotificationModalOpen}
                subjects={subjects}
                notificationType={notificationType}
                onCreateNotifications={handleCreateNotifications}
                canSendImmediately={realmAdmin}
            />
        </div>}

        {cityAdmin && <div className="mt-6">
            <h3 className="text-lg font-semibold">{t('sections.cacheManagement')}</h3>
            <p className="text-sm text-muted-foreground mb-4">{t('sections.cacheManagementSubtitle')}</p>
            <div className="flex space-x-3">
                <Button
                    onClick={async () => {
                        try {
                            const response = await fetch(`/api/cities/${meeting.cityId}/meetings/${meeting.id}/revalidate`, {
                                method: 'POST',
                            });
                            if (response.ok) {
                                toast({
                                    title: t('toasts.meetingCacheInvalidated.title'),
                                    description: t('toasts.meetingCacheInvalidated.description'),
                                });
                            } else {
                                throw new Error(t('toasts.error.failedToInvalidateMeetingCache'));
                            }
                        } catch (error) {
                            toast({
                                title: t('toasts.error.title'),
                                description: t('toasts.error.failedToInvalidateMeetingCache'),
                                variant: "destructive"
                            });
                        }
                    }}
                >
                    {t('buttons.refreshMeetingCache')}
                </Button>

                <Button
                    variant="outline"
                    onClick={async () => {
                        try {
                            const response = await fetch(`/api/cities/${meeting.cityId}/revalidate`, {
                                method: 'POST',
                            });
                            if (response.ok) {
                                toast({
                                    title: t('toasts.cityCacheInvalidated.title'),
                                    description: t('toasts.cityCacheInvalidated.description'),
                                });
                            } else {
                                const data = await response.json();
                                throw new Error(data.error || t('toasts.error.failedToInvalidateCityCache'));
                            }
                        } catch (error) {
                            toast({
                                title: t('toasts.error.title'),
                                description: error instanceof Error ? error.message : t('toasts.error.failedToInvalidateCityCache'),
                                variant: "destructive"
                            });
                        }
                    }}
                >
                    {t('buttons.refreshCityCache')}
                </Button>
            </div>
        </div>}

        {can('transcript.export') && <div className="mt-6">
            <h3 className="text-lg font-semibold">{t('sections.export')}</h3>
            <p className="text-sm text-muted-foreground mb-4">{t('sections.exportSubtitle')}</p>

            <MeetingExportButtons
                getMeetingData={getMeetingData}
                cityId={city.id}
                meetingId={meeting.id}
                isAdmin={isAdmin}
            />

        </div>}

        {cityAdmin && <MeetingOperator cityId={meeting.cityId} meetingId={meeting.id} />}

        <UtteranceDriftSetting />
    </div>
    );
};

/**
 * The one transcript option that survived the settings page: how much timing
 * drift an utterance may carry before the transcript hides it. Session-local,
 * for whoever is reviewing timing issues.
 */
function UtteranceDriftSetting() {
    const t = useTranslations('TranscriptOptions');
    const { options, updateOptions } = useTranscriptOptions();
    return (
        <div className="mt-6">
            <h3 className="text-lg font-semibold">{t('maxUtteranceDrift.label')}</h3>
            <p className="text-sm text-muted-foreground mb-4">{t('maxUtteranceDrift.description')}</p>
            <div className="flex items-center gap-4">
                <Slider
                    min={0}
                    max={500}
                    step={10}
                    value={[options.maxUtteranceDrift]}
                    onValueChange={value => updateOptions({ maxUtteranceDrift: value[0] })}
                    className="w-[240px]"
                />
                <span className="w-14 text-sm font-medium tabular-nums">{options.maxUtteranceDrift}s</span>
            </div>
        </div>
    );
}
