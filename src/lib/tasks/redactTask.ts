import type { TaskStatus } from '@prisma/client';

/** `body` after `edit`. A body that is not a JSON object comes back as it is. */
function editBody(body: string, edit: (fields: Record<string, unknown>) => void): string {
    let parsed: unknown;
    try {
        parsed = JSON.parse(body);
    } catch {
        return body;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return body;

    const fields: Record<string, unknown> = { ...parsed };
    edit(fields);
    return JSON.stringify(fields);
}

/**
 * A stored task, as a reader of a task list or of the task status route sees it.
 *
 * - The callback URL loses its query: the token in it authorizes a result
 *   from the task server (callbackToken.ts), so a reader who copied it could
 *   post a forged result. Nobody needs it after the start.
 * - A transcribe or diarize request names the people whose voiceprints it
 *   sent for a reader with the `admin` right on the task, and only their
 *   number for an operator (`tasks.run`). The values are for the task server.
 * - The result of a generateVoiceprint task shows its audio and duration. No
 *   other result holds a voiceprint, so only this type is parsed: a transcript
 *   is large.
 */
export function redactTask<T extends Pick<TaskStatus, 'type' | 'requestBody' | 'responseBody'>>(
    task: T,
    reader: { voiceprints: boolean },
): T {
    return {
        ...task,
        requestBody: editBody(task.requestBody, (fields) => {
            if (typeof fields.callbackUrl === 'string') {
                fields.callbackUrl = fields.callbackUrl.split('?')[0];
            }
            if (!Array.isArray(fields.voiceprints)) return;
            if (reader.voiceprints) {
                fields.voiceprints = fields.voiceprints.map(({ personId }) => ({ personId }));
            } else {
                fields.voiceprintCount = fields.voiceprints.length;
                delete fields.voiceprints;
            }
        }),
        responseBody: task.type === 'generateVoiceprint' && task.responseBody !== null
            ? editBody(task.responseBody, (fields) => { delete fields.voiceprint; })
            : task.responseBody,
    };
}
