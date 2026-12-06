// Server-only by convention: uses next/headers, so it can only run in a request
// scope (server components / route handlers). Keep it out of client bundles
// and out of unstable_cache callbacks.
import { headers } from 'next/headers';
import { isbot } from 'isbot';

/**
 * Whether the current request comes from a crawler, by its User-Agent.
 *
 * `isbot` keeps a maintained list of crawlers. Next's own `userAgent().isBot`
 * knows the search engines and GPTBot but not ClaudeBot, Bytespider,
 * Amazonbot, meta-externalagent, CCBot, PerplexityBot, OAI-SearchBot or the
 * SEO crawlers, and those may be most of the subject-page traffic. A crawler
 * gets a page without the parts that only a reader uses, such as the related
 * subjects, which cost index queries on every page it walks.
 */
export async function isCrawlerRequest(): Promise<boolean> {
    return isbot((await headers()).get('user-agent'));
}

/**
 * Whether these request headers come from something other than a person's
 * browser: a crawler, an HTTP library, a headless browser, or a client that
 * names no user agent at all. For an entry point that only a browser
 * reaches, such as a Server Action behind a form field. Not for the public
 * API, where a program is the expected caller.
 */
export function isAutomatedClient(requestHeaders: Headers): boolean {
    const userAgent = requestHeaders.get('user-agent');
    return !userAgent || isbot(userAgent);
}
