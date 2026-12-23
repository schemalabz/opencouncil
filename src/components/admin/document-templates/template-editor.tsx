"use client"

import { useRef, useState } from "react"
import { useLocale, useTranslations } from "next-intl"
import {
    DndContext,
    closestCenter,
    KeyboardSensor,
    PointerSensor,
    useSensor,
    useSensors,
    type DragEndEvent,
} from "@dnd-kit/core"
import {
    arrayMove,
    SortableContext,
    sortableKeyboardCoordinates,
    useSortable,
    verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { ArrowDown, ArrowLeft, ArrowUp, GripVertical, Loader2, Plus, Save, Trash2, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { toast } from "@/hooks/use-toast"
import { saveDocumentTemplate, type TemplateRefusal } from "@/lib/actions/documentTemplates"
import type { PreviewCity } from "@/lib/db/types"
import { neededBlocks, type BlockDescriptor, type Label as BlockLabel } from "@/lib/documents/block"
import { LAYOUT_NAMES } from "@/lib/documents/layouts"
import type { DocumentTemplate } from "@/lib/documents/templates"
import { MAX_TEMPLATE_BLOCKS, type DocumentTemplateInput } from "@/lib/zod-schemas/documentTemplate"
import { SECTION_HEADING } from "./styles"
import { TemplatePreview } from "./template-preview"
import { AdminPage } from "@/components/admin/AdminPage";

/** A template in the editor. A template with no id is new: its save writes a new row. */
export interface EditedTemplate extends DocumentTemplate {
    id: string | null
    /** A send of a body carries the stored template, so a save changes the documents of that body. */
    inUse: boolean
    /** The name of the document that a new template takes its blocks from. */
    source?: string
}

/** A block of the list. The key follows the block when it moves, and two blocks of one type have two keys. */
interface EditorBlock {
    key: string
    type: string
    settings: Record<string, string>
}

type NameOf = (label: BlockLabel) => string

function BlockRow({ block, name, position, last, descriptor, nameOf, onSetting, onStep, onRemove }: {
    block: EditorBlock
    name: string
    /** The place of the block in the document, from 1. */
    position: number
    last: boolean
    /** Undefined for a type that the platform has no more. */
    descriptor: BlockDescriptor | undefined
    nameOf: NameOf
    onSetting: (key: string, value: string) => void
    onStep: (by: -1 | 1) => void
    onRemove: () => void
}) {
    const t = useTranslations("admin.documentTemplates.editor")
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: block.key })

    return (
        <li
            ref={setNodeRef}
            style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 }}
            className={`flex items-start gap-3 rounded-lg border bg-card p-3 ${descriptor ? "" : "border-destructive"}`}
        >
            <button
                type="button"
                {...attributes}
                {...listeners}
                aria-label={t("drag", { name })}
                title={t("dragHint")}
                className="mt-0.5 cursor-grab rounded text-muted-foreground hover:text-foreground active:cursor-grabbing"
            >
                <GripVertical className="h-5 w-5" aria-hidden="true" />
            </button>
            <span aria-hidden="true" className="mt-0.5 w-5 shrink-0 text-right text-sm text-muted-foreground">{position}.</span>
            <div className="min-w-0 flex-1 space-y-2">
                <div>
                    <span className="font-medium">{name}</span>
                    <p className={`text-sm ${descriptor ? "text-muted-foreground" : "text-destructive"}`}>
                        {descriptor ? nameOf(descriptor.description) : t("unknownBlock")}
                    </p>
                </div>
                {descriptor && Object.entries(descriptor.settings).map(([key, choice]) => {
                    const id = `${block.key}-${key}`
                    return (
                        <div key={key} className="flex flex-wrap items-center gap-2">
                            <Label htmlFor={id} className="text-sm font-normal text-muted-foreground">{nameOf(choice.label)}</Label>
                            {/* A template that holds no value prints the first option */}
                            <Select value={block.settings[key] ?? choice.options[0].value} onValueChange={value => onSetting(key, value)}>
                                <SelectTrigger id={id} className="h-8 w-auto min-w-48">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {choice.options.map(option => (
                                        <SelectItem key={option.value} value={option.value}>{nameOf(option.label)}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    )
                })}
            </div>
            <div className="flex shrink-0 items-center gap-1">
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8"
                    aria-label={t("moveUp", { name })}
                    title={t("moveUpHint")}
                    disabled={position === 1}
                    onClick={() => onStep(-1)}
                >
                    <ArrowUp className="h-4 w-4" aria-hidden="true" />
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8"
                    aria-label={t("moveDown", { name })}
                    title={t("moveDownHint")}
                    disabled={last}
                    onClick={() => onStep(1)}
                >
                    <ArrowDown className="h-4 w-4" aria-hidden="true" />
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    aria-label={t("removeNamed", { name })}
                    onClick={onRemove}
                >
                    <Trash2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
                    {t("remove")}
                </Button>
            </div>
        </li>
    )
}

/**
 * The editor of one template (#1036): its name, its layout and its blocks in
 * the order of the print. The blocks and their choices come from the list of
 * the platform (`catalog`), so a new block shows here with no change to this
 * file. The server checks the template again on the save.
 */
export function TemplateEditor({ template, catalog, cities, onClose, onSaved }: {
    template: EditedTemplate
    catalog: BlockDescriptor[]
    cities: PreviewCity[]
    onClose: () => void
    onSaved: () => void
}) {
    const t = useTranslations("admin.documentTemplates")
    const locale = useLocale()
    const nameOf: NameOf = label => locale === "el" ? label.el : label.en
    const descriptorOf = (type: string) => catalog.find(entry => entry.type === type)
    /** The name of a block for the person. The type itself, for a type that the platform has no more. */
    const blockName = (type: string) => {
        const descriptor = descriptorOf(type)
        return descriptor ? nameOf(descriptor.label) : type
    }

    const [name, setName] = useState(template.name)
    const [layout, setLayout] = useState(template.layout)
    const [blocks, setBlocks] = useState<EditorBlock[]>(() =>
        template.blocks.map(({ type, settings }, index) => ({ key: `block-${index}`, type, settings: { ...settings } })))
    const nextKey = useRef(template.blocks.length)
    const [changed, setChanged] = useState(false)
    const [saving, setSaving] = useState(false)
    const [refusal, setRefusal] = useState<TemplateRefusal | null>(null)

    const sensors = useSensors(
        useSensor(PointerSensor),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
    )

    const touched = () => {
        setChanged(true)
        setRefusal(null)
    }
    const change = (next: (current: EditorBlock[]) => EditorBlock[]) => {
        setBlocks(next)
        touched()
    }
    const moved = ({ active, over }: DragEndEvent) => {
        if (!over || active.id === over.id) return
        change(current => arrayMove(
            current,
            current.findIndex(block => block.key === active.id),
            current.findIndex(block => block.key === over.id),
        ))
    }
    const add = (type: string) => {
        const key = `block-${nextKey.current++}`
        change(current => [...current, { key, type, settings: {} }])
    }
    const close = () => {
        if (!changed || window.confirm(t("editor.discardConfirm"))) onClose()
    }

    // The same faults that the server names (templateProblems), in the language of the page
    const held = new Set(blocks.map(block => block.type))
    const problems = [...new Set([
        ...(name.trim().length < 2 ? [t("problems.name")] : []),
        ...(blocks.length === 0 ? [t("problems.empty")] : []),
        ...blocks.flatMap(block => {
            const descriptor = descriptorOf(block.type)
            if (!descriptor) return [t("problems.unknown", { type: block.type })]
            return neededBlocks(descriptor, block.settings)
                .filter(needed => !held.has(needed))
                .map(needed => t("problems.needs", { block: nameOf(descriptor.label), needed: blockName(needed) }))
        }),
    ])]

    const input: DocumentTemplateInput = {
        name: name.trim(),
        layout,
        blocks: blocks.map(({ type, settings }) => Object.keys(settings).length > 0 ? { type, settings } : { type }),
    }

    const save = async () => {
        setSaving(true)
        try {
            const result = await saveDocumentTemplate(template.id, input)
            if (!result.ok) {
                setRefusal(result)
                return
            }
            toast({ title: t("editor.saved") })
            onSaved()
        } catch {
            // The request did not reach the server, or the server gave no answer: the editor keeps the changes
            toast({ title: t("failed"), variant: "destructive" })
        } finally {
            setSaving(false)
        }
    }

    const full = blocks.length >= MAX_TEMPLATE_BLOCKS

    return (
        <AdminPage width="medium">
            <div>
                <Button type="button" variant="ghost" size="sm" className="-ml-3" onClick={close} disabled={saving}>
                    <ArrowLeft className="mr-2 h-4 w-4" aria-hidden="true" />
                    {t("editor.back")}
                </Button>
                <h1 className="mt-2 text-[1.75rem] leading-9 tracking-[-0.02em]">{template.id ? t("editor.editTitle") : t("editor.newTitle")}</h1>
                {template.source && <p className="mt-1 text-sm text-muted-foreground">{t("editor.basedOn", { name: template.source })}</p>}
                {template.inUse && (
                    <p className="mt-3 flex items-start gap-2 rounded-lg bg-orange/10 p-3 text-sm">
                        <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-orange" aria-hidden="true" />
                        {t("editor.inUse")}
                    </p>
                )}
            </div>

            {/* The save sends the template as it is at the click. A change after the click would be lost when the editor closes. */}
            <div className="flex flex-col gap-8" inert={saving}>
            <section className="space-y-3" aria-labelledby="template-basics">
                <h2 id="template-basics" className={SECTION_HEADING}>{t("editor.steps.basics")}</h2>
                <div className="grid gap-4 sm:grid-cols-[1fr_18rem]">
                    <div className="space-y-1.5">
                        <Label htmlFor="template-name">{t("editor.name")}</Label>
                        <Input
                            id="template-name"
                            value={name}
                            maxLength={120}
                            placeholder={t("editor.namePlaceholder")}
                            onChange={event => { setName(event.target.value); touched() }}
                        />
                        <p className="text-sm text-muted-foreground">{t("editor.nameDescription")}</p>
                    </div>
                    <div className="space-y-1.5">
                        <Label htmlFor="template-layout">{t("editor.layout")}</Label>
                        <Select
                            value={layout}
                            onValueChange={value => { setLayout(LAYOUT_NAMES.find(candidate => candidate === value) ?? layout); touched() }}
                        >
                            <SelectTrigger id="template-layout">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {LAYOUT_NAMES.map(option => <SelectItem key={option} value={option}>{t(`layouts.${option}`)}</SelectItem>)}
                            </SelectContent>
                        </Select>
                        <p className="text-sm text-muted-foreground">{t(`layoutDescriptions.${layout}`)}</p>
                    </div>
                </div>
            </section>

            <section className="space-y-3" aria-labelledby="template-blocks">
                <div>
                    <h2 id="template-blocks" className={SECTION_HEADING}>{t("editor.steps.blocks")}</h2>
                    <p className="text-sm text-muted-foreground">{t("editor.blocksLead")}</p>
                </div>
                {blocks.length === 0
                    ? <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">{t("editor.blocksEmpty")}</p>
                    : (
                        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={moved}>
                            <SortableContext items={blocks.map(block => block.key)} strategy={verticalListSortingStrategy}>
                                <ol aria-labelledby="template-blocks" className="space-y-2">
                                    {blocks.map((block, index) => (
                                        <BlockRow
                                            key={block.key}
                                            block={block}
                                            name={blockName(block.type)}
                                            position={index + 1}
                                            last={index === blocks.length - 1}
                                            descriptor={descriptorOf(block.type)}
                                            nameOf={nameOf}
                                            onSetting={(key, value) => change(current => current.map(candidate =>
                                                candidate.key === block.key ? { ...candidate, settings: { ...candidate.settings, [key]: value } } : candidate))}
                                            onStep={by => change(current => arrayMove(current, index, index + by))}
                                            onRemove={() => change(current => current.filter(candidate => candidate.key !== block.key))}
                                        />
                                    ))}
                                </ol>
                            </SortableContext>
                        </DndContext>
                    )}

                <div className="space-y-2 rounded-lg border bg-muted/40 p-4">
                    <div>
                        <h3 id="available-blocks" className="!text-left text-base font-semibold">{t("editor.available")}</h3>
                        <p className="text-sm text-muted-foreground">{full ? t("editor.full", { max: MAX_TEMPLATE_BLOCKS }) : t("editor.availableLead")}</p>
                    </div>
                    <ul aria-labelledby="available-blocks" className="grid gap-2 sm:grid-cols-2">
                        {catalog.map(entry => {
                            const entryName = nameOf(entry.label)
                            const missing = neededBlocks(entry).filter(needed => !held.has(needed)).map(blockName)
                            return (
                                <li key={entry.type} className="flex items-start gap-3 rounded-lg border bg-card p-3">
                                    {/* A block of the document is quiet here, so the blocks that the document does not have stand out */}
                                    <div className={`min-w-0 flex-1 ${held.has(entry.type) ? "opacity-60" : ""}`}>
                                        <span className="font-medium">{entryName}</span>
                                        <p className="text-sm text-muted-foreground">{nameOf(entry.description)}</p>
                                        {missing.map(needed => (
                                            <p key={needed} className="mt-1 text-xs text-muted-foreground">{t("editor.needsHint", { needed })}</p>
                                        ))}
                                        {held.has(entry.type) && <p className="mt-1 text-xs font-medium text-muted-foreground">{t("editor.alreadyIn")}</p>}
                                    </div>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        aria-label={t("editor.addNamed", { name: entryName })}
                                        disabled={full || held.has(entry.type)}
                                        onClick={() => add(entry.type)}
                                    >
                                        <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
                                        {t("editor.add")}
                                    </Button>
                                </li>
                            )
                        })}
                    </ul>
                </div>
            </section>
            </div>

            <TemplatePreview
                template={input}
                blockNames={input.blocks.map(({ type }) => blockName(type))}
                cities={cities}
                disabled={problems.length > 0}
            />

            <section className="space-y-3 border-t pt-6" aria-labelledby="template-save">
                <h2 id="template-save" className={SECTION_HEADING}>{t("editor.steps.save")}</h2>
                {(problems.length > 0 || refusal) && (
                    <div role="alert" className="rounded-lg border border-destructive/50 bg-destructive/5 p-3 text-sm text-destructive">
                        <p className="font-medium">{t("problems.title")}</p>
                        <ul className="mt-1 list-disc space-y-1 pl-5">
                            {problems.map(problem => <li key={problem}>{problem}</li>)}
                            {refusal && <li>{t(`refusals.${refusal.reason}`, { detail: refusal.detail ?? "" })}</li>}
                        </ul>
                    </div>
                )}
                <div className="flex flex-wrap gap-2">
                    <Button type="button" onClick={save} disabled={saving || problems.length > 0}>
                        {saving
                            ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                            : <Save className="mr-2 h-4 w-4" aria-hidden="true" />}
                        {saving ? t("editor.saving") : template.id ? t("editor.saveChanges") : t("editor.saveNew")}
                    </Button>
                    <Button type="button" variant="outline" onClick={close} disabled={saving}>{t("editor.cancel")}</Button>
                </div>
            </section>
        </AdminPage>
    )
}
