const BOTTOM_BAR_HEIGHT = '--bottom-bar-height';

/**
 * A ref for a bar that holds the bottom edge of a phone's screen. It
 * publishes the height of the bar, so that the cookie notice (ConsentChip)
 * sits above the bar and not on top of its buttons. A callback ref, because
 * a bar can mount later than the component that renders it.
 */
export function bottomBarRef(bar: HTMLElement | null): (() => void) | undefined {
    if (!bar) return;
    const root = document.documentElement;
    const publish = () => root.style.setProperty(BOTTOM_BAR_HEIGHT, `${bar.offsetHeight}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(bar);
    return () => {
        observer.disconnect();
        root.style.removeProperty(BOTTOM_BAR_HEIGHT);
    };
}
