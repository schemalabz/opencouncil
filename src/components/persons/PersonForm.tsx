"use client"
import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import Image from 'next/image'
import { useValidationMessage, useZodResolver } from "@/hooks/useLocalizedValidation"
import { useForm } from "react-hook-form"
import type * as z from "zod"
import { personFormDataSchema, personUpdateFormDataSchema, personFormSchema, type PersonFormOutput } from "@/lib/zod-schemas/person"
import { toFormData } from "@/lib/utils/formData"
import { apiErrorMessage } from "@/lib/utils/validationIssues"
import { Button } from "../../components/ui/button"
import {
    Form,
    FormControl,
    FormDescription,
    FormField,
    FormItem,
    FormLabel,
    FormMessage,
} from "../../components/ui/form"
import { Input } from "../../components/ui/input"
import { SheetClose } from "../../components/ui/sheet"
import { AuthorityType, Party, Person, Role } from '@prisma/client'
import type { PublicAdministrativeBody } from '@/lib/db/types'
import { RoleWithRelations } from '@/lib/db/types'
import { Loader2, Check, Trash2 } from "lucide-react"
import { useTranslations } from 'next-intl'
import React, { useRef } from "react"
import InputWithDerivatives from "../../components/InputWithDerivatives"
// @ts-ignore
import { toPhoneticLatin as toGreeklish } from 'greek-utils'
import { useToast } from "@/hooks/use-toast"
import { ImageCropDialog } from "@/components/ui/ImageCropDialog"
import RolesList, { type RoleType } from './RolesList'


interface PersonFormProps {
    person?: Person & { roles?: RoleWithRelations[] }
    onSuccess?: () => void
    cityId: string,
    /** The kind of the city, for the labels of the role editor; see RolesList. */
    authorityType: AuthorityType
    parties: Party[]
    administrativeBodies: PublicAdministrativeBody[]
    /**
     * Whether the viewer may change the roles. A person who claimed their own
     * page edits name and photo only; their form then sends no roles, and the
     * server keeps the roles as they are.
     */
    canEditRoles?: boolean
    /** The kinds of role the editor offers; see RolesList. */
    roleTypes?: RoleType[]
    /** The start date of a new role before the editor touches it; see RolesList. */
    defaultRoleStart?: Date | null
    /**
     * Whether the viewer may set the photo. A person whose every role is on a
     * youth council adds their photo from their own account only (#829); the
     * form of anyone else offers no photo field for them.
     */
    canEditImage?: boolean
}

export default function PersonForm({ person, parties, administrativeBodies, onSuccess, cityId, authorityType, canEditRoles = true, roleTypes, defaultRoleStart, canEditImage = true }: PersonFormProps) {
    const router = useRouter()
    const [removeImage, setRemoveImage] = useState(false)
    const [cropFile, setCropFile] = useState<File | null>(null)
    const [isSubmitting, setIsSubmitting] = useState(false)
    const [isSuccess, setIsSuccess] = useState(false)
    const [imagePreview, setImagePreview] = useState<string | null>(person?.image || null)
    const [roles, setRoles] = useState<RoleWithRelations[]>(person?.roles || [])
    const t = useTranslations('PersonForm')
    const validationMessage = useValidationMessage()
    const { toast } = useToast()
    const nameInputRef = useRef<HTMLInputElement>(null)

    const form = useForm({
        resolver: useZodResolver(personFormSchema),
        defaultValues: {
            name: person?.name || "",
            name_en: person?.name_en || "",
            name_short: person?.name_short || "",
            name_short_en: person?.name_short_en || "",
            profileUrl: person?.profileUrl || "",
        },
    })

    async function onSubmit(values: PersonFormOutput) {
        setIsSubmitting(true)
        const url = person ? `/api/cities/${cityId}/people/${person.id}` : `/api/cities/${cityId}/people`
        const method = person ? 'PUT' : 'POST'

        // Clean up roles data before sending
        const cleanRoles = roles.map(role => ({
            id: role.id,
            personId: role.personId,
            cityId: role.cityId,
            partyId: role.partyId,
            administrativeBodyId: role.administrativeBodyId,
            isHead: role.isHead,
            name: role.name,
            name_en: role.name_en,
            startDate: role.startDate,
            endDate: role.endDate,
            electedOrder: role.electedOrder
        }))

        if (canEditRoles) {
            console.log('Roles to be sent:', cleanRoles)
        }

        const fields = {
            name: values.name,
            name_en: values.name_en,
            name_short: values.name_short,
            name_short_en: values.name_short_en,
            profileUrl: values.profileUrl || "",
            image: values.image,
            // Signal removal of an existing image
            removeImage: removeImage && !values.image ? 'true' : undefined,
        }
        // A new person needs roles. An edit by a person who may not change
        // the roles leaves them out, and the server keeps them.
        const formData = person
            ? toFormData({ ...fields, roles: canEditRoles ? JSON.stringify(cleanRoles) : undefined } satisfies z.input<typeof personUpdateFormDataSchema>)
            : toFormData({ ...fields, roles: JSON.stringify(cleanRoles) } satisfies z.input<typeof personFormDataSchema>)

        console.log('FormData created, sending request to:', url)

        try {
            const controller = new AbortController()
            const timeoutId = setTimeout(() => controller.abort(), 30000) // 30 second timeout

            const response = await fetch(url, {
                method,
                body: formData,
                signal: controller.signal
            })

            clearTimeout(timeoutId)
            console.log('Response received:', response.status)

            if (response.ok) {
                setIsSuccess(true)
                setTimeout(() => setIsSuccess(false), 1000)
                if (onSuccess) {
                    onSuccess()
                }
                router.refresh() // Refresh the page to show updated data

                // Only reset form if it's a new person (not in edit mode)
                if (!person) {
                    form.reset({
                        name: "",
                        name_en: "",
                        name_short: "",
                        name_short_en: "",
                        image: undefined,
                        profileUrl: "",
                    })
                    setImagePreview(null)
                    setRemoveImage(false)
                    // Do not reset roles ever, for easier data entry
                    // setRoles([])
                    nameInputRef.current?.focus()
                }

                toast({
                    title: t('success'),
                    description: person ? t('personUpdated') : t('personCreated'),
                })
            } else {
                // The routes answer { error }: a string for a refused role,
                // the zod issues for a malformed form.
                const errorData = await response.json()
                throw new Error(apiErrorMessage(errorData, response.status, t('failedToSavePerson'), validationMessage))
            }
        } catch (error) {
            console.error('Error in form submission:', error)
            toast({
                title: t('error'),
                description: error instanceof Error
                    ? (error.name === 'AbortError'
                        ? 'Request timed out. Please try again.'
                        : error.message)
                    : t('unexpectedError'),
                variant: "destructive",
            })
        } finally {
            setIsSubmitting(false)
        }
    }

    const shorterName = (name: string) => {
        const names = name.split(' ');
        if (names.length > 1) {
            return `${names[0][0]}. ${names[names.length - 1]}`;
        }
        return name;
    }

    return (
        <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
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
                <InputWithDerivatives
                    baseName="name"
                    basePlaceholder={t('personNamePlaceholder')}
                    baseDescription={t('personNameDescription')}
                    derivatives={[
                        {
                            name: 'name_en',
                            calculate: (baseValue) => toGreeklish(baseValue),
                            placeholder: t('personNameEnPlaceholder'),
                            description: t('personNameEnDescription'),
                        },
                        {
                            name: 'name_short',
                            calculate: shorterName,
                            placeholder: t('personShortNamePlaceholder'),
                            description: t('personShortNameDescription'),
                        },
                        {
                            name: 'name_short_en',
                            calculate: (name) => toGreeklish(shorterName(name)),
                            placeholder: t('personShortNameEnPlaceholder'),
                            description: t('personShortNameEnDescription'),
                        },
                    ]}
                    form={form}
                />

                {!canEditImage && <p className="text-sm text-muted-foreground">{t('imageOwnersOnly')}</p>}
                {canEditImage && <FormField
                    control={form.control}
                    name="image"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>{t('image')}</FormLabel>
                            <FormControl>
                                <Input type="file" accept="image/*" onChange={(e) => {
                                    const file = e.target.files?.[0]
                                    if (file) setCropFile(file)
                                    e.target.value = ''
                                }} />
                            </FormControl>
                            {imagePreview && (
                                <div className="mt-2 flex items-end gap-2">
                                    <Image src={imagePreview} alt="Image preview" width={200} height={200} className="object-contain rounded-full" unoptimized />
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="icon"
                                        aria-label="Remove image"
                                        onClick={() => {
                                            form.setValue('image', undefined)
                                            setImagePreview(null)
                                            setRemoveImage(true)
                                        }}
                                    >
                                        <Trash2 className="h-4 w-4" />
                                    </Button>
                                </div>
                            )}
                            {!imagePreview && (
                                <FormDescription>
                                    {t('imageDescription')}
                                </FormDescription>
                            )}
                            <FormMessage />
                        </FormItem>
                    )}
                />}

                <ImageCropDialog
                    file={cropFile}
                    cropShape="round"
                    title={t('image')}
                    onCancel={() => setCropFile(null)}
                    onConfirm={(processed) => {
                        // The schema checks the size, and FormMessage shows its message.
                        form.setValue('image', processed, { shouldValidate: true })
                        setImagePreview(URL.createObjectURL(processed))
                        setRemoveImage(false)
                        setCropFile(null)
                    }}
                />

                <FormField
                    control={form.control}
                    name="profileUrl"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>{t('profileUrl')}</FormLabel>
                            <FormControl>
                                <Input {...field} type="url" placeholder="https://..." />
                            </FormControl>
                            <FormDescription>
                                {t('profileUrlDescription')}
                            </FormDescription>
                            <FormMessage />
                        </FormItem>
                    )}
                />

                {canEditRoles && (
                    <div className="space-y-2">
                        <h3 className="text-lg font-medium">{t('roles')}</h3>
                        <RolesList
                            personId={person?.id}
                            cityId={cityId}
                            authorityType={authorityType}
                            roles={roles}
                            parties={parties}
                            administrativeBodies={administrativeBodies}
                            onUpdate={setRoles}
                            roleTypes={roleTypes}
                            defaultStartDate={defaultRoleStart}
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
                            <>{person ? t('updatePerson') : t('createPerson')}</>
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
