import { useLocale, useTranslations } from "next-intl"
import { ArrowLeft, Paperclip } from "lucide-react"
import { Link } from "@/i18n/routing"
import { AdminPage, AdminPageHeader, AdminSection } from "@/components/admin/AdminPage"
import { SendTestForm } from "@/components/admin/mailbox/send-test-form"
import { formatNumericDateTime } from "@/lib/formatters/time"
import type { HeldEmail } from "@/lib/email/heldEmails"

/** The links of the email open in a new tab: the frame that shows it is no place for a page. */
function withLinksInNewTab(html: string): string {
    const base = '<base target="_blank">'
    return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, head => head + base) : base + html
}

/** One held email as its recipient would get it: the envelope, the content, the attachments. */
export function HeldEmailView({ email }: { email: HeldEmail }) {
    const t = useTranslations("admin.mailbox")
    const locale = useLocale()
    const envelope = [
        { label: t("from"), value: email.from },
        { label: t("to"), value: email.to },
        { label: t("cc"), value: email.cc.join(", ") },
        { label: t("replyTo"), value: email.replyTo.join(", ") },
        { label: t("heldAt"), value: formatNumericDateTime(email.heldAt, undefined, locale) },
    ].filter(row => row.value)

    return (
        <AdminPage width="medium">
            <div className="space-y-3">
                <Link href="/admin/mailbox" className="inline-flex items-center gap-1 text-sm text-muted-foreground">
                    <ArrowLeft className="size-3.5" aria-hidden="true" />
                    {t("back")}
                </Link>
                <AdminPageHeader title={email.subject} />
            </div>

            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
                {envelope.map(row => (
                    <div key={row.label} className="contents">
                        <dt className="text-muted-foreground">{row.label}</dt>
                        <dd className="break-words">{row.value}</dd>
                    </div>
                ))}
            </dl>

            {email.attachments.length > 0 && (
                <AdminSection title={t("attachments")}>
                    <ul className="space-y-1 text-sm">
                        {email.attachments.map((attachment, index) => (
                            <li key={index}>
                                <a href={`/api/admin/mailbox/${email.id}/attachments/${index}`} className="inline-flex items-center gap-2">
                                    <Paperclip className="size-3.5" aria-hidden="true" />
                                    {attachment.filename}
                                </a>
                            </li>
                        ))}
                    </ul>
                </AdminSection>
            )}

            {/* The sandbox runs no script of the email and gives it no access to the admin's session. */}
            <iframe
                title={t("content")}
                srcDoc={withLinksInNewTab(email.html)}
                sandbox="allow-popups allow-popups-to-escape-sandbox"
                className="h-[70vh] w-full rounded-xl border bg-white"
            />

            <AdminSection title={t("test.title")} description={t("test.lead")}>
                <SendTestForm id={email.id} />
            </AdminSection>
        </AdminPage>
    )
}
