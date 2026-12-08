import "server-only";

import { mintHmacToken } from "@/lib/hmacToken";
import { normalizeEmail } from "@/lib/personJoin/email";
import { claimAllowance, RATE_LIMIT_KEY_PREFIX } from "./limiter";
import { clientIp, type Allowance, type Cap } from "./rules";

/**
 * The ceilings on work that a request without a session can start and that
 * a provider bills: a model call, a Google lookup, a task-server job, an
 * email. Each
 * such entry point names its ceiling here, so one table shows what a day of
 * the worst traffic can cost.
 *
 * There are three kinds, and an entry point usually needs the first two.
 *
 * A client cap counts the requests of one network address, at the entry
 * point. It stops a script. It cannot stop a slow crawler, which stays
 * under any cap a person can live with. Where the work draws on a shared
 * budget per day, the cap has a second, daily part, so that one client
 * cannot spend the budget alone and leave nothing for the readers. The
 * contact form has none: its budget is per hour.
 *
 * A shared budget counts the billed calls themselves, where the call is
 * made, whoever asked for it. It is the real ceiling: when it is spent, the
 * work stops for everyone until the window ends. The limiter tells the team
 * when the count passes half, and again at the refusal. Size a budget well
 * above a normal day, and decide at the call site what a refusal means:
 * search goes on without the extra work, a lookup answers that it is
 * unavailable.
 *
 * An address cap counts the emails to one email address, from every client
 * together.
 *
 * All three fail open when Valkey does not answer (see limiter.ts).
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

interface Ceiling {
    max: number;
    windowMs: number;
}

interface ClientCeiling extends Ceiling {
    /** The most one client may take in one day window of its own: a part of the shared budget that the work draws on. */
    perDay?: number;
}

/** Requests of one network address. A shared office or a school is one address, so these are generous for a person. */
export const CLIENT_CAPS = {
    /** Any public search. A reader who types, pages and changes filters stays far below. */
    search: { max: 300, windowMs: 10 * MINUTE },
    /**
     * Readings of a query for filters that are paid: a model call, and Google
     * lookups when the text names a place. Counted on a cache miss only. The
     * search page searches at each pause in typing, so one question is three
     * or four readings.
     */
    "search-extraction": { max: 120, windowMs: HOUR, perDay: 600 },
    /** Address suggestions, one per pause in typing. */
    "places-autocomplete": { max: 120, windowMs: 10 * MINUTE, perDay: 1000 },
    /** The coordinates of a picked suggestion. */
    "places-details": { max: 40, windowMs: 10 * MINUTE, perDay: 300 },
    /** The landing map's address search. */
    geocode: { max: 40, windowMs: 10 * MINUTE, perDay: 300 },
    /** The signup's "use my position". */
    "reverse-geocode": { max: 20, windowMs: 10 * MINUTE, perDay: 300 },
    /** Polls that the "fetch decision" button of a subject starts. A click that joins a running poll is not counted. */
    "decision-poll": { max: 10, windowMs: HOUR, perDay: 60 },
    /** Sign-in emails, to any address. An office or a campus shares one network address. */
    "magic-link": { max: 30, windowMs: HOUR },
    /** Emails of the contact form of the about page. */
    "contact-form": { max: 5, windowMs: HOUR },
} as const satisfies Record<string, ClientCeiling>;

/**
 * Emails to one address, from every client together. A form that sends an
 * email to the address that a stranger types has one: the cap keeps that
 * inbox quiet, whoever fills in the form.
 */
export const ADDRESS_CAPS = {
    /** A reader who taps "resend" a few times stays inside. */
    "magic-link": { max: 5, windowMs: HOUR },
    "contact-form": { max: 3, windowMs: HOUR },
} as const satisfies Record<string, Ceiling>;

/** Billed calls, from every client together. */
export const SHARED_BUDGETS = {
    /** Model calls that read a search query for filters. Counted on a cache miss only. */
    "search-extraction": { max: 3000, windowMs: DAY },
    /**
     * Lookups of one place in one municipality that a search started; each is
     * at most two Google requests. Smaller than the Google budgets below, so a
     * flood of searches cannot use up the lookups of the signup address field.
     */
    "search-geocode": { max: 700, windowMs: DAY },
    "google-places-autocomplete": { max: 4000, windowMs: DAY },
    "google-places-details": { max: 1500, windowMs: DAY },
    "google-geocoding": { max: 2000, windowMs: DAY },
    /** Task-server jobs that a reader starts from a subject page. */
    "decision-poll": { max: 300, windowMs: DAY },
    /**
     * Semantic searches of MCP callers without a token. Per hour, and with no
     * client cap beside it: claude.ai and ChatGPT reach the server from a few
     * addresses that all their users share.
     */
    "mcp-anonymous-semantic": { max: 5000, windowMs: HOUR },
    /**
     * Emails of the contact form, from every sender together. It bounds a
     * run from many addresses: nobody submits the form sixty times an hour
     * in good faith.
     */
    "contact-form": { max: 60, windowMs: HOUR },
} as const satisfies Record<string, Ceiling>;

export type ClientSurface = keyof typeof CLIENT_CAPS;
export type AddressSurface = keyof typeof ADDRESS_CAPS;
export type SharedBudget = keyof typeof SHARED_BUDGETS;

const KEY_PREFIX = RATE_LIMIT_KEY_PREFIX;

// Each keeps a counter key apart from every other use of the app secret.
const CLIENT_KEY_DOMAIN = "rate-limit-client:";
const ADDRESS_KEY_DOMAIN = "rate-limit-address:";

/**
 * Count one request of the client behind these headers against a surface.
 * The client is the one that clientIp names: one IPv4 address or one IPv6
 * /64. A request that did not pass the edge of App Platform, on a local run
 * or a preview, is not counted: there is no client to tell apart.
 */
export async function claimClientWork(surface: ClientSurface, headers: Headers): Promise<Allowance> {
    return claimClientWorkAt(surface, clientIp(headers));
}

/**
 * claimClientWork for a client that clientIp named earlier. For a claim that
 * happens later than the admission, inside a cached function, where the
 * request headers must not be read.
 */
export async function claimClientWorkAt(surface: ClientSurface, clientAddress: string | null): Promise<Allowance> {
    if (!clientAddress) return { ok: true };
    // A keyed hash, not the address: the store keeps no address, and neither
    // does a log line that names a counter key when Valkey fails.
    const client = mintHmacToken(CLIENT_KEY_DOMAIN, clientAddress);
    const ceiling: ClientCeiling = CLIENT_CAPS[surface];
    const caps: Cap[] = [
        { name: "client", key: `${KEY_PREFIX}:${surface}:client:${client}`, max: ceiling.max, windowMs: ceiling.windowMs },
    ];
    if (ceiling.perDay) {
        caps.push({ name: "client-day", key: `${KEY_PREFIX}:${surface}:client-day:${client}`, max: ceiling.perDay, windowMs: DAY });
    }
    return claimAllowance(surface, caps);
}

/**
 * Count one email against the cap of the address that it goes to. The key
 * holds a keyed hash of the address, never the address.
 */
export async function claimAddressWork(surface: AddressSurface, email: string): Promise<Allowance> {
    const address = mintHmacToken(ADDRESS_KEY_DOMAIN, normalizeEmail(email));
    return claimAllowance(surface, [
        { name: "address", key: `${KEY_PREFIX}:${surface}:address:${address}`, ...ADDRESS_CAPS[surface] },
    ]);
}

/** Count one billed call against a budget that every client shares. */
export async function claimSharedBudget(budget: SharedBudget): Promise<Allowance> {
    return claimAllowance(budget, [
        { name: "all", key: `${KEY_PREFIX}:${budget}:all`, ...SHARED_BUDGETS[budget], alertAtHalf: true },
    ]);
}
