import { act, render, screen } from '@testing-library/react';
import { useMediaQuery } from '@/hooks/use-media-query';

const QUERY = '(max-width: 767px)';

function Segment() {
    return <span>{useMediaQuery(QUERY) ? 'mobile' : 'desktop'}</span>;
}

describe('useMediaQuery', () => {
    const listeners = new Set<() => void>();
    const media = {
        matches: false,
        addEventListener: (_: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    };
    const original = window.matchMedia;

    beforeEach(() => {
        media.matches = false;
        listeners.clear();
        window.matchMedia = jest.fn(() => media) as unknown as typeof window.matchMedia;
    });
    afterEach(() => {
        window.matchMedia = original;
    });

    it('shares one native listener between all the components that ask the same query', () => {
        const { unmount } = render(<>{Array.from({ length: 200 }, (_, i) => <Segment key={i} />)}</>);
        expect(listeners.size).toBe(1);

        media.matches = true;
        act(() => listeners.forEach((listener) => listener()));
        expect(screen.getAllByText('mobile')).toHaveLength(200);

        unmount();
        expect(listeners.size).toBe(0);
    });
});
