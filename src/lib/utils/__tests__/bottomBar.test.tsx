/** @jest-environment jsdom */
import { render } from '@testing-library/react';
import { bottomBarRef } from '@/lib/utils/bottomBar';

function Page({ showBar }: { showBar: boolean }) {
    return showBar ? <nav ref={bottomBarRef} /> : null;
}

const published = () => document.documentElement.style.getPropertyValue('--bottom-bar-height');

describe('bottomBarRef', () => {
    it('publishes the height of a bar that mounts later, and removes it with the bar', () => {
        const { rerender } = render(<Page showBar={false} />);
        expect(published()).toBe('');

        rerender(<Page showBar />);
        expect(published()).toBe('0px');

        rerender(<Page showBar={false} />);
        expect(published()).toBe('');
    });
});
