import { useLocale, useTranslations } from "next-intl"
import { Paperclip } from "lucide-react"
import { Link } from "@/i18n/routing"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { AdminEmpty, AdminPage, AdminPageHeader } from "@/components/admin/AdminPage"
import { formatNumericDateTime } from "@/lib/formatters/time"
import type { HeldEmailSummary } from "@/lib/email/heldEmails"

/** The emails that this deployment held instead of sending (#1222), newest first. */
export function MailboxPage({ emails, nextBefore }: { emails: HeldEmailSummary[]; nextBefore: string | null }) {
    const t = useTranslations("admin.mailbox")
    const locale = useLocale()

    return (
        <AdminPage>
            <AdminPageHeader title={t("title")} description={t("lead")} />
            {emails.length === 0 ? <AdminEmpty>{t("empty")}</AdminEmpty> : (
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>{t("subject")}</TableHead>
                            <TableHead>{t("to")}</TableHead>
                            <TableHead className="text-right">{t("heldAt")}</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {emails.map(email => (
                            <TableRow key={email.id}>
                                <TableCell>
                                    <Link href={`/admin/mailbox/${email.id}`} className="font-medium">{email.subject}</Link>
                                    {email.attachments.length > 0 && (
                                        <span className="ml-2 inline-flex items-center gap-1 text-xs text-muted-foreground">
                                            <Paperclip className="size-3" aria-hidden="true" />
                                            {t("attachmentCount", { n: email.attachments.length })}
                                        </span>
                                    )}
                                </TableCell>
                                <TableCell className="break-all text-muted-foreground">
                                    {email.to}
                                    {email.cc.length > 0 && <span className="block text-xs">{t("cc")} {email.cc.join(", ")}</span>}
                                </TableCell>
                                <TableCell className="whitespace-nowrap text-right tabular-nums text-muted-foreground">
                                    {formatNumericDateTime(email.heldAt, undefined, locale)}
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            )}
            {nextBefore && (
                <Button variant="outline" asChild>
                    <Link href={`/admin/mailbox?before=${nextBefore}`}>{t("older")}</Link>
                </Button>
            )}
        </AdminPage>
    )
}

/** The mailbox of a deployment without storage keys: it can hold no email, so it names what is missing. */
export function MailboxWithoutStorage() {
    const t = useTranslations("admin.mailbox")
    return (
        <AdminPage>
            <AdminPageHeader title={t("title")} description={t("lead")} />
            <AdminEmpty>{t("noStorage")}</AdminEmpty>
        </AdminPage>
    )
}
