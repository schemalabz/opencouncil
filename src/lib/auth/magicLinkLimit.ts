import "server-only";

import { claimAddressWork, claimClientWork } from "@/lib/rate-limit/publicWork";
import type { Allowance } from "@/lib/rate-limit/rules";

/**
 * Count a magic-link send and say whether it may go out. A magic link is
 * one email to whatever address a stranger types in, so the cap on the
 * address is what keeps a victim's inbox quiet, and the cap on the client
 * is what keeps a script from burning the Resend quota. The numbers are in
 * the table of src/lib/rate-limit/publicWork.ts.
 *
 * The signIn callback in src/auth.ts asks before Auth.js sends, so every
 * entry (the sign-in form, person join, a pending comment, signup, and
 * Auth.js's own HTTP route) passes here.
 */
export async function claimMagicLinkSend(email: string, headers: Headers): Promise<Allowance> {
    // The client first: a script past its own cap must not use up the count
    // of the addresses it types in, or it could lock their owners out.
    const client = await claimClientWork("magic-link", headers);
    if (!client.ok) return client;
    return claimAddressWork("magic-link", email);
}
