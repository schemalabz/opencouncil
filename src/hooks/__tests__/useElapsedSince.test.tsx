import { act, renderHook } from "@testing-library/react";
import { useElapsedSince } from "../useElapsedSince";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

describe("useElapsedSince", () => {
    const readAt = new Date("2026-03-01T12:00:00Z").getTime();

    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it("follows the clock each tick", () => {
        jest.setSystemTime(readAt);
        const { result } = renderHook(() => useElapsedSince(readAt, MINUTE));
        expect(result.current).toBe(0);

        act(() => { jest.advanceTimersByTime(3 * MINUTE); });
        expect(result.current).toBe(3 * MINUTE);
    });

    it("gives the true age of data that mounts again later, as after Back", () => {
        jest.setSystemTime(readAt);
        const first = renderHook(() => useElapsedSince(readAt, MINUTE));
        first.unmount();

        jest.setSystemTime(readAt + 2 * HOUR);
        const second = renderHook(() => useElapsedSince(readAt, MINUTE));
        expect(second.result.current).toBe(2 * HOUR);
    });

    it("starts again from a new read", () => {
        jest.setSystemTime(readAt);
        const { result, rerender } = renderHook(({ since }) => useElapsedSince(since, MINUTE), { initialProps: { since: readAt } });
        act(() => { jest.advanceTimersByTime(10 * MINUTE); });
        expect(result.current).toBe(10 * MINUTE);

        rerender({ since: readAt + 10 * MINUTE });
        expect(result.current).toBe(0);
    });

    it("gives 0 when the client clock is behind the server clock", () => {
        jest.setSystemTime(readAt - 5 * MINUTE);
        const { result } = renderHook(() => useElapsedSince(readAt, MINUTE));
        expect(result.current).toBe(0);
    });
});
