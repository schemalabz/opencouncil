"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { useLocale, useTranslations } from "next-intl"
import { CopyPlus, FilePlus2, Pencil, Trash2 } from "lucide-react"
import type { DocumentKind, DocumentLayout } from "@prisma/client"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ConfirmDeleteDialog } from "@/components/ui/confirm-delete-dialog"
import { toast } from "@/hooks/use-toast"
import { removeDocumentTemplate } from "@/lib/actions/documentTemplates"
import type { DocumentTemplateWithUses, PreviewCity } from "@/lib/db/types"
import type { BlockDescriptor } from "@/lib/documents/block"
import type { DocumentTemplate } from "@/lib/documents/templates"
import { formatDate } from "@/lib/formatters/time"
import { SECTION_HEADING } from "./styles"
import { TemplateEditor, type EditedTemplate } from "./template-editor"

interface DocumentTemplatesPageProps {
    templates: DocumentTemplateWithUses[]
    /** The two documents that the code defines. A send with no template prints the one of its kind. */
    builtIn: { kind: DocumentKind; template: DocumentTemplate }[]
    catalog: BlockDescriptor[]
    layouts: DocumentLayout[]
    cities: PreviewCity[]
}

/**
 * The document templates (#1036): the list, and the editor of one template.
 * "New template from this one" opens the editor with the blocks of its source
 * and no id, so the save writes a new template and the source stays as it is.
 */
export function DocumentTemplatesPage({ templates, builtIn, catalog, layouts, cities }: DocumentTemplatesPageProps) {
    const t = useTranslations("admin.documentTemplates")
    const locale = useLocale()
    const router = useRouter()
    const [editing, setEditing] = useState<EditedTemplate | null>(null)
    const [deleting, setDeleting] = useState<DocumentTemplateWithUses | null>(null)

    const newFrom = ({ name, layout, blocks }: DocumentTemplate): EditedTemplate =>
        ({ id: null, name: t("copyName", { name }), layout, blocks, inUse: false, source: name })

    if (editing) {
        return (
            <TemplateEditor
                // A new editor for each template: its state starts from the template that it opens
                key={editing.id ?? `new:${editing.name}`}
                template={editing}
                catalog={catalog}
                layouts={layouts}
                cities={cities}
                onClose={() => setEditing(null)}
                onSaved={() => {
                    setEditing(null)
                    router.refresh()
                }}
            />
        )
    }

    const remove = async (template: DocumentTemplateWithUses) => {
        try {
            const result = await removeDocumentTemplate(template.id)
            if (result.ok) toast({ title: t("deleted") })
            else toast({ title: t(`refusals.${result.reason}`, { detail: result.detail ?? "" }), variant: "destructive" })
        } catch {
            toast({ title: t("failed"), variant: "destructive" })
        } finally {
            setDeleting(null)
        }
        router.refresh()
    }

    /** The blocks of a template by name, in the order of the print. */
    const blockNames = (blocks: DocumentTemplate["blocks"]) => blocks.map(({ type }) => {
        const descriptor = catalog.find(entry => entry.type === type)
        return descriptor ? (locale === "el" ? descriptor.label.el : descriptor.label.en) : t("unknownBlock", { type })
    }).join(" · ")

    const summary = (template: DocumentTemplate) => (
        <>
            <p className="text-sm text-muted-foreground">
                {t(`layouts.${template.layout}`)} · {t("blocksCount", { count: template.blocks.length })}
            </p>
            {template.blocks.length > 0 && (
                <p className="text-sm">
                    <span className="text-muted-foreground">{t("contains")}</span> {blockNames(template.blocks)}
                </p>
            )}
        </>
    )

    return (
        <div className="flex max-w-5xl flex-col gap-10 p-6">
            <header className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="max-w-3xl">
                        <h1 className="text-2xl font-bold">{t("title")}</h1>
                        <p className="mt-1 text-muted-foreground">{t("lead")}</p>
                    </div>
                    <Button onClick={() => setEditing({ id: null, name: "", layout: layouts[0], blocks: [], inUse: false })}>
                        <FilePlus2 className="mr-2 h-4 w-4" aria-hidden="true" />
                        {t("createBlank")}
                    </Button>
                </div>
                <div className="rounded-lg border bg-muted/40 p-4 text-sm">
                    <p className="font-medium">{t("howTitle")}</p>
                    <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted-foreground">
                        <li>{t("how.create")}</li>
                        <li>{t("how.build")}</li>
                        <li>{t("how.assign")}</li>
                    </ol>
                </div>
            </header>

            <section className="space-y-3" aria-labelledby="stored-templates">
                <h2 id="stored-templates" className={SECTION_HEADING}>{t("stored.title")}</h2>
                {templates.length === 0
                    ? <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">{t("stored.empty")}</p>
                    : (
                        <ul className="space-y-3">
                            {templates.map(template => {
                                const inUse = template.sendSettings.length > 0
                                return (
                                    <li key={template.id} className="space-y-3 rounded-lg border p-4">
                                        <div className="space-y-1">
                                            <div className="font-medium">{template.name}</div>
                                            {summary(template)}
                                        </div>
                                        <div className="text-sm">
                                            {inUse
                                                ? (
                                                    <>
                                                        <span className="text-muted-foreground">{t("usedBy")}</span>
                                                        <ul className="mt-0.5 list-disc pl-5">
                                                            {template.sendSettings.map(({ kind, administrativeBody: body }) => (
                                                                <li key={`${body.id}:${kind}`}>
                                                                    {t("use", { city: body.city.name, body: body.name, kind: t(`kinds.${kind}`) })}
                                                                </li>
                                                            ))}
                                                        </ul>
                                                    </>
                                                )
                                                : <span className="text-muted-foreground">{t("noUses")}</span>}
                                        </div>
                                        <div className="flex flex-wrap items-center gap-2 border-t pt-3">
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                aria-label={t("editNamed", { name: template.name })}
                                                onClick={() => setEditing({ ...template, inUse })}
                                            >
                                                <Pencil className="mr-2 h-4 w-4" aria-hidden="true" />
                                                {t("edit")}
                                            </Button>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                aria-label={t("newFromNamed", { name: template.name })}
                                                onClick={() => setEditing(newFrom(template))}
                                            >
                                                <CopyPlus className="mr-2 h-4 w-4" aria-hidden="true" />
                                                {t("newFrom")}
                                            </Button>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                className="text-destructive hover:text-destructive"
                                                aria-label={t("deleteNamed", { name: template.name })}
                                                // The server refuses this delete too: a send carries the template
                                                disabled={inUse}
                                                onClick={() => setDeleting(template)}
                                            >
                                                <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />
                                                {t("delete")}
                                            </Button>
                                            {inUse && <span className="text-xs text-muted-foreground">{t("deleteBlocked")}</span>}
                                            <span className="ml-auto whitespace-nowrap text-xs text-muted-foreground">
                                                {t("updated", { date: formatDate(template.updatedAt, undefined, locale) })}
                                            </span>
                                        </div>
                                    </li>
                                )
                            })}
                        </ul>
                    )}
            </section>

            <section className="space-y-3" aria-labelledby="built-in-documents">
                <div className="max-w-3xl">
                    <h2 id="built-in-documents" className={SECTION_HEADING}>{t("builtIn.title")}</h2>
                    <p className="text-sm text-muted-foreground">{t("builtIn.lead")}</p>
                </div>
                <ul className="space-y-3">
                    {builtIn.map(({ kind, template }) => (
                        <li key={kind} className="flex flex-wrap items-start justify-between gap-4 rounded-lg border p-4">
                            <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-medium">{template.name}</span>
                                    <Badge variant="secondary">{t("defaultBadge")}</Badge>
                                </div>
                                {summary(template)}
                            </div>
                            <Button
                                variant="outline"
                                size="sm"
                                aria-label={t("newFromNamed", { name: template.name })}
                                onClick={() => setEditing(newFrom(template))}
                            >
                                <CopyPlus className="mr-2 h-4 w-4" aria-hidden="true" />
                                {t("newFrom")}
                            </Button>
                        </li>
                    ))}
                </ul>
            </section>

            {deleting && (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={open => { if (!open) setDeleting(null) }}
                    title={t("deleteTitle")}
                    description={t("deleteDescription")}
                    itemName={deleting.name}
                    onConfirm={() => remove(deleting)}
                />
            )}
        </div>
    )
}
