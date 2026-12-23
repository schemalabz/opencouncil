"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import { useTranslations } from "next-intl"
import { renderAsync } from "docx-preview"
import { Download, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"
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
// A bookmark of the document is an empty span with an id. The margin keeps the
// start of a block, which is such a span, a little below the edge of the window.
// The span takes the font size of its paragraph style: without `line-height: 0`
// it makes the first line of a heading taller than its text.
const PAGE_STYLE = `
:host { all: initial; display: block; }
.docx-wrapper { background: none; padding: 0; font-family: "Times New Roman", Times, serif; }
.docx-wrapper > section.docx { box-shadow: 0 0 0 1px rgb(0 0 0 / 0.08), 0 2px 8px rgb(0 0 0 / 0.08); margin-bottom: 24px; }
.docx-wrapper > section.docx:last-child { margin-bottom: 0; }
span[id]:empty { line-height: 0; scroll-margin-top: 16px; }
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
function DocxPages({ file, reading, failed, onShown }: {
    file: Blob
    reading: ReactNode
    failed: ReactNode
    /**
     * The element that holds the pages after the browser drew them, and null
     * when they go away. The function must stay the same between renders: a
     * new function reads the file again.
     */
    onShown: (pages: HTMLElement | null) => void
}) {
    const host = useRef<HTMLDivElement>(null)
    const [state, setState] = useState<"reading" | "shown" | "failed">("reading")

    useEffect(() => {
        const element = host.current
        if (!element) return
        let current = true
        let observer: ResizeObserver | null = null

        const pages = document.createElement("div")
        // A link to a bookmark of the document: the bookmark is in the shadow
        // root, where the browser does not look for the target of an address.
        pages.addEventListener("click", event => {
            const link = event.target instanceof Element ? event.target.closest("a") : null
            const target = link?.getAttribute("href")
            if (!target?.startsWith("#")) return
            event.preventDefault()
            const bookmark = target.slice(1)
            Array.from(pages.querySelectorAll("[id]")).find(element => element.id === bookmark)?.scrollIntoView({ block: "start" })
        })
        // An alternative chunk of a DOCX file is HTML that prints in an iframe. No block makes one.
        renderAsync(file, pages, undefined, { renderAltChunks: false }).then(() => {
            if (!current) return
            const style = document.createElement("style")
            style.textContent = PAGE_STYLE
            const root = element.shadowRoot ?? element.attachShadow({ mode: "open" })
            // The style is after the pages: it corrects rules that the package wrote with the pages
            root.replaceChildren(pages, style)
            setState("shown")
            onShown(pages)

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
            onShown(null)
        }
    }, [file, onShown])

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
export function DocumentViewDialog({ view, title, description, unreadable, control, tools, outline, onClose, onRetry, onDownload }: {
    /** Null: the dialog is closed. */
    view: DocumentView | null
    /** The name of the window. With none, the window shows the test document of a template. */
    title?: string
    /** Which document this is, under the title. */
    description: string
    /** The sentence for a file that the browser cannot show. With none, the sentence of the test document. */
    unreadable?: string
    /** A control of the window, beside the description. */
    control?: ReactNode
    /**
     * Tools that work on the pages, in a bar over them: a legend, a list of
     * the parts. They get the element that holds the pages, after the browser
     * drew them.
     */
    tools?: (pages: HTMLElement) => ReactNode
    /**
     * A list of the parts of the document, beside the pages. It gets the
     * element that holds the pages, as the tools do. The window is wider with
     * a list, so the pages keep their size.
     */
    outline?: (pages: HTMLElement) => ReactNode
    onClose: () => void
    onRetry: () => void
    /** With none, the window has no button to save the file. */
    onDownload?: (file: Blob) => void
}) {
    const t = useTranslations("admin.documentTemplates.preview")
    const [shownPages, setPages] = useState<HTMLElement | null>(null)
    // The pages go away after the render that takes the file away: the tools stop in that render
    const pages = view?.status === "ready" ? shownPages : null
    const name = title ?? t("pagesLabel")
    const failure = (message: string, canRetry: boolean) =>
        <Failure message={message} retryLabel={t("tryAgain")} onRetry={canRetry ? onRetry : undefined} />

    return (
        <Dialog open={view !== null} onOpenChange={open => { if (!open) onClose() }}>
            <DialogContent align="start" className={cn("flex h-[90vh] flex-col gap-0 overflow-hidden p-0", outline ? "max-w-6xl" : "max-w-4xl")}>
                <DialogHeader className="border-b px-6 py-4 pr-12 text-left">
                    <DialogTitle className={SECTION_HEADING}>{name}</DialogTitle>
                    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                        <DialogDescription>{description}</DialogDescription>
                        {control}
                    </div>
                </DialogHeader>
                {tools && pages && <div className="border-b px-6 py-2">{tools(pages)}</div>}
                <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
                    {/* The list waits for the pages: only the pages say which parts the document holds */}
                    {outline && pages && (
                        <div className="max-h-32 shrink-0 overflow-y-auto border-b p-2 lg:max-h-none lg:w-60 lg:border-b-0 lg:border-r lg:p-3">
                            {outline(pages)}
                        </div>
                    )}
                    <div
                        role="region"
                        aria-label={name}
                        tabIndex={0}
                        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden bg-muted px-4 py-6 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-6"
                    >
                        {view?.status === "loading" && <Waiting text={t("rendering")} />}
                        {view?.status === "failed" && failure(view.message, view.canRetry)}
                        {view?.status === "ready" && (
                            <DocxPages
                                file={view.file}
                                reading={<Waiting text={t("rendering")} />}
                                failed={failure(unreadable ?? t("failed"), true)}
                                onShown={setPages}
                            />
                        )}
                    </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 border-t px-6 py-3">
                    <p className="max-w-prose text-xs text-muted-foreground">{t("pagesNote")}</p>
                    {onDownload && (
                        <Button
                            type="button"
                            disabled={view?.status !== "ready"}
                            onClick={() => { if (view?.status === "ready") onDownload(view.file) }}
                        >
                            <Download className="mr-2 h-4 w-4" aria-hidden="true" />
                            {t("download")}
                        </Button>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    )
}
