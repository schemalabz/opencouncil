/** @jest-environment node */
jest.mock("@/env.mjs", () => ({ env: { NEXTAUTH_SECRET: "test-secret" } }));
const mockIncr = jest.fn();
jest.mock("@/lib/cache/valkey", () => ({
    cacheIncrWindow: (...args: unknown[]) => mockIncr(...args),
    isCacheConfigured: () => true,
}));
const mockClaimAlertWindow = jest.fn();
jest.mock("@/lib/cache/alertWindow", () => ({ claimAlertWindow: (...args: unknown[]) => mockClaimAlertWindow(...args) }));
const mockAlert = jest.fn();
jest.mock("@/lib/discord-core", () => ({ sendAdminAlert: (...args: unknown[]) => mockAlert(...args) }));

import { mintHmacToken } from "@/lib/hmacToken";
import { addressGroup } from "@/lib/utils/clientAddress.cjs";
import { RATE_LIMIT_KEY_PREFIX } from "../limiter";
import { ADDRESS_CAPS, CLIENT_CAPS, SHARED_BUDGETS, claimAddressWork, claimClientWork, claimClientWorkAt, claimSharedBudget } from "../publicWork";

const DAY = 24 * 60 * 60_000;
const from = (ip: string) => new Headers({ "do-connecting-ip": ip });
/** The part of a counter key that stands for a client. */
const client = (ip: string) => mintHmacToken("rate-limit-client:", addressGroup(ip));
const CLIENT = client("203.0.113.9");
const counted = () => mockIncr.mock.calls.map(([key]) => key);
/** Every counter inside its cap, except the keys that hold one of these parts. */
const full = (...parts: string[]) =>
    mockIncr.mockImplementation(async (key: string) => ({
        count: parts.some((part) => key.includes(part)) ? 1_000_000 : 1,
        resetInMs: 5000,
    }));

/** One Valkey: a count per key, and an alert window per key that the first claim closes. */
const oneValkey = () => {
    const counts = new Map<string, number>();
    mockIncr.mockImplementation(async (key: string) => {
        const count = (counts.get(key) ?? 0) + 1;
        counts.set(key, count);
        return { count, resetInMs: 5000 };
    });
    const claimed = new Set<string>();
    mockClaimAlertWindow.mockImplementation(async (key: string) => !claimed.has(key) && Boolean(claimed.add(key)));
};
const flush = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
    mockIncr.mockReset();
    mockAlert.mockReset();
    mockClaimAlertWindow.mockReset();
    mockClaimAlertWindow.mockResolvedValue(false);
    full();
});

describe("claimClientWork", () => {
    it("counts the request against the address that the ingress named", async () => {
        expect(await claimClientWork("search", from("203.0.113.9"))).toEqual({ ok: true });
        expect(mockIncr).toHaveBeenCalledWith(`${RATE_LIMIT_KEY_PREFIX}:search:client:${CLIENT}`, CLIENT_CAPS.search.windowMs);
    });

    // A counter key reaches the log when Valkey fails, and the store is not a place for addresses.
    it("keeps the address out of the counter key", async () => {
        await claimClientWork("places-details", from("203.0.113.9"));

        expect(counted().join(" ")).not.toContain("203.0.113.9");
    });

    it("counts two addresses of one IPv6 subscriber on one key", async () => {
        await claimClientWork("search", from("2a02:587:1a2b:3c4d::1"));
        await claimClientWork("search", from("2a02:587:1a2b:3c4d:ffff:ffff:ffff:ffff"));

        expect(counted()[0]).toBe(counted()[1]);
        expect(counted()[0]).not.toBe(`${RATE_LIMIT_KEY_PREFIX}:search:client:${CLIENT}`);
    });

    it("refuses the request past the cap of its surface", async () => {
        full(":client:");

        expect(await claimClientWork("geocode", from("203.0.113.9"))).toMatchObject({ ok: false, retryAfterMs: 5000 });
    });

    it("allows the last request inside the cap", async () => {
        mockIncr.mockResolvedValue({ count: CLIENT_CAPS.search.max, resetInMs: 5000 });

        expect(await claimClientWork("search", from("203.0.113.9"))).toEqual({ ok: true });
    });

    it("does not count a request that did not pass the edge", async () => {
        expect(await claimClientWork("search", new Headers())).toEqual({ ok: true });
        expect(mockIncr).not.toHaveBeenCalled();
    });

    it("goes on uncounted when the store does not answer", async () => {
        mockIncr.mockResolvedValue("unavailable");
        jest.spyOn(console, "error").mockImplementation(() => {});

        expect(await claimClientWork("search", from("203.0.113.9"))).toEqual({ ok: true });
    });

    // Without it, one client that stays under the short cap all day spends
    // the whole shared budget, and the feature is off for every reader.
    it("counts a surface that draws on a shared budget per day as well", async () => {
        await claimClientWork("places-details", from("203.0.113.9"));

        expect(mockIncr.mock.calls).toEqual([
            [`${RATE_LIMIT_KEY_PREFIX}:places-details:client:${CLIENT}`, CLIENT_CAPS["places-details"].windowMs],
            [`${RATE_LIMIT_KEY_PREFIX}:places-details:client-day:${CLIENT}`, DAY],
        ]);
    });

    it("refuses a client past its day, inside its short cap", async () => {
        full(":client-day:");

        expect(await claimClientWork("places-details", from("203.0.113.9"))).toMatchObject({ ok: false, cap: { name: "client-day" } });
    });

    it("does not count the day of a request that the short cap refused", async () => {
        full(":client:");

        await claimClientWork("places-details", from("203.0.113.9"));

        expect(counted()).toEqual([`${RATE_LIMIT_KEY_PREFIX}:places-details:client:${CLIENT}`]);
    });

    it("counts an address that was read earlier the same way", async () => {
        await claimClientWorkAt("search", "203.0.113.9");
        expect(counted()).toEqual([`${RATE_LIMIT_KEY_PREFIX}:search:client:${CLIENT}`]);

        mockIncr.mockClear();
        expect(await claimClientWorkAt("search", null)).toEqual({ ok: true });
        expect(mockIncr).not.toHaveBeenCalled();
    });
});

describe("claimAddressWork", () => {
    it("counts every client on the key of the address, whatever its case and spacing", async () => {
        expect(await claimAddressWork("contact-form", " Maria@Example.org")).toEqual({ ok: true });
        await claimAddressWork("contact-form", "maria@example.org");

        expect(counted()[0]).toBe(counted()[1]);
        expect(mockIncr).toHaveBeenCalledWith(counted()[0], ADDRESS_CAPS["contact-form"].windowMs);
    });

    // An email address is personal data, and a counter key reaches the log when Valkey fails.
    it("keeps the address out of the counter key", async () => {
        await claimAddressWork("magic-link", "maria@example.org");

        expect(counted()[0]).toMatch(new RegExp(`^${RATE_LIMIT_KEY_PREFIX}:magic-link:address:[0-9a-f]{64}$`));
    });

    it("keeps the counts of two surfaces apart", async () => {
        await claimAddressWork("magic-link", "maria@example.org");
        await claimAddressWork("contact-form", "maria@example.org");

        expect(counted()[0]).not.toBe(counted()[1]);
    });

    it("refuses the email past the cap of the address", async () => {
        full(":address:");

        expect(await claimAddressWork("magic-link", "maria@example.org")).toMatchObject({ ok: false, retryAfterMs: 5000 });
    });
});

describe("claimSharedBudget", () => {
    it("counts every client on one key", async () => {
        expect(await claimSharedBudget("google-places-details")).toEqual({ ok: true });
        expect(mockIncr).toHaveBeenCalledWith(
            `${RATE_LIMIT_KEY_PREFIX}:google-places-details:all`,
            SHARED_BUDGETS["google-places-details"].windowMs,
        );
    });

    it("refuses the call past the budget", async () => {
        full(":all");

        expect(await claimSharedBudget("search-geocode")).toMatchObject({ ok: false });
    });

    // At the first refusal the work is already off for every reader. The
    // alert at half leaves the team the rest of the window to act.
    it.each(Object.keys(SHARED_BUDGETS) as (keyof typeof SHARED_BUDGETS)[])(
        "alerts %s once past half, and again at its first refusal",
        async (budget) => {
            oneValkey();
            const { max } = SHARED_BUDGETS[budget];
            const alertsAt: number[] = [];
            for (let count = 1; count <= max + 3; count++) {
                expect((await claimSharedBudget(budget)).ok).toBe(count <= max);
                await flush();
                while (alertsAt.length < mockAlert.mock.calls.length) alertsAt.push(count);
            }

            expect(alertsAt).toEqual([Math.floor(max / 2) + 1, max + 1]);
            expect(mockAlert.mock.calls[0][0].title).toContain(budget);
            expect(mockAlert.mock.calls[1][0].title).toBe(`🚦 Rate limit reached: ${budget}`);
        },
    );
});

describe("the caps per client and per address", () => {
    it.each(Object.keys(CLIENT_CAPS) as (keyof typeof CLIENT_CAPS)[])("send no alert at half for the client cap of %s", async (surface) => {
        oneValkey();
        for (let i = 0; i < CLIENT_CAPS[surface].max; i++) expect(await claimClientWork(surface, from("203.0.113.9"))).toEqual({ ok: true });
        await flush();

        expect(mockAlert).not.toHaveBeenCalled();
    });

    it.each(Object.keys(ADDRESS_CAPS) as (keyof typeof ADDRESS_CAPS)[])("send no alert at half for the address cap of %s", async (surface) => {
        oneValkey();
        for (let i = 0; i < ADDRESS_CAPS[surface].max; i++) expect(await claimAddressWork(surface, "maria@example.org")).toEqual({ ok: true });
        await flush();

        expect(mockAlert).not.toHaveBeenCalled();
    });
});

describe("the ceilings", () => {
    // One lookup of search is one autocomplete and at most one details
    // request. The windows of two budgets start at different times, so search
    // can spend two of its windows inside one window of a Google budget.
    it("leaves lookups for the address fields when search spends all of its own", () => {
        expect(2 * SHARED_BUDGETS["search-geocode"].max).toBeLessThan(SHARED_BUDGETS["google-places-details"].max);
        expect(2 * SHARED_BUDGETS["search-geocode"].max).toBeLessThan(SHARED_BUDGETS["google-places-autocomplete"].max);
    });

    it.each([
        ["places-autocomplete", ["google-places-autocomplete"]],
        ["places-details", ["google-places-details"]],
        ["search-extraction", ["search-extraction"]],
        ["decision-poll", ["decision-poll"]],
    ] as const)("lets one client take at most a quarter of the budget that %s draws on", (surface, [budget]) => {
        expect(CLIENT_CAPS[surface].perDay).toBeLessThanOrEqual(SHARED_BUDGETS[budget].max / 4);
    });

    // The map's address box and the signup's position draw on one budget.
    it("lets one client take at most a third of the geocoding budget through both of its surfaces", () => {
        expect(CLIENT_CAPS.geocode.perDay + CLIENT_CAPS["reverse-geocode"].perDay).toBeLessThanOrEqual(SHARED_BUDGETS["google-geocoding"].max / 3);
    });
});
