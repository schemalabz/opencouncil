"use client"

import { useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { Download, Eye, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { getPreviewMeetings } from "@/lib/actions/documentTemplates"
import type { PreviewCity, PreviewMeeting } from "@/lib/db/types"
import { downloadFile } from "@/lib/export/download"
import type { DocumentTemplateInput } from "@/lib/zod-schemas/documentTemplate"
import { BlockOutline } from "./block-outline"
import { DocumentViewDialog, type DocumentView } from "./document-view-dialog"
import { SECTION_HEADING } from "./styles"

/** The sentence of an error answer of the API ({ error: string }), when the answer holds one. */
function errorOf(body: unknown): string | null {
    return typeof body === "object" && body !== null && "error" in body && typeof body.error === "string" ? body.error : null
}

/**
 * The document of a real meeting from the template as the editor holds it,
 * saved or not (#1036). The server renders it with the function that prints
 * the export and the email. The page shows the file in a window, or saves it.
 */
export function TemplatePreview({ template, blockNames, cities, disabled }: {
    template: DocumentTemplateInput
    /** The name of each block of the template, in the order of the template. */
    blockNames: string[]
    cities: PreviewCity[]
    /** The template cannot print: the editor shows why. */
    disabled: boolean
}) {
    const t = useTranslations("admin.documentTemplates.preview")
    const [cityId, setCityId] = useState("")
    // Null while the meetings of the city load
    const [meetings, setMeetings] = useState<PreviewMeeting[] | null>([])
    const [meetingId, setMeetingId] = useState("")
    const [downloading, setDownloading] = useState(false)
    const [error, setError] = useState<string | null>(null)
    // Null while the window of the document is closed
    const [view, setView] = useState<DocumentView | null>(null)
    const selectedCity = useRef("")
    const viewRequest = useRef(0)
    const fileName = `${template.name || t("fileName")} - ${meetingId}.docx`

    const selectCity = async (id: string) => {
        selectedCity.current = id
        setCityId(id)
        setMeetings(null)
        setMeetingId("")
        setError(null)
        try {
            const list = await getPreviewMeetings(id)
            // A second city selected before the answer of the first: the newer call owns the list
            if (selectedCity.current !== id) return
            setMeetings(list)
            setMeetingId(list[0]?.id ?? "")
        } catch {
            if (selectedCity.current !== id) return
            // No city is selected again, so the same city can be selected for a second try
            selectedCity.current = ""
            setCityId("")
            setMeetings([])
            setError(t("meetingsFailed"))
        }
    }

    /**
     * Asks the server for the document. Gives the file, or the sentence that
     * says why there is none. `refused`: the server read the request and said
     * no, so the same request gets the same answer.
     */
    const fetchDocument = async (): Promise<{ file: Blob } | { error: string; refused: boolean }> => {
        try {
            const response = await fetch("/api/admin/document-templates/preview", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ template, cityId, meetingId }),
            })
            if (!response.ok) {
                return { error: errorOf(await response.json().catch(() => null)) ?? t("failed"), refused: response.status < 500 }
            }
            return { file: await response.blob() }
        } catch {
            return { error: t("failed"), refused: false }
        }
    }

    const show = async () => {
        const id = ++viewRequest.current
        setView({ status: "loading" })
        const answer = await fetchDocument()
        // The person closed the window, or asked again, before the answer
        if (viewRequest.current !== id) return
        setView("file" in answer
            ? { status: "ready", file: answer.file }
            : { status: "failed", message: answer.error, canRetry: !answer.refused })
    }

    const closeView = () => {
        viewRequest.current++
        setView(null)
    }

    const download = async () => {
        setDownloading(true)
        setError(null)
        const answer = await fetchDocument()
        setDownloading(false)
        if ("file" in answer) downloadFile(answer.file, fileName)
        else setError(answer.error)
    }

    const blocked = disabled || downloading || !meetingId

    return (
        <section className="space-y-3" aria-labelledby="template-preview">
            <div>
                <h2 id="template-preview" className={SECTION_HEADING}>{t("title")}</h2>
                <p className="text-sm text-muted-foreground">{t("lead")}</p>
            </div>
            <div className="grid gap-3 rounded-lg border p-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                    <Label htmlFor="preview-city">{t("city")}</Label>
                    <Select value={cityId} onValueChange={selectCity}>
                        <SelectTrigger id="preview-city">
                            <SelectValue placeholder={t("cityPlaceholder")} />
                        </SelectTrigger>
                        <SelectContent>
                            {cities.map(city => <SelectItem key={city.id} value={city.id}>{city.name}</SelectItem>)}
                        </SelectContent>
                    </Select>
                </div>
                <div className="space-y-1.5">
                    <Label htmlFor="preview-meeting">{t("meeting")}</Label>
                    <Select value={meetingId} onValueChange={setMeetingId} disabled={!cityId || !meetings || meetings.length === 0}>
                        <SelectTrigger id="preview-meeting">
                            <SelectValue placeholder={meetings === null ? t("loading") : cityId && meetings.length === 0 ? t("noMeetings") : t("meetingPlaceholder")} />
                        </SelectTrigger>
                        <SelectContent>
                            {(meetings ?? []).map(meeting => <SelectItem key={meeting.id} value={meeting.id}>{meeting.label}</SelectItem>)}
                        </SelectContent>
                    </Select>
                </div>
            </div>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <div className="flex flex-wrap items-center gap-3">
                <Button type="button" variant="outline" onClick={show} disabled={blocked}>
                    <Eye className="mr-2 h-4 w-4" aria-hidden="true" />
                    {t("show")}
                </Button>
                <Button type="button" variant="ghost" onClick={download} disabled={blocked}>
                    {downloading
                        ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                        : <Download className="mr-2 h-4 w-4" aria-hidden="true" />}
                    {downloading ? t("rendering") : t("download")}
                </Button>
                {/* Why the buttons are off: a fault of the template first, then the missing meeting */}
                {(disabled || !meetingId) && (
                    <span className="text-sm text-muted-foreground">{disabled ? t("blocked") : t("chooseMeeting")}</span>
                )}
            </div>
            <DocumentViewDialog
                view={view}
                description={[template.name || t("fileName"), meetings?.find(meeting => meeting.id === meetingId)?.label].filter(Boolean).join(" · ")}
                outline={pages => <BlockOutline pages={pages} blockNames={blockNames} />}
                onClose={closeView}
                onRetry={show}
                onDownload={file => downloadFile(file, fileName)}
            />
        </section>
    )
}
