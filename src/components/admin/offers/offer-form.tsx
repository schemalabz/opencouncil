"use client"
import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useValidationMessage, useZodResolver } from "@/hooks/useLocalizedValidation"
import { useForm } from "react-hook-form"
import * as z from "zod"
import { Button } from "@/components/ui/button"
import {
    Form,
    FormControl,
    FormDescription,
    FormField,
    FormItem,
    FormLabel,
    FormMessage,
} from "@/components/ui/form"
import { Input } from "@/components/ui/input"
import { SheetClose } from "@/components/ui/sheet"
import { Loader2, Check } from "lucide-react"
import { useTranslations } from 'next-intl'
import { useToast } from "@/hooks/use-toast"
import { DateRangePicker } from "@/components/ui/date-range-picker"
import { Slider } from '@/components/ui/slider'
import { createOffer, updateOffer } from '@/lib/db/offers'
import { getCities } from '@/lib/db/cities'
import { CityCombobox } from "@/components/cities/CityCombobox"
import { formatCurrency } from '@/lib/utils'
import {
    calculateOfferTotals,
    CURRENT_OFFER_VERSION,
    getPhysicalPresencePricing,
    getPlatformMonthlyPrice,
    SESSION_PROCESSING,
} from '@/lib/pricing'
import { Switch } from "@/components/ui/switch"
import { Checkbox } from "@/components/ui/checkbox"
import { offerFormSchema } from '@/lib/zod-schemas/offer'
import { offerHasEquipment } from '@/lib/offers/display'
import { effectiveEndDate, type OfferInZone } from '@/lib/offers/state'
import { offerTimeZone } from '@/lib/offers/contractView'
import { pickedOfferDate } from '@/lib/offers/offerWrite'
import { shiftDay } from '@/lib/dates/dayBounds'
import { localCalendarDate } from '@/lib/formatters/time'
import { dayInputValue } from '@/lib/utils/rosterDates'
import { differenceInCalendarDays, parseISO } from 'date-fns'
import { useSession } from 'next-auth/react'

interface OfferFormProps {
    offer?: OfferInZone
    onSuccess?: () => void
    /** Pre-fill values from a previous offer (used for renewals). */
    renewFrom?: OfferInZone
}

/**
 * Default start date: 1st of next month, unless that's less than 5 days
 * away — in which case the 1st of the month after.
 */
function defaultStartDate(now: Date = new Date()): Date {
    const today = new Date(now)
    today.setHours(0, 0, 0, 0)
    const firstOfNextMonth = new Date(today.getFullYear(), today.getMonth() + 1, 1)
    if (differenceInCalendarDays(firstOfNextMonth, today) < 5) {
        return new Date(today.getFullYear(), today.getMonth() + 2, 1)
    }
    return firstOfNextMonth
}

/**
 * End date for a 12-month inclusive term: the day before the first
 * anniversary of the start. e.g. start=2026-05-01 → end=2027-04-30,
 * start=2027-02-28 → end=2028-02-27. Used by fresh creates (whose default
 * start is always the 1st of a month, so this equals the old
 * last-day-of-previous-month behavior) and renewals alike.
 */
function endDateForTerm(start: Date): Date {
    const end = new Date(start)
    end.setFullYear(end.getFullYear() + 1)
    end.setDate(end.getDate() - 1)
    return end
}

const DEFAULT_HOURS_TO_INGEST = 100

/**
 * The empty field shape, shared by useForm defaultValues and the post-submit
 * reset so new fields only need to be added in one place (plus the schema).
 */
const EMPTY_OFFER_DEFAULTS = {
    recipientName: "",
    platformPrice: 0,
    ingestionPerHourPrice: 0,
    hoursToIngest: 1,
    discountPercentage: 0,
    type: "pilot",
    respondToName: "",
    respondToEmail: "",
    respondToPhone: "",
    cityId: undefined,
    correctnessGuarantee: false,
    meetingsToIngest: 1,
    hoursToGuarantee: 1,
    includeEquipmentRental: false,
    equipmentRentalPrice: 0,
    equipmentRentalName: "",
    equipmentRentalDescription: "",
    includePhysicalPresence: false,
    physicalPresenceHours: 0,
    physicalPresenceMinimumCharge: false,
    agreed: false,
    adam: "",
    extendedUntil: "",
    extensionAdam: "",
} satisfies Partial<z.input<typeof offerFormSchema>>

/** Responder contact prefill from the signed-in session (fresh creates). */
function sessionContactValues(session: ReturnType<typeof useSession>['data']) {
    return {
        respondToName: session?.user?.name || "",
        respondToEmail: session?.user?.email || "",
        respondToPhone: session?.user?.phone || "",
    }
}

export default function OfferForm({ offer, onSuccess, renewFrom }: OfferFormProps) {
    const router = useRouter()
    const [isSubmitting, setIsSubmitting] = useState(false)
    const [isSuccess, setIsSuccess] = useState(false)
    const [cities, setCities] = useState<{ id: string, name: string, population: number | null, timezone: string }[]>([])
    const t = useTranslations('OfferForm')
    const validationMessage = useValidationMessage()
    const { toast } = useToast()
    const { data: session } = useSession()

    const isFreshCreate = !offer && !renewFrom

    useEffect(() => {
        const loadCities = async () => {
            try {
                const citiesData = await getCities({ includeNonPublic: true })
                setCities(citiesData.map(city => ({ id: city.id, name: city.name, population: city.population, timezone: city.timezone })))
            } catch (error) {
                console.error('Failed to load cities:', error)
            }
        }
        loadCities()
    }, [])

    // Source for pre-filling: existing offer (edit) or renewFrom (renewal create) or empty (fresh create)
    const source = offer || renewFrom

    // The list of cities loads after the first render, so the city of the source brings its own zone.
    const zoneOf = (cityId: string | undefined) => source && cityId === source.cityId
        ? source.timeZone
        : offerTimeZone(cities.find(city => city.id === cityId))

    // An existing offer keeps the pricing version it was priced with — editing
    // it (e.g. to record the ΑΔΑΜ) must not re-price it. Only a new offer,
    // including a renewal, gets the current version.
    const offerVersion = offer ? offer.version || 1 : CURRENT_OFFER_VERSION

    // Renewal default dates: start = max(today, prev. effective end + 1 day),
    // end = day before the first anniversary — a 12-month inclusive term,
    // consistent with fresh-offer defaults (e.g. 2027-02-28 → 2028-02-27).
    const today = localCalendarDate(new Date(), zoneOf(source?.cityId ?? undefined))
    const renewStart = renewFrom
        ? (() => {
              const dayAfter = shiftDay(localCalendarDate(effectiveEndDate(renewFrom), renewFrom.timeZone), 1)
              return dayAfter > today ? dayAfter : today
          })()
        : null
    const renewEnd = renewStart ? dayInputValue(endDateForTerm(parseISO(renewStart))) : null

    // Defaults for fresh creates only (offer/renewFrom override these)
    const freshStart = defaultStartDate(parseISO(today))
    const freshEnd = endDateForTerm(freshStart)

    const contact = sessionContactValues(session)
    const form = useForm({
        resolver: useZodResolver(offerFormSchema),
        defaultValues: {
            ...EMPTY_OFFER_DEFAULTS,
            recipientName: source?.recipientName || "",
            platformPrice: source?.platformPrice || 0,
            ingestionPerHourPrice: source?.ingestionPerHourPrice ?? (isFreshCreate ? SESSION_PROCESSING.pricePerHour : 0),
            hoursToIngest: source?.hoursToIngest || (isFreshCreate ? DEFAULT_HOURS_TO_INGEST : 1),
            discountPercentage: source?.discountPercentage || 0,
            type: source?.type || "pilot",
            startDate: renewStart || (offer ? localCalendarDate(offer.startDate, offer.timeZone) : dayInputValue(freshStart)),
            endDate: renewEnd || (offer ? localCalendarDate(offer.endDate, offer.timeZone) : dayInputValue(freshEnd)),
            respondToName: source?.respondToName || (isFreshCreate ? contact.respondToName : ""),
            respondToEmail: source?.respondToEmail || (isFreshCreate ? contact.respondToEmail : ""),
            respondToPhone: source?.respondToPhone || (isFreshCreate ? contact.respondToPhone : ""),
            cityId: source?.cityId || undefined,
            correctnessGuarantee: source?.correctnessGuarantee ?? isFreshCreate,
            meetingsToIngest: source?.meetingsToIngest || 1,
            hoursToGuarantee: source?.hoursToGuarantee || (isFreshCreate ? DEFAULT_HOURS_TO_INGEST : 1),
            includeEquipmentRental: !!source && offerHasEquipment(source),
            equipmentRentalPrice: source?.equipmentRentalPrice || 0,
            equipmentRentalName: source?.equipmentRentalName || "",
            equipmentRentalDescription: source?.equipmentRentalDescription || "",
            includePhysicalPresence: !!(source?.physicalPresenceHours && source.physicalPresenceHours > 0),
            physicalPresenceHours: source?.physicalPresenceHours || 0,
            physicalPresenceMinimumCharge: source?.physicalPresenceMinimumCharge ?? false,
            agreed: offer?.agreed || false,
            adam: offer?.adam || "",
            extendedUntil: offer?.extendedUntil ? localCalendarDate(offer.extendedUntil, offer.timeZone) : "",
            extensionAdam: offer?.extensionAdam || "",
        },
    })

    // Auto-prefill platform price from population when a city is picked on a
    // fresh create. Prefill at most once per selected city — the effect also
    // fires when the city list finishes loading, and must not clobber a price
    // the user already edited by hand.
    const watchedCityId = form.watch('cityId')
    const prefilledForCityId = useRef<string | null>(null)
    useEffect(() => {
        if (!isFreshCreate || !watchedCityId) return
        if (prefilledForCityId.current === watchedCityId) return
        const population = cities.find(c => c.id === watchedCityId)?.population
        if (population != null) {
            prefilledForCityId.current = watchedCityId
            form.setValue('platformPrice', getPlatformMonthlyPrice(population))
        }
    }, [watchedCityId, isFreshCreate, cities, form])

    // Once the session loads, fill responder fields if still empty (fresh create only).
    useEffect(() => {
        if (!isFreshCreate || !session?.user) return
        const loaded = sessionContactValues(session)
        for (const field of ['respondToName', 'respondToEmail', 'respondToPhone'] as const) {
            if (!form.getValues(field) && loaded[field]) {
                form.setValue(field, loaded[field])
            }
        }
    }, [session, isFreshCreate, form])


    /** The date to store for a day of the form, in the zone of the chosen city. */
    const dateToStore = (day: string, cityId: string | undefined, stored: Date | null | undefined) =>
        pickedOfferDate(day, zoneOf(cityId), offer && stored ? { date: stored, timeZone: offer.timeZone } : undefined)

    const periodToStore = (values: { cityId?: string; startDate: string; endDate: string }) => ({
        startDate: dateToStore(values.startDate, values.cityId, offer?.startDate),
        endDate: dateToStore(values.endDate, values.cityId, offer?.endDate),
    })

    const watchedValues = form.watch()
    const { total } = calculateOfferTotals({
        // The extension stays out: the total does not use it, and its field can hold text that is not a day.
        ...periodToStore(watchedValues),
        timeZone: zoneOf(watchedValues.cityId),
        platformPrice: watchedValues.platformPrice,
        ingestionPerHourPrice: watchedValues.ingestionPerHourPrice,
        hoursToIngest: watchedValues.hoursToIngest,
        discountPercentage: watchedValues.discountPercentage,
        correctnessGuarantee: watchedValues.correctnessGuarantee ?? false,
        version: offerVersion,
        hoursToGuarantee: watchedValues.hoursToGuarantee ?? null,
        meetingsToIngest: watchedValues.meetingsToIngest ?? null,
        equipmentRentalPrice: watchedValues.includeEquipmentRental
            ? watchedValues.equipmentRentalPrice ?? null
            : null,
        physicalPresenceHours: watchedValues.includePhysicalPresence
            ? watchedValues.physicalPresenceHours ?? null
            : null,
    })

    async function onSubmit(values: z.output<typeof offerFormSchema>) {
        setIsSubmitting(true)
        try {
            const presenceHours = values.includePhysicalPresence ? values.physicalPresenceHours || null : null;
            const commonData = {
                recipientName: values.recipientName,
                platformPrice: values.platformPrice,
                ingestionPerHourPrice: values.ingestionPerHourPrice,
                hoursToIngest: values.hoursToIngest,
                discountPercentage: values.discountPercentage,
                type: values.type,
                ...periodToStore(values),
                respondToName: values.respondToName,
                respondToEmail: values.respondToEmail,
                respondToPhone: values.respondToPhone,
                cityId: values.cityId || null,
                correctnessGuarantee: values.correctnessGuarantee,
                equipmentRentalPrice: values.includeEquipmentRental ? values.equipmentRentalPrice || null : null,
                equipmentRentalName: values.includeEquipmentRental ? values.equipmentRentalName || null : null,
                equipmentRentalDescription: values.includeEquipmentRental ? values.equipmentRentalDescription || null : null,
                physicalPresenceHours: presenceHours,
                // The minimum charge is a term of physical presence only.
                physicalPresenceMinimumCharge: presenceHours !== null && values.physicalPresenceMinimumCharge,
            };

            if (offer) {
                await updateOffer(offer.id, {
                    ...commonData,
                    meetingsToIngest: values.correctnessGuarantee && offer.version === 1 ? values.meetingsToIngest : null,
                    hoursToGuarantee: values.correctnessGuarantee && offer.version !== null && offer.version > 1 ? values.hoursToGuarantee : null,
                    agreed: values.agreed,
                    adam: values.adam || null,
                    extendedUntil: values.extendedUntil
                        ? dateToStore(values.extendedUntil, values.cityId, offer.extendedUntil)
                        : null,
                    extensionAdam: values.extensionAdam || null,
                });
            } else {
                await createOffer({
                    ...commonData,
                    version: CURRENT_OFFER_VERSION,
                    meetingsToIngest: null,
                    hoursToGuarantee: values.correctnessGuarantee ? values.hoursToGuarantee! : null,
                    agreed: values.agreed,
                    adam: values.adam || null,
                    extendedUntil: null,
                    extensionAdam: null,
                });
            }

            setIsSuccess(true)
            setTimeout(() => setIsSuccess(false), 1000)
            if (onSuccess) {
                onSuccess()
            }
            router.refresh()
            form.reset({
                ...EMPTY_OFFER_DEFAULTS,
                startDate: today,
                endDate: today,
            })
            toast({
                title: t('success'),
                description: offer ? t('offerUpdated') : t('offerCreated'),
            })
        } catch (error) {
            console.error(t('failedToSaveOffer'), error)
            toast({
                title: t('error'),
                description: error instanceof Error ? error.message : t('unexpectedError'),
                variant: "destructive",
            })
        } finally {
            setIsSubmitting(false)
        }
    }

    return (
        <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
                <div className="mb-4 rounded-xl border px-5 py-4">
                    <h3 className="text-[13px] leading-5 text-muted-foreground">{t('totalPrice')}</h3>
                    <p className="mt-1 text-[1.75rem] leading-8 tracking-[-0.02em]">{formatCurrency(total)}</p>
                </div>


                {Object.keys(form.formState.errors).length > 0 && (
                    <div className="bg-red-100 border border-red-400 text-red-700 px-4 py-3 rounded-[4px] relative" role="alert">
                        <strong className="font-bold">{t('formErrors')}</strong>
                        <ul className="mt-2 list-disc list-inside">
                            {Object.entries(form.formState.errors).map(([key, error]) => (
                                <li key={key}>{error.message && validationMessage(error.message)}</li>
                            ))}
                        </ul>
                    </div>
                )}

                <FormField
                    control={form.control}
                    name="cityId"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>{t('city')}</FormLabel>
                            <FormControl>
                                <CityCombobox
                                    cities={cities}
                                    value={field.value ?? null}
                                    onChange={field.onChange}
                                    placeholder={t('selectCity')}
                                />
                            </FormControl>
                            <FormDescription>
                                {t('cityDescription')}
                            </FormDescription>
                            <FormMessage />
                        </FormItem>
                    )}
                />

                <FormField
                    control={form.control}
                    name="recipientName"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>{t('recipientName')}</FormLabel>
                            <FormControl>
                                <Input {...field} />
                            </FormControl>
                            <FormDescription>
                                {t('recipientNameDescription')}
                            </FormDescription>
                            <FormMessage />
                        </FormItem>
                    )}
                />

                <FormField
                    control={form.control}
                    name="platformPrice"
                    render={({ field }) => {
                        const selectedPopulation = cities.find(c => c.id === watchedCityId)?.population;
                        return (
                            <FormItem>
                                <FormLabel>{t('platformPrice')}</FormLabel>
                                <FormControl>
                                    <Input
                                        type="number"
                                        {...field}
                                        onChange={e => field.onChange(parseFloat(e.target.value))}
                                    />
                                </FormControl>
                                <FormDescription>
                                    {t('platformPriceDescription')}
                                    {watchedCityId && (
                                        selectedPopulation != null
                                            ? <> · Πληθυσμός: {selectedPopulation.toLocaleString('el-GR')}</>
                                            : <> · Πληθυσμός: <span className="text-amber-700">άγνωστος</span></>
                                    )}
                                </FormDescription>
                                <FormMessage />
                            </FormItem>
                        );
                    }}
                />

                <FormField
                    control={form.control}
                    name="ingestionPerHourPrice"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>{t('ingestionPerHourPrice')}</FormLabel>
                            <FormControl>
                                <Input
                                    type="number"
                                    {...field}
                                    onChange={e => field.onChange(parseFloat(e.target.value))}
                                />
                            </FormControl>
                            <FormDescription>
                                {t('ingestionPerHourPriceDescription')}
                            </FormDescription>
                            <FormMessage />
                        </FormItem>
                    )}
                />

                <FormField
                    control={form.control}
                    name="hoursToIngest"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>{t('hoursToIngest')}</FormLabel>
                            <FormControl>
                                <Input
                                    type="number"
                                    {...field}
                                    onChange={e => field.onChange(parseInt(e.target.value))}
                                />
                            </FormControl>
                            <FormDescription>
                                {t('hoursToIngestDescription')}
                            </FormDescription>
                            <FormMessage />
                        </FormItem>
                    )}
                />

                <FormField
                    control={form.control}
                    name="discountPercentage"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>{t('discountPercentage')}</FormLabel>
                            <FormControl>
                                <div className="flex items-center gap-2">
                                    <Slider
                                        min={0}
                                        max={100}
                                        step={1}
                                        value={[field.value]}
                                        onValueChange={([value]) => field.onChange(value)}
                                    />
                                    <span className="w-12 text-sm">{field.value}%</span>
                                </div>
                            </FormControl>
                            <FormDescription>
                                {t('discountPercentageDescription')}
                            </FormDescription>
                            <FormMessage />
                        </FormItem>
                    )}
                />

                <FormField
                    control={form.control}
                    name="correctnessGuarantee"
                    render={({ field }) => (
                        <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                            <div className="space-y-0.5">
                                <FormLabel className="text-base">
                                    {t('correctnessGuarantee')}
                                </FormLabel>
                                <FormDescription>
                                    {t('correctnessGuaranteeDescription')}
                                </FormDescription>
                            </div>
                            <FormControl>
                                <Switch
                                    checked={field.value}
                                    onCheckedChange={field.onChange}
                                />
                            </FormControl>
                        </FormItem>
                    )}
                />

                {offer?.version === 1 ? (
                    <FormField
                        control={form.control}
                        name="meetingsToIngest"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t('meetingsToIngest')}</FormLabel>
                                <FormControl>
                                    <div className="flex items-center gap-2">
                                        <Slider
                                            disabled={!form.watch('correctnessGuarantee')}
                                            min={1}
                                            max={100}
                                            step={1}
                                            value={[field.value || 1]}
                                            onValueChange={([value]) => field.onChange(value)}
                                        />
                                        <span className="w-12 text-sm">{field.value || 1}</span>
                                    </div>
                                </FormControl>
                                <FormDescription>
                                    {!form.watch('correctnessGuarantee')
                                        ? t('meetingsToIngestDisabledDescription')
                                        : t('meetingsToIngestDescription')
                                    }
                                </FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                ) : (
                    <FormField
                        control={form.control}
                        name="hoursToGuarantee"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t('hoursToGuarantee')}</FormLabel>
                                <FormControl>
                                    <div className="flex items-center gap-2">
                                        <Slider
                                            disabled={!form.watch('correctnessGuarantee')}
                                            min={1}
                                            max={form.watch('hoursToIngest')}
                                            step={1}
                                            value={[field.value || 1]}
                                            onValueChange={([value]) => field.onChange(value)}
                                        />
                                        <span className="w-12 text-sm">{field.value || 1}</span>
                                    </div>
                                </FormControl>
                                <FormDescription>
                                    {!form.watch('correctnessGuarantee')
                                        ? t('hoursToGuaranteeDisabledDescription')
                                        : t('hoursToGuaranteeDescription')
                                    }
                                </FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                )}

                {/* Equipment Rental Section */}
                <div className="space-y-4 border-t pt-4">
                    <FormField
                        control={form.control}
                        name="includeEquipmentRental"
                        render={({ field }) => (
                            <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                                <div className="space-y-0.5">
                                    <FormLabel className="text-base">
                                        Equipment Rental
                                    </FormLabel>
                                    <FormDescription>
                                        Include cameras, microphones and conferencing equipment (optional)
                                    </FormDescription>
                                </div>
                                <FormControl>
                                    <Switch
                                        checked={field.value}
                                        onCheckedChange={field.onChange}
                                    />
                                </FormControl>
                            </FormItem>
                        )}
                    />

                    {form.watch('includeEquipmentRental') && (
                        <div className="space-y-4 ml-4">
                            <FormField
                                control={form.control}
                                name="equipmentRentalPrice"
                                render={({ field }) => (
                                    <FormItem>
                                        <FormLabel>Monthly Equipment Price (€)</FormLabel>
                                        <FormControl>
                                            <Input
                                                type="number"
                                                step="0.01"
                                                {...field}
                                                onChange={e => field.onChange(parseFloat(e.target.value) || 0)}
                                            />
                                        </FormControl>
                                        <FormDescription>
                                            Monthly price for cameras, microphones and conferencing equipment
                                        </FormDescription>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />

                            <FormField
                                control={form.control}
                                name="equipmentRentalName"
                                render={({ field }) => (
                                    <FormItem>
                                        <FormLabel>Equipment Name/Title</FormLabel>
                                        <FormControl>
                                            <Input {...field} placeholder="e.g., Professional Video & Audio Package" />
                                        </FormControl>
                                        <FormDescription>
                                            Short name or title for the equipment package
                                        </FormDescription>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />

                            <FormField
                                control={form.control}
                                name="equipmentRentalDescription"
                                render={({ field }) => (
                                    <FormItem>
                                        <FormLabel>Equipment Description</FormLabel>
                                        <FormControl>
                                            <textarea
                                                className="flex min-h-[60px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                                                {...field}
                                                placeholder="Detailed description of equipment included..."
                                            />
                                        </FormControl>
                                        <FormDescription>
                                            Detailed description of what equipment is included
                                        </FormDescription>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />
                        </div>
                    )}
                </div>

                {/* Physical Presence Section */}
                <div className="space-y-4 border-t pt-4">
                    <FormField
                        control={form.control}
                        name="includePhysicalPresence"
                        render={({ field }) => (
                            <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                                <div className="space-y-0.5">
                                    <FormLabel className="text-base">
                                        Physical Presence
                                    </FormLabel>
                                    <FormDescription>
                                        Include personnel to be physically present at meetings (optional)
                                    </FormDescription>
                                </div>
                                <FormControl>
                                    <Switch
                                        checked={field.value}
                                        onCheckedChange={field.onChange}
                                    />
                                </FormControl>
                            </FormItem>
                        )}
                    />

                    {form.watch('includePhysicalPresence') && (
                        <div className="space-y-4 ml-4">

                            <FormField
                                control={form.control}
                                name="physicalPresenceHours"
                                render={({ field }) => (
                                    <FormItem>
                                        <FormLabel>Physical Presence Hours</FormLabel>
                                        <FormControl>
                                            <Input
                                                type="number"
                                                {...field}
                                                onChange={e => field.onChange(parseInt(e.target.value) || 0)}
                                            />
                                        </FormControl>
                                        <FormDescription>
                                            Number of hours for personnel to be physically present at meetings ({formatCurrency(getPhysicalPresencePricing(offerVersion).pricePerHour)}/hour)
                                        </FormDescription>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />

                            <FormField
                                control={form.control}
                                name="physicalPresenceMinimumCharge"
                                render={({ field }) => (
                                    <FormItem className="flex flex-row items-start gap-3 space-y-0 rounded-lg border p-4">
                                        <FormControl>
                                            <Checkbox
                                                checked={field.value}
                                                onCheckedChange={checked => field.onChange(checked === true)}
                                                className="mt-0.5"
                                            />
                                        </FormControl>
                                        <div className="space-y-1">
                                            <FormLabel className="cursor-pointer">
                                                {t('physicalPresenceMinimumCharge')}
                                            </FormLabel>
                                            <FormDescription>
                                                {t('physicalPresenceMinimumChargeDescription')}
                                            </FormDescription>
                                        </div>
                                    </FormItem>
                                )}
                            />
                        </div>
                    )}
                </div>

                <FormField
                    control={form.control}
                    name="startDate"
                    render={() => (
                        <FormItem className="flex flex-col">
                            <FormLabel>{t('startDate')} – {t('endDate')}</FormLabel>
                            <FormControl>
                                <DateRangePicker
                                    value={{ from: parseISO(form.watch('startDate')), to: parseISO(form.watch('endDate')) }}
                                    onChange={(range) => {
                                        if (range?.from) {
                                            form.setValue('startDate', dayInputValue(range.from));
                                            form.setValue('endDate', dayInputValue(range.to ?? range.from));
                                        }
                                    }}
                                    placeholder={t('startDateDescription')}
                                />
                            </FormControl>
                            <FormMessage />
                        </FormItem>
                    )}
                />

                <FormField
                    control={form.control}
                    name="respondToName"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>{t('respondToName')}</FormLabel>
                            <FormControl>
                                <Input {...field} />
                            </FormControl>
                            <FormDescription>
                                {t('respondToNameDescription')}
                            </FormDescription>
                            <FormMessage />
                        </FormItem>
                    )}
                />

                <FormField
                    control={form.control}
                    name="respondToEmail"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>{t('respondToEmail')}</FormLabel>
                            <FormControl>
                                <Input type="email" {...field} />
                            </FormControl>
                            <FormDescription>
                                {t('respondToEmailDescription')}
                            </FormDescription>
                            <FormMessage />
                        </FormItem>
                    )}
                />

                <FormField
                    control={form.control}
                    name="respondToPhone"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>{t('respondToPhone')}</FormLabel>
                            <FormControl>
                                <Input type="tel" {...field} />
                            </FormControl>
                            <FormDescription>
                                {t('respondToPhoneDescription')}
                            </FormDescription>
                            <FormMessage />
                        </FormItem>
                    )}
                />

                {/* Lifecycle fields — edit mode only. Hidden on create and renewal. */}
                {offer && (
                    <div className="space-y-4 border-t pt-4">
                        <FormField
                            control={form.control}
                            name="agreed"
                            render={({ field }) => (
                                <FormItem className="flex flex-row items-center justify-between rounded-lg border p-4">
                                    <div className="space-y-0.5">
                                        <FormLabel className="text-base">
                                            {t('agreed')}
                                        </FormLabel>
                                        <FormDescription>
                                            {t('agreedDescription')}
                                        </FormDescription>
                                    </div>
                                    <FormControl>
                                        <Switch
                                            checked={field.value}
                                            onCheckedChange={field.onChange}
                                        />
                                    </FormControl>
                                </FormItem>
                            )}
                        />

                        <FormField
                            control={form.control}
                            name="adam"
                            render={({ field }) => (
                                <FormItem>
                                    <FormLabel>{t('adam')}</FormLabel>
                                    <FormControl>
                                        <Input
                                            {...field}
                                            value={field.value || ""}
                                            placeholder="24PROC015123456"
                                        />
                                    </FormControl>
                                    <FormDescription>
                                        {t('adamDescription')}
                                    </FormDescription>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />

                        <FormField
                            control={form.control}
                            name="extendedUntil"
                            render={({ field }) => (
                                <FormItem>
                                    <FormLabel>{t('extendedUntil')}</FormLabel>
                                    <FormControl>
                                        <Input type="date" {...field} value={field.value || ""} />
                                    </FormControl>
                                    <FormDescription>
                                        {t('extendedUntilDescription')}
                                    </FormDescription>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />

                        <FormField
                            control={form.control}
                            name="extensionAdam"
                            render={({ field }) => (
                                <FormItem>
                                    <FormLabel>{t('extensionAdam')}</FormLabel>
                                    <FormControl>
                                        <Input
                                            {...field}
                                            value={field.value || ""}
                                            placeholder="26SYMV019872451"
                                        />
                                    </FormControl>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />
                    </div>
                )}

                <div className="flex justify-between">
                    <Button type="submit" disabled={isSubmitting}>
                        {isSubmitting ? (
                            <>
                                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                {t('submitting')}
                            </>
                        ) : isSuccess ? (
                            <>
                                <Check className="mr-2 h-4 w-4" />
                                {t('success')}
                            </>
                        ) : (
                            <>{offer ? t('updateOffer') : t('createOffer')}</>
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