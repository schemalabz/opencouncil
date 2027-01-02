"use client"

import { useState, type FormEvent } from "react"
import { useTranslations } from "next-intl"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { toast } from "@/hooks/use-toast"
import { sendHeldEmailTest, type TestSendResult } from "@/lib/actions/heldEmails"

/** Sends a real copy of the email to the address in the field, and to nobody else. */
export function SendTestForm({ id }: { id: string }) {
    const t = useTranslations("admin.mailbox.test")
    const [address, setAddress] = useState("")
    const [sending, setSending] = useState(false)

    const submit = async (event: FormEvent) => {
        event.preventDefault()
        setSending(true)
        // A rejected action has no message that a client may read in production
        const { success, invalidAddress }: TestSendResult = await sendHeldEmailTest(id, address).catch(() => ({ success: false }))
        setSending(false)
        toast(success ? { title: t("sent", { address }) } : { title: t(invalidAddress ? "invalidAddress" : "failed"), variant: "destructive" })
    }

    return (
        <form onSubmit={submit} className="flex max-w-lg flex-wrap gap-2">
            <Input
                type="email"
                required
                value={address}
                onChange={event => setAddress(event.target.value)}
                aria-label={t("address")}
                placeholder={t("address")}
                className="min-w-0 flex-1"
            />
            <Button type="submit" variant="outline" disabled={sending}>{sending ? t("sending") : t("send")}</Button>
        </form>
    )
}
