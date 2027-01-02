"use server";

/**
 * The test send of the mailbox (/admin/mailbox), superadmin only. It gates
 * before it reads anything: a Server Action is posted by its id from any page,
 * so the admin layout's guard does not cover it.
 */

import * as z from "zod";
import { withUserAuthorizedToEdit } from "@/lib/auth";
import { NotFoundError } from "@/lib/api/errors";
import { holdsEmails } from "@/lib/deployment";
import { getHeldAttachment, getHeldEmail } from "@/lib/email/heldEmails";
import { deliverEmail } from "@/lib/email/resend";

const inputSchema = z.object({ id: z.string(), address: z.email() });

/** `invalidAddress` is the one refusal that the superadmin can correct, so the form names it. */
export interface TestSendResult {
    success: boolean;
    invalidAddress?: boolean;
}

/**
 * Sends a real copy of a held email to one address that the superadmin typed.
 * The copy has no CC and no Reply-To: neither it nor an answer to it may reach
 * the original recipients. A refusal is a result and not a throw: a throw
 * alerts the team.
 */
export async function sendHeldEmailTest(id: string, address: string): Promise<TestSendResult> {
    await withUserAuthorizedToEdit({});
    if (!holdsEmails()) throw new NotFoundError("This deployment has no mailbox");
    const input = inputSchema.safeParse({ id, address: typeof address === "string" ? address.trim() : address });
    if (!input.success) return { success: false, invalidAddress: true };

    const email = await getHeldEmail(input.data.id);
    if (!email) return { success: false };
    const files = await Promise.all(email.attachments.map((_, index) => getHeldAttachment(email.id, index)));
    const attachments = files.flatMap(file => file ? [{ filename: file.filename, content: file.bytes, contentType: file.contentType }] : []);
    // A copy without one of its files would read as a fault of the email itself
    if (attachments.length < files.length) return { success: false };

    const result = await deliverEmail({
        from: email.sender,
        to: input.data.address,
        subject: `[TEST] ${email.subject}`,
        html: email.html,
        text: email.text,
        attachments: attachments.length > 0 ? attachments : undefined,
    });
    return { success: result.success };
}
