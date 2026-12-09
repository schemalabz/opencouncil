import "server-only";

import { headers } from "next/headers";
import { isAutomatedClient } from "@/lib/crawler.server";
import { claimClientWork, type ClientSurface } from "./publicWork";
import { clientIp } from "./rules";

export type PersonAdmission =
    | { ok: true }
    /** Not a person's browser: a crawler, an HTTP library, or no user agent. */
    | { ok: false; reason: "automated" }
    /** A browser past the cap of this surface. */
    | { ok: false; reason: "cap"; retryAfterMs: number };

/**
 * May this request start the paid work of a surface that only a person's
 * gesture reaches: a button, the address box of the map? A program is
 * refused before it is counted, so it cannot use up the count of the
 * address it shares with real readers.
 *
 * The user agent decides the refusal, and a rare browser can look like a
 * program. So use this only where a wrong refusal costs the reader little.
 * Where it would stop a reader in the middle of a form, count the client
 * and nothing more: admitClient.
 *
 * Request scope only: it reads the headers of the request.
 */
export async function admitPerson(surface: ClientSurface): Promise<PersonAdmission> {
    const requestHeaders = await headers();
    if (isAutomatedClient(requestHeaders)) return { ok: false, reason: "automated" };
    const allowance = await claimClientWork(surface, requestHeaders);
    return allowance.ok ? { ok: true } : { ok: false, reason: "cap", retryAfterMs: allowance.retryAfterMs };
}

export type PersonClient =
    /** A person's browser. `client` is what clientIp names, for claimClientWorkAt. */
    | { ok: true; client: string | null }
    | { ok: false; reason: "automated" };

/**
 * admitPerson without the count, for an entry point that decides later
 * whether it starts the paid work: a click that joins work that already
 * runs must not use up the cap. A program is refused here. The caller
 * counts `client` with claimClientWorkAt where the work starts.
 *
 * Request scope only: it reads the headers of the request.
 */
export async function personClient(): Promise<PersonClient> {
    const requestHeaders = await headers();
    if (isAutomatedClient(requestHeaders)) return { ok: false, reason: "automated" };
    return { ok: true, client: clientIp(requestHeaders) };
}

/**
 * Count this request against the cap of its client on a surface, whatever
 * sent it. True when the client is inside the cap.
 *
 * Request scope only: it reads the headers of the request.
 */
export async function admitClient(surface: ClientSurface): Promise<boolean> {
    return (await claimClientWork(surface, await headers())).ok;
}
