"use server";

import { headers } from "next/headers";
import * as z from "zod";
import { sendContactEmail, type ContactFormData } from "@/lib/email/contact";
import { claimAddressWork, claimClientWork, claimSharedBudget } from "@/lib/rate-limit/publicWork";

/**
 * The contact form of the about page. Anyone may submit it, so this is the
 * one Server Action without a session gate: it validates the fields, and it
 * limits how many emails the form can make the app send.
 */

const contactFormSchema = z.object({
    contactName: z.string().trim().min(1).max(200),
    contactPosition: z.string().trim().min(1).max(200),
    contactEmail: z.email().max(320),
    contactMunicipality: z.string().trim().min(1).max(200),
    contactPhone: z.string().max(40).optional(),
    calculatedPrice: z.number().nonnegative().nullable().optional(),
});

/**
 * Each submission is one email to the typed address with three staff inboxes
 * in copy. The cap on the client stops a script, the cap on the address keeps
 * one inbox quiet, and the cap on the whole form bounds a distributed run.
 * The numbers are in the table of src/lib/rate-limit/publicWork.ts.
 *
 * In this order, so that a refused request does not use up the caps after it.
 */
async function withinCaps(contactEmail: string): Promise<boolean> {
    if (!(await claimClientWork("contact-form", await headers())).ok) return false;
    if (!(await claimAddressWork("contact-form", contactEmail)).ok) return false;
    return (await claimSharedBudget("contact-form")).ok;
}

export type SubmitContactFormResult = { success: true } | { success: false; message: string };

export async function submitContactForm(input: ContactFormData): Promise<SubmitContactFormResult> {
    const parsed = contactFormSchema.safeParse(input);
    if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return { success: false, message: `${issue.path.join(".")}: ${issue.message}` };
    }
    const data = parsed.data;

    if (!(await withinCaps(data.contactEmail))) {
        return { success: false, message: "Too many requests" };
    }

    const result = await sendContactEmail(data);
    return result.success ? { success: true } : { success: false, message: result.message ?? "Failed to send email" };
}
