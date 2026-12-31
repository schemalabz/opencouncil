"use client"

import { useTranslations } from "next-intl"
import { blockAnchor } from "@/lib/documents/block"
import { cn } from "@/lib/utils"

const ENTRY = "rounded-md px-2 py-1.5 text-left"

/**
 * The blocks of a document in the order of its template, beside the pages. A
 * click on a block shows the start of that block. A block that prints
 * nothing for the meeting stays in the list, and the list says so: the person
 * sees that the template has the block and the document does not.
 *
 * The file must have the anchors of the blocks (`renderDocument`).
 */
export function BlockOutline({ pages, blockNames, className }: {
    /** The element that holds the pages of the document. */
    pages: HTMLElement
    /** The names of the blocks, in the order of the template. */
    blockNames: string[]
    className?: string
}) {
    const t = useTranslations("admin.documentTemplates.preview")
    // A block that printed nothing has no anchor in the pages
    const anchors = blockNames.map((_, index) => pages.querySelector(`[id="${blockAnchor(index)}"]`))

    return (
        <nav aria-label={t("blocksLabel")} className={cn("text-sm", className)}>
            <p className="mb-2 hidden text-xs text-muted-foreground lg:block">{t("blocksHint")}</p>
            <ol className="flex flex-wrap gap-1 lg:flex-col lg:flex-nowrap">
                {blockNames.map((name, index) => {
                    const entry = `${index + 1}. ${name}`
                    const anchor = anchors[index]
                    return (
                        <li key={index}>
                            {!anchor ? (
                                // Text, not a button that is off: such a button cannot say why it is off
                                <p className={cn(ENTRY, "text-muted-foreground")}>
                                    {entry}
                                    <span className="block text-xs">{t("blockAbsent")}</span>
                                </p>
                            ) : (
                                <button
                                    type="button"
                                    onClick={() => anchor.scrollIntoView({ block: "start" })}
                                    className={cn(ENTRY, "w-full hover:bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring")}
                                >
                                    {entry}
                                </button>
                            )}
                        </li>
                    )
                })}
            </ol>
        </nav>
    )
}
