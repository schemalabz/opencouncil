/**
 * The stored request body of a task, as a reader of the task list sees it.
 *
 * - The callback URL loses its query: the token in it authorizes a result
 *   from the task server (callbackToken.ts), so a reader who copied it could
 *   post a forged result. Nobody needs it after the start.
 * - The voiceprints of a transcribe or diarize body stay only for a reader
 *   with the `admin` right on the task. An operator (`tasks.run`) sees how
 *   many voiceprints the request sent, not the embeddings and the people.
 *
 * A body that is not a JSON object comes back as it is.
 */
export function redactTaskBody(requestBody: string, reader: { voiceprints: boolean }): string {
    let body: unknown;
    try {
        body = JSON.parse(requestBody);
    } catch {
        return requestBody;
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return requestBody;

    const redacted: Record<string, unknown> = { ...body };
    if (typeof redacted.callbackUrl === 'string') {
        redacted.callbackUrl = redacted.callbackUrl.split('?')[0];
    }
    if (!reader.voiceprints && Array.isArray(redacted.voiceprints)) {
        redacted.voiceprintCount = redacted.voiceprints.length;
        delete redacted.voiceprints;
    }
    return JSON.stringify(redacted);
}
