"use client"
import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import type { FieldValues, Path, UseFormReturn } from "react-hook-form"
import type { AuthorityType, DocumentKind } from '@prisma/client'
import {
    FormControl,
    FormDescription,
    FormField,
    FormItem,
    FormLabel,
    FormMessage,
} from "@/components/ui/form"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { getDocumentTemplateOptions } from '@/lib/actions/documentTemplates'
import type { DocumentTemplateOption } from '@/lib/db/types'
import { DOCUMENT_KINDS, MAX_WAIT_DAYS_LIMIT, MINUTES_THRESHOLD_DAYS } from '@/lib/documents/settings'
import { authorityHasDocument } from '@/lib/utils/authority'
import type { DocumentSendCards } from '@/lib/zod-schemas/administrativeBody'

interface DocumentSendFieldsProps<T extends FieldValues & { documentSendSettings: DocumentSendCards }> {
    form: UseFormReturn<T>
    /** A region has no card for the minutes (authorityHasDocument). */
    authorityType: AuthorityType
    /** Shows the template of each document and the days that the minutes wait (#1036). The routes refuse both from any other person. */
    superadmin?: boolean
}

/** The value of the template select for a send with no template: the select takes no empty value. */
const BUILT_IN_TEMPLATE = 'built-in'

/**
 * The "Αποστολή Εγγράφων" section: one card per document, with its switch,
 * its To address and its CC list. The body form of the city and the page of
 * the body both edit the settings through it (#874). The body form of the
 * city also shows a superadmin the template of each document and the days
 * that the minutes wait (#1036).
 */
export function DocumentSendFields<T extends FieldValues & { documentSendSettings: DocumentSendCards }>({ form, authorityType, superadmin = false }: DocumentSendFieldsProps<T>) {
    const t = useTranslations('AdministrativeBodiesList')
    const path = (document: DocumentKind, field?: 'enabled' | 'to' | 'cc' | 'templateId' | 'maxWaitDays') =>
        (field ? `documentSendSettings.${document}.${field}` : `documentSendSettings.${document}`) as Path<T>

    // Null until the list arrives: the select of a stored template shows no name before that
    const [templates, setTemplates] = useState<DocumentTemplateOption[] | null>(null)
    useEffect(() => {
        if (!superadmin) return
        let current = true
        getDocumentTemplateOptions().then(options => { if (current) setTemplates(options) })
        return () => { current = false }
    }, [superadmin])

    return (
        <div className="space-y-3">
            <div>
                <h3 className="text-sm font-medium">{t('documentSends.title')}</h3>
                <p className="text-sm text-muted-foreground">{t('documentSends.description')}</p>
            </div>
            {DOCUMENT_KINDS.filter(document => authorityHasDocument({ authorityType }, document)).map((document) => {
                const enabled = form.watch(path(document, 'enabled'))
                const maxWaitDays: number | null = form.watch(path(document, 'maxWaitDays'))
                // An address typed and then switched off still fails its check, so its field stays in view
                const addressError = form.getFieldState(path(document), form.formState).invalid
                return (
                    <div key={document} className="space-y-3 rounded-lg border p-3">
                        <FormField
                            control={form.control}
                            name={path(document, 'enabled')}
                            render={({ field }) => (
                                <FormItem className="space-y-1">
                                    {/* The name and the switch share the first line; the description sits under the name */}
                                    <div className="flex items-center justify-between gap-4">
                                        <FormLabel className="text-sm font-medium">{t(`documentSends.documents.${document}.name`)}</FormLabel>
                                        <FormControl>
                                            <Switch checked={field.value} onCheckedChange={field.onChange} />
                                        </FormControl>
                                    </div>
                                    <FormDescription>
                                        {t(`documentSends.documents.${document}.description`, { days: maxWaitDays ?? MINUTES_THRESHOLD_DAYS })}
                                    </FormDescription>
                                </FormItem>
                            )}
                        />
                        {/* The addresses show for a document that is on, where the schema requires a To address, and for one whose addresses fail their check */}
                        {(enabled || addressError) && (
                            <>
                                <FormField
                                    control={form.control}
                                    name={path(document, 'to')}
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>{t('documentSends.to')}</FormLabel>
                                            <FormControl>
                                                <Input {...field} type="email" placeholder={t('documentSends.toPlaceholder')} />
                                            </FormControl>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name={path(document, 'cc')}
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>{t('documentSends.cc')}</FormLabel>
                                            <FormControl>
                                                <Input {...field} type="text" placeholder={t('documentSends.ccPlaceholder')} />
                                            </FormControl>
                                            <FormDescription>{t('documentSends.ccDescription')}</FormDescription>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                            </>
                        )}
                        {superadmin && templates && (
                            <FormField
                                control={form.control}
                                name={path(document, 'templateId')}
                                render={({ field }) => (
                                    <FormItem>
                                        <FormLabel>{t('documentSends.template')}</FormLabel>
                                        <Select
                                            value={field.value ?? BUILT_IN_TEMPLATE}
                                            onValueChange={value => field.onChange(value === BUILT_IN_TEMPLATE ? null : value)}
                                        >
                                            <FormControl>
                                                <SelectTrigger>
                                                    <SelectValue />
                                                </SelectTrigger>
                                            </FormControl>
                                            <SelectContent>
                                                <SelectItem value={BUILT_IN_TEMPLATE}>{t(`documentSends.builtInTemplate.${document}`)}</SelectItem>
                                                {templates.map(template => (
                                                    <SelectItem key={template.id} value={template.id}>{template.name}</SelectItem>
                                                ))}
                                            </SelectContent>
                                        </Select>
                                        <FormDescription>{t('documentSends.templateDescription')}</FormDescription>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />
                        )}
                        {superadmin && document === 'minutes' && (
                            <FormField
                                control={form.control}
                                name={path(document, 'maxWaitDays')}
                                render={({ field }) => (
                                    <FormItem>
                                        <FormLabel>{t('documentSends.maxWaitDays')}</FormLabel>
                                        <FormControl>
                                            <Input
                                                type="number"
                                                min={1}
                                                max={MAX_WAIT_DAYS_LIMIT}
                                                step={1}
                                                className="w-28"
                                                placeholder={String(MINUTES_THRESHOLD_DAYS)}
                                                name={field.name}
                                                ref={field.ref}
                                                onBlur={field.onBlur}
                                                value={field.value ?? ''}
                                                onChange={event => field.onChange(event.target.value === '' ? null : event.target.valueAsNumber)}
                                            />
                                        </FormControl>
                                        <FormDescription>{t('documentSends.maxWaitDaysDescription', { days: MINUTES_THRESHOLD_DAYS })}</FormDescription>
                                        <FormMessage />
                                    </FormItem>
                                )}
                            />
                        )}
                    </div>
                )
            })}
        </div>
    )
}
