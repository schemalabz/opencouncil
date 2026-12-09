import { useEffect, useState } from 'react';

/**
 * The time since `since` (epoch milliseconds from the server), updated each
 * `tickMs`. It reads the clock when the component mounts, so a page that the
 * router restores from its cache gets the true age of its data. The server
 * render and the hydration give 0. A client clock that differs from the
 * server clock moves the result by the difference.
 */
export function useElapsedSince(since: number, tickMs: number): number {
    const [now, setNow] = useState(since);
    useEffect(() => {
        const update = () => setNow(Date.now());
        update();
        const id = setInterval(update, tickMs);
        return () => clearInterval(id);
    }, [since, tickMs]);
    // A value of `now` that is older than a new `since` gives 0 until the effect runs.
    return Math.max(0, now - since);
}
