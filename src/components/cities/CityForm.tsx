"use client"
import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { useValidationMessage, useZodResolver } from "@/hooks/useLocalizedValidation"
import { useForm } from "react-hook-form"
import * as z from "zod"
import { cityFormSchema, cityLanguageSchema, cityMessageLinkSchema, CITY_DEFAULTS, createCityFormDataSchema, updateCityRequestFormDataSchema } from "@/lib/zod-schemas/city"
import { getLanguageDisplayName } from "@/i18n/config"
import { toFormData } from "@/lib/utils/formData"
import { apiErrorMessage } from "@/lib/utils/validationIssues"
import { ALL_REALMS, getRealmDisplayName } from "@/lib/realm"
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
import { AuthorityType, City, CityMessage, Realm } from '@prisma/client'
import type { AdministrativeBodyWithSendSettings } from '@/lib/db/types'
import { Loader2, Trash2 } from "lucide-react"
import Image from 'next/image'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { useLocale, useTranslations } from 'next-intl'
import { useSession } from 'next-auth/react'
import InputWithDerivatives from '@/components/InputWithDerivatives'
// @ts-ignore
import { toPhoneticLatin as toGreeklish } from 'greek-utils'
import AdministrativeBodiesList from './AdministrativeBodiesList'
import CityMessageForm, { MessageFormState } from './CityMessageForm'
import CityBoundaryEditor from './CityBoundaryEditor'
import { ImageCropDialog } from '@/components/ui/ImageCropDialog'
import { CityFormSection } from './CityFormSection'
import { useRealm } from '@/hooks/useRealm'
import { getRealmBaseUrl } from '@/lib/realm'
import { authorityKey, isRegion, proposedOfficialName, proposedOfficialNameEn } from '@/lib/utils/authority'
import { getRegionOptionsForCity } from '@/lib/actions/cityRegions'
import type { RegionOption } from '@/lib/db/cityRegion'
import { cityIdFromText, cityIdWhileTyping } from '@/lib/utils/cityId'

// The official names that the form proposes from the short name.
const proposedNames = (authorityType: AuthorityType, name: string) => ({
    name_municipality: proposedOfficialName(authorityType, name),
    name_municipality_en: toGreeklish(proposedOfficialNameEn(authorityType, toGreeklish(name))) as string,
})

// The value of the "no region" item of the region select. A city id has no underscore.
const NO_REGION = '_none'

// Use shared schema from lib/schemas/city.ts
const formSchema = cityFormSchema

// The form sends one body to POST /cities and PUT /cities/{cityId}. POST takes
// the city fields and the logo. PUT also takes the logo removal and the message.
// Every field that POST requires stays required here. Only the logo differs:
// POST requires it, and an edit sends it only when it changes.
type CityRequestFields = Omit<z.input<typeof createCityFormDataSchema>, 'logoImage'> & z.input<typeof updateCityRequestFormDataSchema>

interface CityFormProps {
    city?: City
    cityMessage?: CityMessage | null
    /**
     * The realms the viewer may put a city in: every realm for a superadmin,
     * the realms a realm admin holds. Without it, the session decides.
     */
    realms?: Realm[]
    onSuccess?: () => void
}

export default function CityForm({ city, cityMessage, realms, onSuccess }: CityFormProps) {
    const router = useRouter()
    const { data: session } = useSession()
    const [logoImage, setLogoImage] = useState<File | null>(null)
    const [removeLogoImage, setRemoveLogoImage] = useState(false)
    const [cropFile, setCropFile] = useState<File | null>(null)
    const [isSubmitting, setIsSubmitting] = useState(false)
    const [formError, setFormError] = useState<string | null>(null)
    const [logoPreview, setLogoPreview] = useState<string | null>(city?.logoImage || null)
    const [timezones, setTimezones] = useState<string[]>([])
    const t = useTranslations('CityForm')
    const validationMessage = useValidationMessage()
    const locale = useLocale()
    const [administrativeBodies, setAdministrativeBodies] = useState<AdministrativeBodyWithSendSettings[]>([])
    const [boundary, setBoundary] = useState<GeoJSON.Polygon | GeoJSON.MultiPolygon | null>(null)
    const [regionOptions, setRegionOptions] = useState<RegionOption[]>([])
    // Only a municipality that exists has a region: the kind of a city never
    // changes, and the list of the regions is the list of its stored realm.
    const municipalityId = city && !isRegion(city) ? city.id : null

    // Message data for form submission - only stored when message component updates
    const [messageData, setMessageData] = useState<MessageFormState | null>(null);
    const [messageLinkError, setMessageLinkError] = useState<string | null>(null);

    const isSuperAdmin = session?.user?.isSuperAdmin ?? false
    const currentRealm = useRealm()
    // The tenant-level settings (status, language) are the realm admin's; the
    // realm itself moves only by a superadmin's hand. The API refuses the
    // rest, so the form shows each control to who may use it.
    const allowedRealms = realms ?? (isSuperAdmin ? [...ALL_REALMS] : [])
    const realmAdmin = isSuperAdmin || allowedRealms.length > 0
    // The slug is shown under the domain it will actually answer on: a city in
    // the France realm lives on the .fr host, not on opencouncil.gr.
    const urlPrefix = `${getRealmBaseUrl(currentRealm).replace(/^https?:\/\//, '')}/`

    useEffect(() => {
        // Get all available timezones
        const allTimezones = Intl.supportedValuesOf('timeZone')
        setTimezones(allTimezones)
    }, [])

    useEffect(() => {
        if (city) {
            fetch(`/api/cities/${city.id}/administrative-bodies`)
                .then(res => res.json())
                .then(data => setAdministrativeBodies(data))
                .catch(err => console.error('Failed to fetch administrative bodies:', err));
        }
    }, [city])

    useEffect(() => {
        if (!municipalityId) return
        getRegionOptionsForCity(municipalityId)
            .then(setRegionOptions)
            .catch(err => console.error('Failed to fetch regions:', err));
    }, [municipalityId])

    const form = useForm({
        resolver: useZodResolver(formSchema),
        defaultValues: {
            name: city?.name || "",
            name_en: city?.name_en || "",
            name_municipality: city?.name_municipality || "",
            name_municipality_en: city?.name_municipality_en || "",
            timezone: city?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
            id: city?.id || "",
            authorityType: city?.authorityType || CITY_DEFAULTS.authorityType,
            status: city?.status || CITY_DEFAULTS.status,
            supportsNotifications: city?.supportsNotifications ?? CITY_DEFAULTS.supportsNotifications,
            consultationsEnabled: city?.consultationsEnabled ?? CITY_DEFAULTS.consultationsEnabled,
            highlightCreationPermission: city?.highlightCreationPermission || CITY_DEFAULTS.highlightCreationPermission,
            diavgeiaUid: city?.diavgeiaUid || '',
            regionId: city?.regionId || '',
            language: city?.language || CITY_DEFAULTS.language,
            // A new city goes to the realm of the host, when the viewer holds it.
            realm: city?.realm || (allowedRealms.includes(currentRealm) ? currentRealm : allowedRealms[0] ?? CITY_DEFAULTS.realm),
        },
    })

    useEffect(() => {
        const subscription = form.watch((value, { name }) => {
            // Only auto-derive ID for new cities (not when editing existing cities)
            if (name === 'name' && !city?.id) {
                form.setValue('id', cityIdFromText(value.name || ''))
            }
        })
        return () => subscription.unsubscribe()
    }, [form, city?.id])

    // The texts follow the kind that the form shows, saved or not.
    const authority = { authorityType: form.watch('authorityType') }

    // A name that is equal to the proposal follows the kind, saved or not.
    // Any other name is the work of a person, and it stays.
    const changeAuthorityType = (next: AuthorityType) => {
        const name = form.getValues('name')
        const before = proposedNames(form.getValues('authorityType'), name)
        const after = proposedNames(next, name)
        form.setValue('authorityType', next, { shouldDirty: true })
        for (const field of ['name_municipality', 'name_municipality_en'] as const) {
            if (name && form.getValues(field) === before[field]) form.setValue(field, after[field], { shouldDirty: true })
        }
    }

    async function onSubmit(values: z.output<typeof formSchema>) {
        setIsSubmitting(true)
        setFormError(null)
        const url = city ? `/api/cities/${city.id}` : '/api/cities'
        const method = city ? 'PUT' : 'POST'
        // An admin of the city edits the message, as the save route allows.
        // Without a message, only hasMessage is sent.
        const message = city ? messageData : null
        const shownMessage = message?.hasMessage ? message : null
        // The server refuses the same link. Checked here, the error shows under
        // the link field, and not as a line with the name of the API field.
        const messageLink = shownMessage?.callToActionUrl
            ? cityMessageLinkSchema.safeParse(shownMessage.callToActionUrl)
            : null
        if (messageLink?.error) {
            const linkError = validationMessage(messageLink.error.issues[0].message)
            setMessageLinkError(linkError)
            setFormError(linkError)
            setIsSubmitting(false)
            return
        }
        const formData = toFormData({
            name: values.name,
            name_en: values.name_en,
            name_municipality: values.name_municipality,
            name_municipality_en: values.name_municipality_en,
            timezone: values.timezone,
            // Enter in the id field sends the form before the field loses focus.
            id: cityIdFromText(values.id),
            authorityType: values.authorityType,
            status: values.status,
            supportsNotifications: values.supportsNotifications.toString(),
            consultationsEnabled: values.consultationsEnabled.toString(),
            highlightCreationPermission: values.highlightCreationPermission,
            diavgeiaUid: values.diavgeiaUid || '',
            // A region and a new city send no region: the form shows the field
            // for a stored municipality only.
            regionId: municipalityId ? values.regionId || '' : undefined,
            language: values.language,
            realm: values.realm,
            geometry: boundary ? JSON.stringify(boundary) : undefined,
            logoImage: logoImage ?? undefined,
            removeLogoImage: removeLogoImage && !logoImage ? 'true' : undefined,
            hasMessage: message?.hasMessage.toString(),
            messageEmoji: shownMessage?.emoji,
            messageTitle: shownMessage?.title,
            messageDescription: shownMessage?.description,
            messageCallToActionText: shownMessage ? shownMessage.callToActionText || '' : undefined,
            messageCallToActionUrl: shownMessage ? shownMessage.callToActionUrl || '' : undefined,
            messageCallToActionExternal: shownMessage?.callToActionExternal.toString(),
            messageIsActive: shownMessage?.isActive.toString(),
        } satisfies CityRequestFields)

        try {
            const response = await fetch(url, {
                method,
                body: formData,
            })

            if (response.ok) {
                if (onSuccess) {
                    onSuccess()
                }
                router.refresh() // Refresh the page to show updated data
            } else {
                const errorData = await response.json()
                throw new Error(apiErrorMessage(errorData, response.status, t('failedToSaveCity'), validationMessage))
            }
        } catch (error) {
            console.error(t('failedToSaveCity'), error)
            setFormError(error instanceof Error ? error.message : t('unexpectedError'))
        } finally {
            setIsSubmitting(false)
        }
    }

    const handleCroppedLogo = (file: File) => {
        setLogoImage(file)
        form.setValue('logoImage', file)
        setRemoveLogoImage(false)
        const reader = new FileReader()
        reader.onloadend = () => {
            setLogoPreview(reader.result as string)
        }
        reader.readAsDataURL(file)
        setCropFile(null)
    }

    const handleRemoveLogo = () => {
        setLogoImage(null)
        form.setValue('logoImage', undefined)
        setLogoPreview(null)
        setRemoveLogoImage(true)
    }

    const refreshAdminBodies = () => {
        if (city) {
            fetch(`/api/cities/${city.id}/administrative-bodies`)
                .then(res => res.json())
                .then(data => setAdministrativeBodies(data))
                .catch(err => console.error('Failed to fetch administrative bodies:', err));
        }
    }

    return (
        <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-3">
                {formError && (
                    <div className="rounded-[8px] border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                        {formError}
                    </div>
                )}

                <CityFormSection title={t(authorityKey('sectionIdentity', authority))} hint={t('sectionIdentityHint')} defaultOpen>
                    <FormField
                        control={form.control}
                        name="authorityType"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t('authorityType')}</FormLabel>
                                <Select onValueChange={changeAuthorityType} defaultValue={field.value} disabled={!!city || !realmAdmin}>
                                    <FormControl>
                                        <SelectTrigger>
                                            <SelectValue placeholder={t('selectAuthorityType')} />
                                        </SelectTrigger>
                                    </FormControl>
                                    <SelectContent>
                                        <SelectItem value="municipality">{t('municipality')}</SelectItem>
                                        <SelectItem value="region">{t('region')}</SelectItem>
                                    </SelectContent>
                                </Select>
                                <FormDescription>
                                    {t('authorityTypeDescription')}
                                </FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    <InputWithDerivatives
                        baseName="name"
                        basePlaceholder={t('cityNamePlaceholder')}
                        baseDescription={t('cityNameDescription')}
                        derivatives={[
                            { name: "name_en", calculate: (baseValue) => toGreeklish(baseValue), placeholder: t('cityNameEnPlaceholder'), description: t('cityNameEnDescription') },
                            { name: "name_municipality", calculate: (baseValue) => proposedNames(authority.authorityType, baseValue).name_municipality, placeholder: t(authorityKey('cityMunicipalityPlaceholder', authority)), description: t(authorityKey('cityMunicipalityDescription', authority)) },
                            { name: "name_municipality_en", calculate: (baseValue) => proposedNames(authority.authorityType, baseValue).name_municipality_en, placeholder: t(authorityKey('cityMunicipalityEnPlaceholder', authority)), description: t(authorityKey('cityMunicipalityEnDescription', authority)) },
                        ]}
                        form={form}
                    />
                    <FormField
                        control={form.control}
                        name="logoImage"
                        render={() => (
                            <FormItem>
                                <FormLabel>{t('logoImage')}</FormLabel>
                                <FormControl>
                                    <Input
                                        type="file"
                                        accept="image/*"
                                        onChange={(e) => {
                                            const file = e.target.files?.[0]
                                            if (file) setCropFile(file)
                                            e.target.value = ''
                                        }}
                                    />
                                </FormControl>
                                {!logoPreview && (
                                    <FormDescription>
                                        {t('logoImageDescription')}
                                    </FormDescription>
                                )}
                                {logoPreview && (
                                    <div className="mt-2 flex items-end gap-2">
                                        <Image
                                            src={logoPreview}
                                            alt={t('logoPreview')}
                                            width={100}
                                            height={100}
                                            className="object-contain"
                                        />
                                        <Button
                                            type="button"
                                            variant="outline"
                                            size="icon"
                                            aria-label="Remove logo"
                                            onClick={handleRemoveLogo}
                                        >
                                            <Trash2 className="h-4 w-4" />
                                        </Button>
                                    </div>
                                )}
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                </CityFormSection>

                <CityFormSection title={t('sectionSettings')} hint={t('sectionSettingsHint')}>
                    <FormField
                        control={form.control}
                        name="id"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t('cityId')}</FormLabel>
                                <FormControl>
                                    <div className="flex items-center gap-1">
                                        <span className="shrink-0 text-sm text-muted-foreground">{urlPrefix}</span>
                                        <Input
                                            {...field}
                                            onChange={(e) => field.onChange(cityIdWhileTyping(e.target.value))}
                                            onBlur={() => {
                                                field.onChange(cityIdFromText(field.value))
                                                field.onBlur()
                                            }}
                                        />
                                    </div>
                                </FormControl>
                                <FormDescription>
                                    {t('cityIdDescription')}
                                </FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    <FormField
                        control={form.control}
                        name="timezone"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t('timezone')}</FormLabel>
                                <Select onValueChange={field.onChange} defaultValue={field.value}>
                                    <FormControl>
                                        <SelectTrigger>
                                            <SelectValue placeholder={t('selectTimezone')} />
                                        </SelectTrigger>
                                    </FormControl>
                                    <SelectContent>
                                        {timezones.map((tz) => (
                                            <SelectItem key={tz} value={tz}>
                                                {tz}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                                <FormDescription>
                                    {t('timezoneDescription')}
                                </FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    <FormField
                        control={form.control}
                        name="diavgeiaUid"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t('diavgeiaUid')}</FormLabel>
                                <FormControl>
                                    <Input
                                        placeholder={t('diavgeiaUidPlaceholder')}
                                        {...field}
                                    />
                                </FormControl>
                                <FormDescription>
                                    {t('diavgeiaUidDescription')}
                                </FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    {municipalityId && (
                        <FormField
                            control={form.control}
                            name="regionId"
                            render={({ field }) => (
                                <FormItem>
                                    <FormLabel>{t('partOf')}</FormLabel>
                                    {/* Radix refuses an item with an empty value, so "no region" has its own. */}
                                    <Select
                                        onValueChange={value => field.onChange(value === NO_REGION ? '' : value)}
                                        value={field.value || NO_REGION}
                                    >
                                        <FormControl>
                                            <SelectTrigger>
                                                <SelectValue />
                                            </SelectTrigger>
                                        </FormControl>
                                        <SelectContent>
                                            <SelectItem value={NO_REGION}>{t('partOfNone')}</SelectItem>
                                            {regionOptions.map(region => (
                                                <SelectItem key={region.id} value={region.id}>{region.name_municipality}</SelectItem>
                                            ))}
                                            {/* The stored region stays an option while the list loads. */}
                                            {field.value && !regionOptions.some(region => region.id === field.value) && (
                                                <SelectItem value={field.value}>{field.value}</SelectItem>
                                            )}
                                        </SelectContent>
                                    </Select>
                                    <FormDescription>
                                        {t('partOfDescription')}
                                    </FormDescription>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />
                    )}
                    <FormField
                        control={form.control}
                        name="supportsNotifications"
                        render={({ field }) => (
                            <FormItem className="flex flex-row items-center justify-between gap-4 rounded-[8px] border border-border p-3">
                                <div className="space-y-0.5">
                                    <FormLabel>{t('supportsNotifications')}</FormLabel>
                                    <FormDescription>
                                        {t('supportsNotificationsDescription')}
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
                        name="consultationsEnabled"
                        render={({ field }) => (
                            <FormItem className="flex flex-row items-center justify-between gap-4 rounded-[8px] border border-border p-3">
                                <div className="space-y-0.5">
                                    <FormLabel>{t('consultationsEnabled')}</FormLabel>
                                    <FormDescription>
                                        {t('consultationsEnabledDescription')}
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
                </CityFormSection>

                <CityFormSection title={t('boundary')} hint={t(authorityKey('boundaryDescription', authority))}>
                    <CityBoundaryEditor cityId={city?.id} authorityType={authority.authorityType} onBoundaryChange={setBoundary} />
                </CityFormSection>

                {city && (
                    <CityFormSection title={t('administrativeBodies')} hint={t(authorityKey('administrativeBodiesHint', authority))}>
                        <AdministrativeBodiesList
                            cityId={city.id}
                            authorityType={city.authorityType}
                            bodies={administrativeBodies}
                            onUpdate={refreshAdminBodies}
                        />
                    </CityFormSection>
                )}

                {city && (
                    <CityMessageForm
                        existingMessage={cityMessage}
                        onMessageChange={(data) => {
                            setMessageData(data)
                            setMessageLinkError(null)
                        }}
                        callToActionUrlError={messageLinkError}
                    />
                )}

                {realmAdmin && (
                    <CityFormSection title={t('adminSettings')} hint={t('adminSettingsHint')} restricted>
                        <FormField
                            control={form.control}
                            name="status"
                            render={({ field }) => (
                                <FormItem>
                                    <FormLabel>{t('status')}</FormLabel>
                                    <Select onValueChange={field.onChange} defaultValue={field.value}>
                                        <FormControl>
                                            <SelectTrigger>
                                                <SelectValue placeholder={t('selectStatus')} />
                                            </SelectTrigger>
                                        </FormControl>
                                        <SelectContent>
                                            <SelectItem value="pending">{t('statusPending')}</SelectItem>
                                            <SelectItem value="demo">{t('statusDemo')}</SelectItem>
                                            <SelectItem value="supported">{t('statusSupported')}</SelectItem>
                                        </SelectContent>
                                    </Select>
                                    <FormDescription>
                                        {t('statusDescription')}
                                    </FormDescription>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />
                        <FormField
                            control={form.control}
                            name="highlightCreationPermission"
                            render={({ field }) => (
                                <FormItem>
                                    <FormLabel>{t('highlightCreationPermission')}</FormLabel>
                                    <Select onValueChange={field.onChange} defaultValue={field.value}>
                                        <FormControl>
                                            <SelectTrigger>
                                                <SelectValue placeholder={t('selectHighlightCreationPermission')} />
                                            </SelectTrigger>
                                        </FormControl>
                                        <SelectContent>
                                            <SelectItem value="ADMINS_ONLY">{t('highlightCreationAdminsOnly')}</SelectItem>
                                            <SelectItem value="EVERYONE">{t('highlightCreationEveryone')}</SelectItem>
                                        </SelectContent>
                                    </Select>
                                    <FormDescription>
                                        {t('highlightCreationPermissionDescription')}
                                    </FormDescription>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />
                        {(isSuperAdmin || !city) && (
                            <FormField
                                control={form.control}
                                name="realm"
                                render={({ field }) => (
                                    <FormItem>
                                        <FormLabel>{t('realm')}</FormLabel>
                                        <Select onValueChange={field.onChange} defaultValue={field.value}>
                                            <FormControl>
                                                <SelectTrigger>
                                                    <SelectValue placeholder={t('selectRealm')} />
                                                </SelectTrigger>
                                            </FormControl>
                                            <SelectContent>
                                                {allowedRealms.map((realm) => (
                                                    <SelectItem key={realm} value={realm}>{getRealmDisplayName(realm, locale)}</SelectItem>
                                                ))}
                                            </SelectContent>
                                        </Select>
                                        <FormDescription>
                                            {t(authorityKey('realmDescription', authority))}
                                        </FormDescription>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />
                        )}
                        <FormField
                            control={form.control}
                            name="language"
                            render={({ field }) => (
                                <FormItem>
                                    <FormLabel>{t('language')}</FormLabel>
                                    <Select onValueChange={field.onChange} defaultValue={field.value}>
                                        <FormControl>
                                            <SelectTrigger>
                                                <SelectValue placeholder={t('selectLanguage')} />
                                            </SelectTrigger>
                                        </FormControl>
                                        <SelectContent>
                                            {cityLanguageSchema.options.map((language) => (
                                                <SelectItem key={language} value={language}>{getLanguageDisplayName(language, locale)}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    <FormDescription>
                                        {t('languageDescription')}
                                    </FormDescription>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />
                    </CityFormSection>
                )}

                <ImageCropDialog
                    file={cropFile}
                    cropShape="rect"
                    title={t('logoImage')}
                    onCancel={() => setCropFile(null)}
                    onConfirm={handleCroppedLogo}
                />

                {/* Pinned: the sheet is six sections tall with everything open, and
                    the button that commits them should never be the thing you have
                    to scroll back to. */}
                <div className="sticky bottom-0 -mx-6 -mb-6 flex items-center justify-end gap-2 border-t border-border bg-background/95 px-6 py-3 backdrop-blur-sm">
                    <SheetClose asChild>
                        <Button type="button" variant="ghost">{t('cancel')}</Button>
                    </SheetClose>
                    <Button type="submit" disabled={isSubmitting}>
                        {isSubmitting ? (
                            <>
                                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                {t('submitting')}
                            </>
                        ) : (
                            <>{city ? t('updateCity') : t('createCity')}</>
                        )}
                    </Button>
                </div>
            </form>
        </Form>
    )
}
