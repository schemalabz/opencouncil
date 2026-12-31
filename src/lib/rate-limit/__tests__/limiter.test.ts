/** @jest-environment node */
import { RATE_LIMIT_KEY_PREFIX, claimAllowance } from "../limiter";
import type { Cap } from "../rules";

const mockIncr = jest.fn();
const mockConfigured = jest.fn();
const mockAlert = jest.fn();
const mockClaimAlertWindow = jest.fn();
jest.mock("@/lib/cache/valkey", () => ({
    cacheIncrWindow: (...args: unknown[]) => mockIncr(...args),
    isCacheConfigured: () => mockConfigured(),
}));
jest.mock("@/lib/cache/alertWindow", () => ({ claimAlertWindow: (...args: unknown[]) => mockClaimAlertWindow(...args) }));
jest.mock("@/lib/discord-core", () => ({ sendAdminAlert: (...args: unknown[]) => mockAlert(...args) }));

const flush = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
    for (const m of [mockIncr, mockConfigured, mockAlert, mockClaimAlertWindow]) m.mockReset();
    mockClaimAlertWindow.mockResolvedValue(true);
    jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe("claimAllowance with Valkey", () => {
    beforeEach(() => mockConfigured.mockReturnValue(true));

    it("counts every cap and allows within them", async () => {
        mockIncr.mockResolvedValue({ count: 1, resetInMs: 1000 });
        const caps: Cap[] = [
            { name: "address", key: "a", max: 5, windowMs: 1000 },
            { name: "ip", key: "b", max: 30, windowMs: 1000 },
        ];
        expect(await claimAllowance("s", caps)).toEqual({ ok: true });
        expect(mockIncr).toHaveBeenCalledWith("a", 1000);
        expect(mockIncr).toHaveBeenCalledWith("b", 1000);
        expect(mockAlert).not.toHaveBeenCalled();
    });

    it("refuses past a cap and alerts once per window", async () => {
        mockIncr.mockResolvedValue({ count: 6, resetInMs: 30_000 });
        const cap: Cap = { name: "address", key: "a", max: 5, windowMs: 3_600_000 };
        expect(await claimAllowance("magic-link", [cap])).toEqual({ ok: false, cap, retryAfterMs: 30_000 });
        await flush();
        expect(mockClaimAlertWindow).toHaveBeenCalledWith(`${RATE_LIMIT_KEY_PREFIX}:alert:magic-link:address`, 3600);
        expect(mockAlert).toHaveBeenCalledTimes(1);
        expect(mockAlert.mock.calls[0][0].title).toContain("magic-link");
        expect(mockAlert.mock.calls[0][0]).toMatchObject({ category: "infra", kind: "rate-cap-reached", subject: "magic-link/address" });

        mockClaimAlertWindow.mockResolvedValue(false);
        expect((await claimAllowance("magic-link", [cap])).ok).toBe(false);
        await flush();
        expect(mockAlert).toHaveBeenCalledTimes(1);
    });

    it("stops counting at the first cap that refuses", async () => {
        mockIncr.mockResolvedValueOnce({ count: 6, resetInMs: 1000 });
        const ip: Cap = { name: "ip", key: "ip", max: 5, windowMs: 1000 };
        const all: Cap = { name: "all", key: "all", max: 60, windowMs: 1000 };
        expect(await claimAllowance("contact-form", [ip, all])).toEqual({ ok: false, cap: ip, retryAfterMs: 1000 });
        expect(mockIncr).toHaveBeenCalledTimes(1);
        expect(mockIncr).not.toHaveBeenCalledWith("all", 1000);
    });

    it("lets the request through when Valkey does not answer, and alerts", async () => {
        mockIncr.mockResolvedValue("unavailable");
        expect(await claimAllowance("s", [{ name: "ip", key: "b", max: 1, windowMs: 1000 }])).toEqual({ ok: true });
        await flush();
        expect(mockClaimAlertWindow).toHaveBeenCalledWith(`${RATE_LIMIT_KEY_PREFIX}:alert:degraded`, 600);
        expect(mockAlert.mock.calls[0][0].title).toContain("degraded");
        expect(mockAlert.mock.calls[0][0]).toMatchObject({ category: "infra", kind: "rate-limiter-degraded", subject: null });
    });

    it("still refuses on the caps Valkey did count", async () => {
        mockIncr.mockResolvedValueOnce("unavailable").mockResolvedValueOnce({ count: 2, resetInMs: 500 });
        const counted: Cap = { name: "ip", key: "b", max: 1, windowMs: 1000 };
        const result = await claimAllowance("s", [{ name: "address", key: "a", max: 1, windowMs: 1000 }, counted]);
        expect(result).toEqual({ ok: false, cap: counted, retryAfterMs: 500 });
    });

    it("never throws when the alert does", async () => {
        mockIncr.mockResolvedValue({ count: 9, resetInMs: 1 });
        mockAlert.mockRejectedValue(new Error("discord down"));
        expect((await claimAllowance("s", [{ name: "ip", key: "b", max: 1, windowMs: 1000 }])).ok).toBe(false);
        await flush();
    });
});

describe("claimAllowance without CACHE_URL", () => {
    beforeEach(() => mockConfigured.mockReturnValue(false));

    it("counts in this process and refuses at the cap", async () => {
        const cap: Cap = { name: "ip", key: `memory:${Date.now()}`, max: 2, windowMs: 60_000 };
        expect(await claimAllowance("s", [cap])).toEqual({ ok: true });
        expect(await claimAllowance("s", [cap])).toEqual({ ok: true });
        const refused = await claimAllowance("s", [cap]);
        expect(refused.ok).toBe(false);
        if (!refused.ok) expect(refused.retryAfterMs).toBeLessThanOrEqual(60_000);
        expect(mockIncr).not.toHaveBeenCalled();
    });

    it("leaves room in the shared cap for others when one client is refused", async () => {
        const stamp = Date.now();
        const capsFor = (client: string): Cap[] => [
            { name: "ip", key: `memory:${stamp}:ip:${client}`, max: 2, windowMs: 60_000 },
            { name: "all", key: `memory:${stamp}:all`, max: 3, windowMs: 60_000 },
        ];
        for (let i = 0; i < 2; i++) expect(await claimAllowance("s", capsFor("noisy"))).toEqual({ ok: true });
        for (let i = 0; i < 20; i++) expect((await claimAllowance("s", capsFor("noisy"))).ok).toBe(false);
        expect(await claimAllowance("s", capsFor("other"))).toEqual({ ok: true });
        const full = await claimAllowance("s", capsFor("third"));
        expect(full.ok).toBe(false);
        if (!full.ok) expect(full.cap.name).toBe("all");
    });
});

// A refusal of a shared budget turns the work off for every reader until the
// window ends. The team hears of a budget at half, while there is time to act.
describe("the alert at half of a budget", () => {
    const budget = (key: string): Cap => ({ name: "all", key, max: 10, windowMs: 3_600_000, alertAtHalf: true });
    /** One Valkey: an atomic count per key, which every container shares. */
    const oneValkey = () => {
        const counts = new Map<string, number>();
        mockIncr.mockImplementation(async (key: string) => {
            const count = (counts.get(key) ?? 0) + 1;
            counts.set(key, count);
            return { count, resetInMs: 1000 };
        });
    };
    const titles = () => mockAlert.mock.calls.map(([alert]) => alert.title as string);
    const halfAlerts = () => titles().filter((title) => title.includes("Half"));

    describe("with Valkey", () => {
        beforeEach(() => {
            mockConfigured.mockReturnValue(true);
            oneValkey();
        });

        it("alerts once, at the first count above half, with no extra call to Valkey", async () => {
            const alertsAt: number[] = [];
            for (let count = 1; count <= 10; count++) {
                expect(await claimAllowance("search-geocode", [budget("k")])).toEqual({ ok: true });
                await flush();
                if (mockAlert.mock.calls.length > alertsAt.length) alertsAt.push(count);
            }

            expect(alertsAt).toEqual([6]);
            expect(mockIncr).toHaveBeenCalledTimes(10);
            expect(mockClaimAlertWindow).not.toHaveBeenCalled();
        });

        it("alerts once across containers that count on one Valkey", async () => {
            const containers = [0, 1, 2].map(() => {
                let claim: typeof claimAllowance = claimAllowance;
                jest.isolateModules(() => {
                    claim = (jest.requireActual("../limiter") as { claimAllowance: typeof claimAllowance }).claimAllowance;
                });
                return claim;
            });
            for (let i = 0; i < 10; i++) await containers[i % 3]("search-geocode", [budget("shared")]);
            await flush();

            expect(halfAlerts()).toHaveLength(1);
        });

        it("names the budget, its number and its window, and when the refusal alert comes", async () => {
            for (let i = 0; i < 6; i++) await claimAllowance("search-geocode", [budget("k")]);
            await flush();

            const [alert] = mockAlert.mock.calls.map(([sent]) => sent);
            expect(alert).toMatchObject({ category: "infra", kind: "rate-budget-half-used", subject: "search-geocode/all" });
            expect(alert.title).toContain("search-geocode");
            expect(alert.description).toContain("5 of 10 in an hour");
            expect(alert.description).toContain("past 10");
            expect(JSON.stringify(alert)).not.toContain('"k"');
        });

        it("still alerts at the first refusal", async () => {
            for (let i = 0; i < 13; i++) await claimAllowance("search-geocode", [budget("k")]);
            await flush();

            expect(titles()).toEqual([expect.stringContaining("Half"), "🚦 Rate limit reached: search-geocode", "🚦 Rate limit reached: search-geocode", "🚦 Rate limit reached: search-geocode"]);
            expect(mockClaimAlertWindow).toHaveBeenCalledTimes(3);
        });

        it("sends no alert at half for a cap that does not ask for one", async () => {
            const client: Cap = { name: "client", key: "c", max: 10, windowMs: 1000 };
            for (let i = 0; i < 10; i++) await claimAllowance("search", [client]);
            await flush();

            expect(mockAlert).not.toHaveBeenCalled();
        });

        it("sends no alert at half for a count that Valkey does not answer", async () => {
            mockIncr.mockResolvedValue("unavailable");
            for (let i = 0; i < 10; i++) await claimAllowance("search-geocode", [budget("k")]);
            await flush();

            expect(halfAlerts()).toHaveLength(0);
            expect(titles()).toContain("🚦 Rate limiting degraded");
        });

        it("never throws and never waits for the alert", async () => {
            for (let i = 0; i < 5; i++) await claimAllowance("search-geocode", [budget("k")]);
            mockAlert.mockImplementationOnce(() => new Promise(() => {}));
            expect(await claimAllowance("search-geocode", [budget("k")])).toEqual({ ok: true });

            for (let i = 0; i < 5; i++) await claimAllowance("search-geocode", [budget("other")]);
            mockAlert.mockRejectedValueOnce(new Error("discord down"));
            expect(await claimAllowance("search-geocode", [budget("other")])).toEqual({ ok: true });
            await flush();
            expect(halfAlerts()).toHaveLength(2);
        });
    });

    it("alerts once on the counters of one process", async () => {
        mockConfigured.mockReturnValue(false);
        const key = `memory:${Date.now()}:half`;
        const alertsAt: number[] = [];
        for (let count = 1; count <= 10; count++) {
            expect(await claimAllowance("contact-form", [budget(key)])).toEqual({ ok: true });
            await flush();
            if (mockAlert.mock.calls.length > alertsAt.length) alertsAt.push(count);
        }

        expect(alertsAt).toEqual([6]);
        expect(mockIncr).not.toHaveBeenCalled();
    });
});

// Staging and production can share one Valkey. A refusal in one of them must
// not close the alert window of the same cap in the other.
describe("the alert window of a refusal", () => {
    const keyIn = async (deployment: string) => {
        const saved = process.env.DEPLOYMENT_ENV;
        process.env.DEPLOYMENT_ENV = deployment;
        try {
            let claim: typeof claimAllowance = claimAllowance;
            jest.isolateModules(() => {
                claim = (jest.requireActual("../limiter") as { claimAllowance: typeof claimAllowance }).claimAllowance;
            });
            mockClaimAlertWindow.mockClear();
            mockConfigured.mockReturnValue(true);
            mockIncr.mockResolvedValue({ count: 6, resetInMs: 1000 });
            await claim("search", [{ name: "all", key: "k", max: 5, windowMs: 1000 }]);
            await flush();
            return mockClaimAlertWindow.mock.calls[0][0] as string;
        } finally {
            if (saved === undefined) delete process.env.DEPLOYMENT_ENV;
            else process.env.DEPLOYMENT_ENV = saved;
        }
    };

    it("is a different key in staging and in production", async () => {
        const staging = await keyIn("staging");
        const production = await keyIn("production");

        expect(staging).toBe("rate-limit:staging:alert:search:all");
        expect(production).toBe("rate-limit:production:alert:search:all");
    });
});
