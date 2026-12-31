/** What a log line says about one alert. It never holds the text of the alert. */
export interface AlertLabel {
    category: string
    /** What happened, as a fixed name: "task-failed". */
    kind: string
    /**
     * What has the problem, as an id, and not where the service noticed it: a
     * bucket that is down has no subject, so null. A meeting is `city/meeting`,
     * with a third part when one meeting can have the same kind for two reasons
     * (`athens/oct1_2026/summarize`). Never a name, an email address, a phone
     * number, or text that a visitor typed: the log stores must not hold them.
     */
    subject: string | null
}

/**
 * Post an alert of the app or of Notis to its Discord webhook, and write one
 * log line that says which alert it was and what became of it:
 *
 *     [alert] category=todo kind=task-failed subject=rhodes/dec28_2026/transcribe result=sent
 *
 * The result is `sent`, `refused` with the HTTP status, `failed` with the name
 * of the error (a timeout, no connection), or `no-webhook`. The queries that
 * read the line are in docs/admin-alerts.md.
 *
 * Never throws, and never waits longer than `timeoutMs`: an alert must not stop
 * or delay the work that raised it.
 */
export async function postAlert({ label, webhookUrl, payload, timeoutMs }: {
    label: AlertLabel
    webhookUrl: string | undefined
    payload: object
    timeoutMs: number
}): Promise<void> {
    // A space would end the value for the queries.
    const subject = label.subject?.replace(/\s+/g, '_') || '-'
    const line = `[alert] category=${label.category} kind=${label.kind} subject=${subject}`

    if (!webhookUrl) {
        console.log(`${line} result=no-webhook`)
        return
    }
    try {
        const response = await fetch(webhookUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(timeoutMs),
        })
        if (response.ok) console.log(`${line} result=sent`)
        else console.error(`${line} result=refused status=${response.status}`)
    } catch (error) {
        console.error(`${line} result=failed error=${errorName(error)}`)
    }
}

/**
 * "ECONNREFUSED" or "TimeoutError". Not the message: for a webhook URL that is
 * not valid, the message quotes the URL, which is a secret. It reads the fields
 * and does not use `instanceof`, which is false for an error that comes from
 * outside the sandbox of the Edge runtime.
 */
function errorName(error: unknown): string {
    const { name, cause } = (error ?? {}) as { name?: unknown; cause?: { code?: unknown } }
    if (typeof cause?.code === 'string') return cause.code
    return typeof name === 'string' ? name : 'unknown'
}
