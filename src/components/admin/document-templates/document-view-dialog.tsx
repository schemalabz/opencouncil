"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import { useTranslations } from "next-intl"
import { renderAsync } from "docx-preview"
import { Download, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { SECTION_HEADING } from "./styles"

/** What the dialog shows: the wait for the server, the reason for no document, or the file. */
export type DocumentView =
    | { status: "loading" }
    // A second try can help after a fault of the network, and cannot after a refusal of the server
    | { status: "failed"; message: string; canRetry: boolean }
    | { status: "ready"; file: Blob }

// The pages are in a shadow root, and `all: initial` stops the inherited
// styles of the app (its font, its line height) at the edge of that root.
// The package draws a grey desk with a heavy shadow: the dialog has its own.
// The document names no font, and Word prints such a document in Times New Roman.
const PAGE_STYLE = `
:host { all: initial; display: block; }
.docx-wrapper { background: none; padding: 0; font-family: "Times New Roman", Times, serif; }
.docx-wrapper > section.docx { box-shadow: 0 0 0 1px rgb(0 0 0 / 0.08), 0 2px 8px rgb(0 0 0 / 0.08); margin-bottom: 24px; }
.docx-wrapper > section.docx:last-child { margin-bottom: 0; }
`

function Waiting({ text }: { text: string }) {
    return (
        <div role="status" className="flex h-full min-h-40 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
            <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
            {text}
        </div>
    )
}

function Failure({ message, retryLabel, onRetry }: { message: string; retryLabel: string; onRetry?: () => void }) {
    return (
        <div className="flex h-full min-h-40 flex-col items-center justify-center gap-3 text-center">
            <p role="alert" className="max-w-md text-sm text-destructive">{message}</p>
            {onRetry && <Button type="button" variant="outline" size="sm" onClick={onRetry}>{retryLabel}</Button>}
        </div>
    )
}

/**
 * The pages of a DOCX file. A page is as wide as the paper, so a narrow
 * element shows the pages smaller: the person never scrolls to the side.
 */
function DocxPages({ file, reading, failed }: { file: Blob; reading: ReactNode; failed: ReactNode }) {
    const host = useRef<HTMLDivElement>(null)
    const [state, setState] = useState<"reading" | "shown" | "failed">("reading")

    useEffect(() => {
        const element = host.current
        if (!element) return
        let current = true
        let observer: ResizeObserver | null = null

        const pages = document.createElement("div")
        // An alternative chunk of a DOCX file is HTML that prints in an iframe. No block makes one.
        renderAsync(file, pages, undefined, { renderAltChunks: false }).then(() => {
            if (!current) return
            const style = document.createElement("style")
            style.textContent = PAGE_STYLE
            const root = element.shadowRoot ?? element.attachShadow({ mode: "open" })
            // The style is after the pages: it corrects rules that the package wrote with the pages
            root.replaceChildren(pages, style)
            setState("shown")

            const paperWidth = pages.querySelector("section")?.getBoundingClientRect().width
            if (!paperWidth) return
            observer = new ResizeObserver(() => {
                pages.style.setProperty("zoom", String(Math.min(1, element.clientWidth / paperWidth)))
            })
            observer.observe(element)
        }, () => {
            if (current) setState("failed")
        })

        return () => {
            current = false
            observer?.disconnect()
        }
    }, [file])

    return (
        <>
            {state === "reading" && reading}
            {state === "failed" && failed}
            <div ref={host} />
        </>
    )
}

/**
 * A document in a window of its own, over the page. The person reads it
 * there, saves the same file, and closes the window to go on with the work.
 */
export function DocumentViewDialog({ view, description, onClose, onRetry, onDownload }: {
    /** Null: the dialog is closed. */
    view: DocumentView | null
    /** Which document this is, under the title. */
    description: string
    onClose: () => void
    onRetry: () => void
    onDownload: (file: Blob) => void
}) {
    const t = useTranslations("admin.documentTemplates.preview")
    const failure = (message: string, canRetry: boolean) =>
        <Failure message={message} retryLabel={t("tryAgain")} onRetry={canRetry ? onRetry : undefined} />

    return (
        <Dialog open={view !== null} onOpenChange={open => { if (!open) onClose() }}>
            <DialogContent align="start" className="flex h-[90vh] max-w-4xl flex-col gap-0 overflow-hidden p-0">
                <DialogHeader className="border-b px-6 py-4 pr-12 text-left">
                    <DialogTitle className={SECTION_HEADING}>{t("pagesLabel")}</DialogTitle>
                    <DialogDescription>{description}</DialogDescription>
                </DialogHeader>
                <div
                    role="region"
                    aria-label={t("pagesLabel")}
                    tabIndex={0}
                    className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden bg-muted px-4 py-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-6"
                >
                    {view?.status === "loading" && <Waiting text={t("rendering")} />}
                    {view?.status === "failed" && failure(view.message, view.canRetry)}
                    {view?.status === "ready" && (
                        <DocxPages file={view.file} reading={<Waiting text={t("rendering")} />} failed={failure(t("failed"), true)} />
                    )}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 border-t px-6 py-3">
                    <p className="max-w-prose text-xs text-muted-foreground">{t("pagesNote")}</p>
                    <Button
                        type="button"
                        disabled={view?.status !== "ready"}
                        onClick={() => { if (view?.status === "ready") onDownload(view.file) }}
                    >
                        <Download className="mr-2 h-4 w-4" aria-hidden="true" />
                        {t("download")}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    )
}
