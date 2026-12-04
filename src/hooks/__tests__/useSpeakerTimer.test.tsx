import { act, renderHook } from "@testing-library/react";
import { useSpeakerTimer } from "../useSpeakerTimer";

describe("useSpeakerTimer", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    const advance = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });

    it("waits on the default 3' countdown", () => {
        const { result } = renderHook(() => useSpeakerTimer());
        expect(result.current).toMatchObject({ seconds: 180, running: false, hasStarted: false, countdownMinutes: 3 });
    });

    it("starts the selected countdown on toggle, and a preset starts its own at once", () => {
        const { result } = renderHook(() => useSpeakerTimer());
        act(() => result.current.toggle());
        advance(10_000);
        expect(result.current.seconds).toBe(170);

        act(() => result.current.startCountdown(1));
        advance(5_000);
        expect(result.current).toMatchObject({ seconds: 55, running: true, countdownMinutes: 1 });
    });

    it("keeps the elapsed time across a pause", () => {
        const { result } = renderHook(() => useSpeakerTimer());
        act(() => result.current.startCountdown(2));
        advance(20_000);
        act(() => result.current.toggle());
        advance(60_000);
        expect(result.current).toMatchObject({ seconds: 100, running: false });
        act(() => result.current.toggle());
        advance(10_000);
        expect(result.current.seconds).toBe(90);
    });

    it("resets to the selected countdown, not to the default", () => {
        const { result } = renderHook(() => useSpeakerTimer());
        act(() => result.current.startCountdown(5));
        advance(30_000);
        act(() => result.current.reset());
        expect(result.current).toMatchObject({ seconds: 300, running: false, hasStarted: false, countdownMinutes: 5 });
    });

    it("counts up without a limit", () => {
        const { result } = renderHook(() => useSpeakerTimer());
        act(() => result.current.startCountUp());
        advance(400_000);
        expect(result.current).toMatchObject({ seconds: 400, warning: false, countdownMinutes: null });
    });
});
