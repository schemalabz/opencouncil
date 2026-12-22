import { act, render } from '@testing-library/react';
import { useOnSeen } from '../useOnSeen';

let report: (isIntersecting: boolean) => void;
const disconnect = jest.fn();

class FakeObserver {
    constructor(callback: IntersectionObserverCallback) {
        report = isIntersecting => callback([{ isIntersecting } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
    observe = jest.fn();
    disconnect = disconnect;
}

function Block({ onSeen }: { onSeen: () => void }) {
    return <div ref={useOnSeen<HTMLDivElement>(onSeen)} />;
}

describe('useOnSeen', () => {
    const original = globalThis.IntersectionObserver;
    beforeEach(() => {
        disconnect.mockReset();
        globalThis.IntersectionObserver = FakeObserver as unknown as typeof IntersectionObserver;
    });
    afterEach(() => { globalThis.IntersectionObserver = original; });

    it('waits for the element to scroll into view, and then calls the latest callback once', () => {
        const first = jest.fn();
        const latest = jest.fn();
        const { rerender } = render(<Block onSeen={first} />);
        act(() => report(false));
        expect(first).not.toHaveBeenCalled();
        expect(disconnect).not.toHaveBeenCalled();

        rerender(<Block onSeen={latest} />);
        act(() => report(true));
        act(() => report(true));
        expect(first).not.toHaveBeenCalled();
        expect(latest).toHaveBeenCalledTimes(1);
    });
});
