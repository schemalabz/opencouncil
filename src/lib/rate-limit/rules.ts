import { createHmac } from "node:crypto";
import { addressGroup, connectingAddress } from "@/lib/utils/clientAddress.cjs";

/**
 * The pure rules of the rate limiter: what a cap is, when a set of counts
 * refuses, which client a request came from, and how an identity
 * becomes a key. The limiter (limiter.ts) counts; tests need no store.
 */

/** One ceiling on one counter: at most `max` hits per `windowMs`. */
export interface Cap {
    /** What the cap guards, for the refusal and the alert: "address", "ip", "all". */
    name: string;
    /** The counter. Names the surface and the identity: "rate-limit:magic-link:ip:203.0.113.9". */
    key: string;
    max: number;
    windowMs: number;
}

/** A cap with the hits its counter took in the current window, this one included. */
export interface WindowSample {
    cap: Cap;
    count: number;
    /** When the window ends and the count starts over. */
    resetInMs: number;
}

export type Allowance = { ok: true } | { ok: false; cap: Cap; retryAfterMs: number };

/**
 * May the request go on? Each count includes this hit, so a cap is full once
 * its count passes its max. When more than one cap is full, the refusal names
 * the longest wait: when it ends, every one of them has reset. The limiter
 * asks for one cap at a time and stops at the first refusal.
 */
export function allowance(samples: WindowSample[]): Allowance {
    let refused: { ok: false; cap: Cap; retryAfterMs: number } | null = null;
    for (const sample of samples) {
        if (sample.count <= sample.cap.max) continue;
        const retryAfterMs = Math.max(sample.resetInMs, 1);
        if (!refused || retryAfterMs > refused.retryAfterMs) {
            refused = { ok: false, cap: sample.cap, retryAfterMs };
        }
    }
    return refused ?? { ok: true };
}

/**
 * The client a request came from, as the unit a cap counts: one IPv4 address
 * or one IPv6 /64 block (see addressGroup). Null when the request did not
 * pass App Platform's edge, as on a local run or a preview: a cap per client
 * is then not applied. X-Forwarded-For is never read, because the client
 * writes it.
 */
export function clientIp(headers: Headers): string | null {
    const address = connectingAddress((name) => headers.get(name));
    return address ? addressGroup(address) : null;
}

/**
 * A key for an identity that is personal data, such as an email address.
 * Keyed, so a dump of the store gives up no address, and the purpose prefix
 * keeps it apart from every other use of the secret.
 */
export function hashIdentifier(secret: string, value: string): string {
    return createHmac("sha256", secret).update(`rate-limit:${value.trim().toLowerCase()}`).digest("hex");
}

/** How many keys the in-process store holds before a hit sweeps the expired ones. */
const SWEEP_ABOVE = 10_000;

/**
 * The counters of one process, for a run without Valkey: a developer's
 * machine or a preview, which are one container, so the count is complete
 * there. Semantics match cacheIncrWindow: a fixed window from the first hit.
 */
export class MemoryWindows {
    private readonly windows = new Map<string, { count: number; resetAt: number }>();

    hit(key: string, windowMs: number, now: number): { count: number; resetInMs: number } {
        const open = this.windows.get(key);
        if (open && open.resetAt > now) {
            open.count += 1;
            return { count: open.count, resetInMs: open.resetAt - now };
        }
        if (this.windows.size >= SWEEP_ABOVE) this.sweep(now);
        this.windows.set(key, { count: 1, resetAt: now + windowMs });
        return { count: 1, resetInMs: windowMs };
    }

    get size(): number {
        return this.windows.size;
    }

    private sweep(now: number): void {
        for (const [key, window] of this.windows) {
            if (window.resetAt <= now) this.windows.delete(key);
        }
    }
}
