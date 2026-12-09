import { isbot } from 'isbot';

/**
 * Whether these request headers come from something other than a person's
 * browser: a crawler, an HTTP library, a headless browser, or a client that
 * names no user agent at all. For an entry point that only a browser
 * reaches, such as a Server Action behind a form field, and for the parts of
 * a page that only a reader uses, such as the related subjects of a subject
 * page, which cost index queries on every page that a crawler walks. Not for
 * the public API, where a program is the expected caller. Read the headers
 * in the request scope, and not inside a cached function.
 *
 * `isbot` keeps a maintained list of crawlers. Next's own `userAgent().isBot`
 * knows the search engines and GPTBot but not ClaudeBot, Bytespider,
 * Amazonbot, meta-externalagent, CCBot, PerplexityBot, OAI-SearchBot or the
 * SEO crawlers, and those may be most of the subject-page traffic.
 */
export function isAutomatedClient(requestHeaders: Headers): boolean {
    const userAgent = requestHeaders.get('user-agent');
    return !userAgent || isbot(userAgent);
}
