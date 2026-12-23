"use client"
import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { useValidationMessage, useZodResolver } from "@/hooks/useLocalizedValidation"
import { useForm } from "react-hook-form"
import * as z from "zod"
import { meetingFormSchema, meetingSchema } from "@/lib/zod-schemas/meeting"
import { Button } from "../ui/button"
import {
    Form,
    FormControl,
    FormDescription,
    FormField,
    FormItem,
    FormLabel,
    FormMessage,
} from "../ui/form"
import { Input } from "../ui/input"
import { SheetClose } from "../ui/sheet"
import { Loader2, ChevronDown, ChevronUp } from "lucide-react"
import { Checkbox } from "../ui/checkbox"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select"
import { useLocale, useTranslations } from 'next-intl'
import { Calendar } from "../ui/calendar"
import React from "react"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { format, parse } from "date-fns"
import { LinkOrDrop } from "../ui/link-or-drop"
import { YouTubePreview } from "./YouTubePreview"
import { AdministrativeBodyType, AuthorityType, CouncilMeeting, MeetingFormat, MeetingKind, MeetingScheduleStatus, Realm } from '@prisma/client'
import { AGENDA_TEXT_MAX_LENGTH, COUNCIL_ONLY_KINDS, SCHEDULE_STATUS_REASON_MAX_LENGTH, recordsGreekCodeFacts, takesPlace } from '@/lib/meetingLifecycleRules'
import { meetingLabel } from '@/lib/meetingName'
import { authorityKey, authorityRequiresMeetingBody } from '@/lib/utils/authority'
import { getRegionBodyTypeLabel } from '@/lib/utils/administrativeBodies'
import { localCalendarDate, localClockTime } from '@/lib/formatters/time'
import { zonedInstant } from '@/lib/dates/dayBounds'
import { Textarea } from '../ui/textarea'
import { meetingIdFromCalendarDate } from '@/lib/utils/meetingId'
import { agendaRequestFields, meetingIdForRequest, meetingRequestFields, postponementCandidatesUrl } from './meetingFormRequest'
import { apiErrorMessage } from '@/lib/utils/validationIssues'
import { useToast } from "@/hooks/use-toast"

/** The body selector stores "none" for no body; an upload config takes the id or nothing. */
function uploadBodyId(value: string | null | undefined): string | undefined {
    return value && value !== 'none' ? value : undefined
}

const KINDS = Object.values(MeetingKind)
/** The Select's sentinel for a null kind or format: «Από την πρόσκληση». */
const FROM_INVITATION = 'fromInvitation'
const STATUSES = Object.values(MeetingScheduleStatus)
const FORMATS = Object.values(MeetingFormat)

/** A row of the editor list that the "postponed from" picker needs. */
interface PostponementCandidate {
    id: string;
    name: string | null;
    name_en: string | null;
    kind: MeetingKind | null;
    urgent: boolean;
    sessionNumber: number | null;
    dateTime: string;
    scheduleStatus: MeetingScheduleStatus;
    administrativeBodyId: string | null;
    administrativeBody: { name: string; name_en: string } | null;
    postponedFromId: string | null;
    /** The editor list carries it; the page payload hides it (hideLinks). */
    municipalMinutesUrl?: string | null;
}

interface AddMeetingFormProps {
    cityId: string;
    /** The realm of the city: only a Greek city has a kind, an urgency and a session number. */
    realm: Realm;
    /** The kind of authority names the council: «δημοτικό» or «περιφερειακό» συμβούλιο. */
    authorityType: AuthorityType;
    /**
     * The city's IANA time zone. The form shows and takes the date and the time
     * of the meeting in this zone, whatever the zone of the admin's browser.
     */
    timezone: string;
    meeting?: CouncilMeeting;
    onSuccess?: () => void;
    /**
     * The bodies a body admin may create meetings for. Absent for a city
     * admin, who may pick any body or none. With one body, it is preselected.
     */
    allowedBodyIds?: string[];
}

export default function AddMeetingForm({ cityId, realm, authorityType, timezone, meeting, onSuccess, allowedBodyIds }: AddMeetingFormProps) {
    const router = useRouter()
    const { toast } = useToast()
    const [isSubmitting, setIsSubmitting] = useState(false)
    const [formError, setFormError] = useState<string | null>(null)
    const [isDetailsOpen, setIsDetailsOpen] = useState(false)
    const [administrativeBodies, setAdministrativeBodies] = useState<Array<{ id: string, name: string, type: AdministrativeBodyType, place: string | null }>>([])
    const [cityMeetings, setCityMeetings] = useState<PostponementCandidate[]>([])
    const t = useTranslations('AddMeetingForm')
    const tCommon = useTranslations('Common')
    const locale = useLocale()
    const greekCodeFacts = recordsGreekCodeFacts(realm)
    // A region has no meeting without a body: the select offers no "none", and
    // shows its placeholder until the admin picks a body.
    const requiresBody = authorityRequiresMeetingBody({ authorityType })
    const validationMessage = useValidationMessage()

    const form = useForm({
        resolver: useZodResolver(meetingFormSchema),
        defaultValues: {
            // The calendar picks a day as a local Date; the day it shows is the city's day: of the meeting, or today.
            date: parse(localCalendarDate(meeting ? new Date(meeting.dateTime) : new Date(), timezone), 'yyyy-MM-dd', new Date()),
            time: meeting ? localClockTime(new Date(meeting.dateTime), timezone) : "12:00",
            youtubeUrl: meeting?.youtubeUrl || "",
            agendaUrl: meeting?.agendaUrl || "",
            municipalMinutesUrl: meeting?.municipalMinutesUrl || "",
            meetingId: meeting?.id ?? "",
            administrativeBodyId: meeting?.administrativeBodyId || allowedBodyIds?.[0] || "none",
            processAgenda: true,
            agendaMode: 'link',
            agendaText: "",
            kind: meeting?.kind ?? null,
            urgent: meeting?.urgent ?? false,
            scheduleStatus: meeting?.scheduleStatus ?? MeetingScheduleStatus.scheduled,
            scheduleStatusReason: meeting?.scheduleStatusReason ?? "",
            sessionNumber: meeting?.sessionNumber?.toString() ?? "",
            format: meeting?.format ?? null,
            closedToPublic: meeting?.closedToPublic ?? false,
            noRecording: meeting?.noRecording ?? false,
            place: meeting?.place ?? "",
            postponedFromId: meeting?.postponedFromId ?? "none",
        },
    })

    const selectedBody = administrativeBodies.find(body => body.id === form.watch('administrativeBodyId'))
    // A meeting with no body reads as the council's.
    const isCouncil = !selectedBody || selectedBody.type === 'council'
    const scheduleStatus = form.watch('scheduleStatus')
    const noRecording = form.watch('noRecording')
    const agendaMode = form.watch('agendaMode')
    // The page payload of a meeting hides its link to the postponed meeting,
    // so an edit reads the current link from the editor list.
    // The first list holds the edited meeting (the window is around its date).
    // Keep the link that it shows, so a later date change in the form, which
    // moves the window, does not lose it.
    const [knownLink, setKnownLink] = useState<string | null>(null)
    const listedLink = cityMeetings.find(m => m.id === meeting?.id)?.postponedFromId ?? null
    if (listedLink && listedLink !== knownLink) setKnownLink(listedLink)
    const currentLink = listedLink ?? knownLink ?? meeting?.postponedFromId ?? null
    // The postponed meetings of the same body that have no new meeting yet,
    // plus the one that this meeting already follows.
    const takenPostponements = new Set(cityMeetings.map(m => m.postponedFromId).filter(id => id && id !== currentLink))
    const postponementCandidates = cityMeetings.filter(m =>
        m.scheduleStatus === 'postponed'
        && m.id !== meeting?.id
        && (m.administrativeBodyId ?? 'none') === (form.watch('administrativeBodyId') ?? 'none')
        && !takenPostponements.has(m.id))

    // The picker of the postponed meeting reads a window around the date that
    // the form holds, so a new meeting on another date finds its candidates.
    const selectedDate = form.watch('date')
    const meetingDay = selectedDate ? format(selectedDate, 'yyyy-MM-dd') : null
    // The picked day is the city's day of the meeting, so this is the id that
    // the API makes. An upload is named before the meeting has an id.
    const pickedDayId = meetingIdFromCalendarDate(meetingDay ?? localCalendarDate(new Date(), timezone))
    const uploadIdentifier = form.watch('meetingId') || pickedDayId

    useEffect(() => {
        // Fetch administrative bodies for the city
        fetch(`/api/cities/${cityId}/administrative-bodies`)
            .then(res => res.json())
            .then((data: Array<{ id: string, name: string, type: AdministrativeBodyType, place: string | null }>) =>
                setAdministrativeBodies(allowedBodyIds ? data.filter(body => allowedBodyIds.includes(body.id)) : data))
            .catch(err => console.error('Failed to fetch administrative bodies:', err));
    }, [cityId, allowedBodyIds])

    useEffect(() => {
        fetch(postponementCandidatesUrl(cityId, meetingDay ? new Date(meetingDay) : new Date()))
            .then(res => res.json())
            .then((data: PostponementCandidate[]) => setCityMeetings(Array.isArray(data) ? data : []))
            .catch(err => console.error('Failed to fetch meetings:', err));
    }, [cityId, meetingDay])

    useEffect(() => {
        if (currentLink && !form.formState.dirtyFields.postponedFromId) {
            form.resetField('postponedFromId', { defaultValue: currentLink })
        }
    }, [currentLink, form])

    // The municipal minutes, like the link: the page payload hides them, so an
    // edit reads them from the editor list, and keeps what the first list showed.
    const [knownMinutes, setKnownMinutes] = useState<string | null>(null)
    const listedMinutes = cityMeetings.find(m => m.id === meeting?.id)?.municipalMinutesUrl ?? null
    if (listedMinutes && listedMinutes !== knownMinutes) setKnownMinutes(listedMinutes)
    const currentMinutes = listedMinutes ?? knownMinutes ?? meeting?.municipalMinutesUrl ?? null
    useEffect(() => {
        if (currentMinutes && !form.formState.dirtyFields.municipalMinutesUrl) {
            form.resetField('municipalMinutesUrl', { defaultValue: currentMinutes })
        }
    }, [currentMinutes, form])

    async function onSubmit(values: z.output<typeof meetingFormSchema>) {
        if (requiresBody && !uploadBodyId(values.administrativeBodyId)) {
            // The focus moves the page to the field: the button is at the end of a long form.
            form.setError('administrativeBodyId', { message: t('selectAdministrativeBody') }, { shouldFocus: true })
            return
        }
        setIsSubmitting(true)
        setFormError(null)

        const url = meeting
            ? `/api/cities/${cityId}/meetings/${meeting.id}`
            : `/api/cities/${cityId}/meetings`
        const method = meeting ? 'PUT' : 'POST'

        try {
            const dateTime = zonedInstant(format(values.date, 'yyyy-MM-dd'), values.time, timezone)

            const response = await fetch(url, {
                method,
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    meetingId: meetingIdForRequest(values.meetingId, Boolean(meeting)),
                    // "none" is a UI sentinel (Radix Select can't have an empty-string
                    // item) — it must not reach the API, where any truthy value is
                    // stored as a foreign key and "none" violates the FK constraint.
                    // null clears the body; an omitted field would keep it.
                    administrativeBodyId: values.administrativeBodyId === 'none' ? null : values.administrativeBodyId,
                    ...meetingRequestFields(values, { linkChanged: Boolean(form.formState.dirtyFields.postponedFromId), greekCodeFacts }),
                    youtubeUrl: values.youtubeUrl,
                    ...agendaRequestFields(values),
                    // Sent only when the admin changed it: the field starts empty
                    // until the editor list arrives, and an empty field clears.
                    municipalMinutesUrl: form.formState.dirtyFields.municipalMinutesUrl ? values.municipalMinutesUrl : undefined,
                    // A later part of a meeting has no kind, no number and no urgency
                    // of its own; the form edits none (the continuation form is a follow-up).
                    ...(meeting?.continuationOfId ? { kind: undefined, sessionNumber: undefined, urgent: undefined } : {}),
                    date: dateTime.toISOString(),
                } satisfies z.input<typeof meetingSchema>),
            })

            if (response.ok) {
                toast({
                    title: t('success'),
                    description: meeting ? t('meetingUpdated') : t('meetingCreated'),
                })
                if (onSuccess) {
                    onSuccess()
                }
                router.refresh()
            } else {
                const errorData = await response.json()
                // A lifecycle rule answers 422 with a message that names the rule.
                throw new Error(apiErrorMessage(errorData, response.status, t(meeting ? 'failedToUpdateMeeting' : 'failedToAddMeeting'), validationMessage))
            }
        } catch (error) {
            console.error(meeting ? t('failedToUpdateMeeting') : t('failedToAddMeeting'), error)
            const errorMessage = error instanceof Error ? error.message : t('unexpectedError')
            toast({
                title: t('error'),
                description: errorMessage,
                variant: "destructive",
            })
            setFormError(errorMessage)
        } finally {
            setIsSubmitting(false)
        }
    }

    return (
        <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-8 h-full">
                {formError && (
                    <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-md">
                        <div className="flex">
                            <div className="shrink-0">
                                <svg className="h-5 w-5 text-red-400" viewBox="0 0 20 20" fill="currentColor">
                                    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                                </svg>
                            </div>
                            <div className="ml-3">
                                <h3 className="text-sm font-medium text-red-800">
                                    {t('error')}
                                </h3>
                                <div className="mt-2 text-sm text-red-700">
                                    {formError}
                                </div>
                            </div>
                        </div>
                    </div>
                )}
                <div className="space-y-8">
                    <FormField
                        control={form.control}
                        name="administrativeBodyId"
                        render={({ field: { value, onChange, ...field } }) => (
                            <FormItem>
                                <FormLabel>{t('administrativeBody')}</FormLabel>
                                <Select onValueChange={onChange} value={requiresBody ? (uploadBodyId(value) ?? "") : (value?.toString() || "none")}>
                                    <FormControl>
                                        <SelectTrigger {...field}>
                                            <SelectValue placeholder={t('selectAdministrativeBody')} />
                                        </SelectTrigger>
                                    </FormControl>
                                    <SelectContent>
                                        {!allowedBodyIds && !requiresBody && (
                                            <SelectItem value="none">
                                                {t('noAdministrativeBody')}
                                            </SelectItem>
                                        )}
                                        {administrativeBodies.map((body) => (
                                            <SelectItem key={body.id} value={body.id}>
                                                {body.name} ({getRegionBodyTypeLabel(body.type, { authorityType }, tCommon) ?? t(`administrativeBodyType.${body.type}`)})
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                                <FormDescription>
                                    {t('administrativeBodyDescription')}
                                </FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    {greekCodeFacts && (
                        <>
                            <FormField
                                control={form.control}
                                name="kind"
                                render={({ field }) => (
                                    <FormItem>
                                        <FormLabel>{t('kind')}</FormLabel>
                                        <Select onValueChange={value => field.onChange(value === FROM_INVITATION ? null : value)} value={field.value ?? FROM_INVITATION}>
                                            <FormControl>
                                                <SelectTrigger>
                                                    <SelectValue />
                                                </SelectTrigger>
                                            </FormControl>
                                            <SelectContent>
                                                <SelectItem value={FROM_INVITATION}>{t('fromInvitation')}</SelectItem>
                                                {KINDS.map(kind => (
                                                    <SelectItem key={kind} value={kind} disabled={COUNCIL_ONLY_KINDS.has(kind) && !isCouncil}>
                                                        {t(`kindOptions.${kind}`)}{COUNCIL_ONLY_KINDS.has(kind) ? ` (${t(authorityKey('councilOnly', { authorityType }))})` : ''}
                                                    </SelectItem>
                                                ))}
                                            </SelectContent>
                                        </Select>
                                        <FormDescription>{t('kindDescription')}</FormDescription>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />
                            <FormField
                                control={form.control}
                                name="urgent"
                                render={({ field }) => (
                                    <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                                        <FormControl>
                                            <Checkbox checked={field.value} onCheckedChange={field.onChange} />
                                        </FormControl>
                                        <div className="space-y-1 leading-none">
                                            <FormLabel>{t('urgent')}</FormLabel>
                                            <FormDescription>{t('urgentDescription')}</FormDescription>
                                        </div>
                                    </FormItem>
                                )}
                            />
                        </>
                    )}
                    <FormField
                        control={form.control}
                        name="scheduleStatus"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t('scheduleStatus')}</FormLabel>
                                <Select onValueChange={field.onChange} value={field.value}>
                                    <FormControl>
                                        <SelectTrigger>
                                            <SelectValue />
                                        </SelectTrigger>
                                    </FormControl>
                                    <SelectContent>
                                        {STATUSES.map(status => (
                                            <SelectItem key={status} value={status}>{t(`scheduleStatusOptions.${status}`)}</SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                                <FormDescription>{t('scheduleStatusDescription')}</FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    {!takesPlace({ scheduleStatus }) && (
                        <FormField
                            control={form.control}
                            name="scheduleStatusReason"
                            render={({ field }) => (
                                <FormItem>
                                    <FormLabel>{t('scheduleStatusReason')}</FormLabel>
                                    <FormControl>
                                        <Textarea {...field} value={field.value ?? ''} placeholder={t(authorityKey('scheduleStatusReasonPlaceholder', { authorityType }))} maxLength={SCHEDULE_STATUS_REASON_MAX_LENGTH} />
                                    </FormControl>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />
                    )}
                    <FormField
                        control={form.control}
                        name="postponedFromId"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t('postponedFrom')}</FormLabel>
                                <Select onValueChange={field.onChange} value={field.value || "none"}>
                                    <FormControl>
                                        <SelectTrigger>
                                            <SelectValue />
                                        </SelectTrigger>
                                    </FormControl>
                                    <SelectContent>
                                        <SelectItem value="none">{t('postponedFromNone')}</SelectItem>
                                        {postponementCandidates.map(candidate => (
                                            <SelectItem key={candidate.id} value={candidate.id}>
                                                {meetingLabel(candidate, locale, timezone)}
                                            </SelectItem>
                                        ))}
                                        {/* The current link stays selectable when its meeting is outside the window. */}
                                        {currentLink && !postponementCandidates.some(candidate => candidate.id === currentLink) && (
                                            <SelectItem value={currentLink}>{currentLink}</SelectItem>
                                        )}
                                    </SelectContent>
                                </Select>
                                <FormDescription>{t('postponedFromDescription')}</FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    <FormField
                        control={form.control}
                        name="date"
                        render={({ field }) => (
                            <FormItem className="flex flex-col mb-4">
                                <FormLabel>{t('meetingDate')}</FormLabel>
                                <Calendar
                                    mode="single"
                                    selected={field.value}
                                    onSelect={(date) => {
                                        if (date && date.getTime() !== field.value.getTime()) {
                                            field.onChange(date);
                                        }
                                    }}
                                    disabled={(date) =>
                                        date < new Date("2000-01-01")
                                    }
                                    autoFocus
                                    className="mb-2"
                                />
                                <FormDescription>
                                    {t('meetingDateDescription')}
                                </FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />

                    <FormField
                        control={form.control}
                        name="time"
                        render={({ field }) => (
                            <FormItem className="mb-6">
                                <FormLabel>{t('meetingTime')}</FormLabel>
                                <FormControl>
                                    <Input
                                        type="time"
                                        {...field}
                                        className="text-xl p-4 h-12 w-full max-w-xs"
                                    />
                                </FormControl>
                                <FormDescription>
                                    {t('meetingTimeDescription')}
                                </FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    <FormField
                        control={form.control}
                        name="youtubeUrl"
                        render={({ field }) => {
                            const administrativeBodyId = uploadBodyId(form.watch('administrativeBodyId'))

                            return (
                                <FormItem>
                                    <FormLabel>{t('meetingVideo')}</FormLabel>
                                    {!noRecording && (
                                        <>
                                            <FormControl>
                                                <LinkOrDrop
                                                    {...field}
                                                    placeholder="https://... (YouTube, Vimeo, etc.)"
                                                    onUrlChange={(url) => field.onChange(url)}
                                                    config={{
                                                        cityId,
                                                        identifier: uploadIdentifier,
                                                        councilMeetingId: meeting?.id,
                                                        kind: 'recording',
                                                        administrativeBodyId,
                                                    }}
                                                />
                                            </FormControl>
                                            <YouTubePreview url={field.value || ""} />
                                            <FormDescription>
                                                {t('meetingVideoDescription')}
                                            </FormDescription>
                                        </>
                                    )}
                                    <FormMessage />
                                </FormItem>
                            )
                        }}
                    />
                    <FormField
                        control={form.control}
                        name="agendaUrl"
                        render={({ field }) => {
                            const administrativeBodyId = uploadBodyId(form.watch('administrativeBodyId'))

                            return (
                                <FormItem>
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <FormLabel>{t('meetingAgenda')}</FormLabel>
                                        <div className="flex gap-1" role="group" aria-label={t('meetingAgenda')}>
                                            <Button type="button" size="sm" variant={agendaMode === 'link' ? 'secondary' : 'ghost'} onClick={() => form.setValue('agendaMode', 'link')}>
                                                {t('agendaAsLink')}
                                            </Button>
                                            <Button type="button" size="sm" variant={agendaMode === 'text' ? 'secondary' : 'ghost'} onClick={() => form.setValue('agendaMode', 'text')}>
                                                {t('agendaAsText')}
                                            </Button>
                                        </div>
                                    </div>
                                    {agendaMode === 'link' ? (
                                        <>
                                            <FormControl>
                                                <LinkOrDrop
                                                    {...field}
                                                    placeholder={t('meetingAgendaPlaceholder') || "https://... or drop a PDF file"}
                                                    onUrlChange={(url) => field.onChange(url)}
                                                    config={{
                                                        cityId,
                                                        identifier: uploadIdentifier,
                                                        councilMeetingId: meeting?.id,
                                                        kind: 'agenda',
                                                        administrativeBodyId,
                                                    }}
                                                />
                                            </FormControl>
                                            <FormDescription>
                                                {t('meetingAgendaDescription')}
                                            </FormDescription>
                                        </>
                                    ) : (
                                        <>
                                            <Textarea
                                                value={form.watch('agendaText') ?? ''}
                                                onChange={event => form.setValue('agendaText', event.target.value)}
                                                placeholder={t('agendaTextPlaceholder')}
                                                maxLength={AGENDA_TEXT_MAX_LENGTH}
                                                rows={10}
                                            />
                                            <FormDescription>
                                                {t('agendaTextDescription')}
                                            </FormDescription>
                                        </>
                                    )}
                                    <FormMessage />
                                </FormItem>
                            )
                        }}
                    />
                    <FormField
                        control={form.control}
                        name="municipalMinutesUrl"
                        render={({ field }) => {
                            const administrativeBodyId = uploadBodyId(form.watch('administrativeBodyId'))

                            // The task reads only the minutes uploaded for the saved meeting, and the server
                            // can give a new meeting another id than the form, so a file waits for the save.
                            return (
                                <FormItem>
                                    <FormLabel>{t(authorityKey('meetingMunicipalMinutes', { authorityType }))}</FormLabel>
                                    <FormControl>
                                        {meeting ? (
                                            <LinkOrDrop
                                                {...field}
                                                placeholder={t('meetingMunicipalMinutesPlaceholder')}
                                                onUrlChange={(url) => field.onChange(url)}
                                                config={{
                                                    cityId,
                                                    councilMeetingId: meeting.id,
                                                    kind: 'municipalMinutes',
                                                    administrativeBodyId,
                                                }}
                                            />
                                        ) : (
                                            <Input {...field} placeholder={t('meetingMunicipalMinutesUrlPlaceholder')} />
                                        )}
                                    </FormControl>
                                    <FormDescription>
                                        {t(authorityKey('meetingMunicipalMinutesDescription', { authorityType }))}
                                        {!meeting && ` ${t('meetingMunicipalMinutesUploadAfterSave')}`}
                                    </FormDescription>
                                    <FormMessage />
                                </FormItem>
                            )
                        }}
                    />
                    {!meeting && agendaMode === 'link' && (
                        <FormField
                            control={form.control}
                            name="processAgenda"
                            render={({ field }) => {
                                const agendaUrl = form.watch('agendaUrl')
                                const hasAgenda = !!agendaUrl && agendaUrl.length > 0
                                return (
                                    <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                                        <FormControl>
                                            <Checkbox
                                                checked={field.value && hasAgenda}
                                                onCheckedChange={field.onChange}
                                                disabled={!hasAgenda}
                                            />
                                        </FormControl>
                                        <div className="space-y-1 leading-none">
                                            <FormLabel className={!hasAgenda ? "text-muted-foreground" : ""}>
                                                {t('processAgenda')}
                                            </FormLabel>
                                            <FormDescription>
                                                {t('processAgendaDescription')}
                                            </FormDescription>
                                        </div>
                                    </FormItem>
                                )
                            }}
                        />
                    )}
                    {greekCodeFacts && (
                        <FormField
                            control={form.control}
                            name="sessionNumber"
                            render={({ field }) => (
                                <FormItem>
                                    <FormLabel>{t('sessionNumber')}</FormLabel>
                                    <FormControl>
                                        <Input {...field} inputMode="numeric" className="max-w-[8rem]" />
                                    </FormControl>
                                    <FormDescription>{t(authorityKey('sessionNumberDescription', { authorityType }))}</FormDescription>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />
                    )}
                    <FormField
                        control={form.control}
                        name="format"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t('format')}</FormLabel>
                                <Select onValueChange={value => field.onChange(value === FROM_INVITATION ? null : value)} value={field.value ?? FROM_INVITATION}>
                                    <FormControl>
                                        <SelectTrigger>
                                            <SelectValue />
                                        </SelectTrigger>
                                    </FormControl>
                                    <SelectContent>
                                        <SelectItem value={FROM_INVITATION}>{t('fromInvitation')}</SelectItem>
                                        {FORMATS.map(format => (
                                            <SelectItem key={format} value={format}>
                                                {t(`formatOptions.${format}`)}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    <FormField
                        control={form.control}
                        name="place"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t('place')}</FormLabel>
                                <FormControl>
                                    <Input {...field} value={field.value ?? ''} placeholder={selectedBody?.place ?? ''} />
                                </FormControl>
                                <FormDescription>{t('placeDescription')}</FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    <FormField
                        control={form.control}
                        name="closedToPublic"
                        render={({ field }) => (
                            <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                                <FormControl>
                                    <Checkbox checked={field.value} onCheckedChange={field.onChange} />
                                </FormControl>
                                <div className="space-y-1 leading-none">
                                    <FormLabel>{t('closedToPublic')}</FormLabel>
                                    <FormDescription>{t('closedToPublicDescription')}</FormDescription>
                                </div>
                            </FormItem>
                        )}
                    />
                    <FormField
                        control={form.control}
                        name="noRecording"
                        render={({ field }) => (
                            <FormItem className="flex flex-row items-start space-x-3 space-y-0">
                                <FormControl>
                                    <Checkbox
                                        checked={field.value}
                                        onCheckedChange={(checked) => {
                                            field.onChange(checked === true)
                                            if (checked === true) form.setValue('youtubeUrl', '')
                                        }}
                                    />
                                </FormControl>
                                <div className="space-y-1 leading-none">
                                    <FormLabel>{t('noRecording')}</FormLabel>
                                    <FormDescription>{t('noRecordingDescription')}</FormDescription>
                                </div>
                            </FormItem>
                        )}
                    />
                    <Collapsible open={isDetailsOpen} onOpenChange={setIsDetailsOpen}>
                        <CollapsibleTrigger asChild>
                            <Button variant="ghost" className="flex w-full justify-between p-0">
                                {t('details')}
                                {isDetailsOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                            </Button>
                        </CollapsibleTrigger>
                        <CollapsibleContent className="space-y-8">
                            <FormField
                                control={form.control}
                                name="meetingId"
                                render={({ field }) => (
                                    <FormItem>
                                        <FormLabel>{t('meetingId')}</FormLabel>
                                        <FormControl>
                                            <Input
                                                {...field}
                                                disabled={Boolean(meeting)}
                                                placeholder={pickedDayId}
                                            />
                                        </FormControl>
                                        <FormDescription>
                                            {t('meetingIdDescription')}
                                        </FormDescription>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />
                        </CollapsibleContent>
                    </Collapsible>
                </div>
                <div className="flex justify-between sticky bottom-0 py-4 bg-background border-t">
                    <Button type="submit" disabled={isSubmitting}>
                        {isSubmitting ? (
                            <>
                                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                {t('submitting')}
                            </>
                        ) : (
                            meeting ? t('updateMeeting') : t('addMeeting')
                        )}
                    </Button>
                    <SheetClose asChild>
                        <Button type="button" variant="outline">{t('cancel')}</Button>
                    </SheetClose>
                </div>
            </form>
        </Form>
    )
}
