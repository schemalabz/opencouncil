/**
 * `href` with the `utm_*` params of the current address added to its query.
 *
 * Use it when a page rewrites its own address. When the reader accepts cookies,
 * posthog-js clears its stored values and reads the campaign from the address
 * again, so a page that drops the tags loses where the visit came from.
 *
 * `href` has no hash and no `utm_*` params of its own.
 */
export function keepUtmParams(href: string, currentSearch: string): string {
    const tags = new URLSearchParams(
        [...new URLSearchParams(currentSearch)].filter(([name]) => name.startsWith('utm_')),
    ).toString();
    if (!tags) return href;
    return `${href}${href.includes('?') ? '&' : '?'}${tags}`;
}
