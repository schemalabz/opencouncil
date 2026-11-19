import { MetadataRoute } from 'next'
import { headers } from 'next/headers'
import { getRealmBaseUrlFromRequest } from '@/lib/realm.server'

// Dynamic per realm: each domain advertises its own sitemap and canonical host,
// resolved from the request Host (opencouncil.gr vs opencouncil.fr). Forced
// dynamic so it isn't statically generated at build time (no Host → greece).
export const dynamic = 'force-dynamic'

/** A PR preview (pr-N.opencouncil.dev) is public but not for crawlers: every page they open costs work the site never asked for, such as illustration generation. */
const PREVIEW_HOST = /^pr-\d+\./

export default async function robots(): Promise<MetadataRoute.Robots> {
    const host = (await headers()).get('host') ?? ''
    if (PREVIEW_HOST.test(host)) {
        return { rules: { userAgent: '*', disallow: '/' } }
    }
    const baseUrl = await getRealmBaseUrlFromRequest()

    return {
        rules: {
            userAgent: '*',
            // A shared excerpt links to the transcript with its selector, which
            // starts with cityId. The longer rule wins, so link previews can
            // read the excerpt. The transcript page marks these URLs noindex.
            allow: ['/', '/*/*/transcript?cityId='],
            disallow: [
                // Raw transcript pages are surfaced via subject pages; don't index them.
                '/*/*/transcript',
                // A search with a query in its URL runs when the page opens,
                // and a link can carry one per subject. The page of results
                // has nothing to index, and each visit costs a search. The
                // bare /search page stays crawlable. The second pattern is
                // the same page under a locale prefix (/en/search?…).
                '/search?',
                '/*/search?',
            ],
        },
        sitemap: `${baseUrl}/sitemap.xml`,
        host: baseUrl,
    }
}
