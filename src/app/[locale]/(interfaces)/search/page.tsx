"use server";
import { default as SearchPageComponent } from "@/components/search/SearchPage";
import { Suspense } from "react";
import { Metadata } from "next";
import { withCanonicalUrl } from '@/lib/utils/hreflang';
import { getOgLocale } from '@/i18n/config';
import { buildOgImageUrl } from '@/lib/og/locale';

export async function generateMetadata(props: { params: Promise<{ locale: string }> }): Promise<Metadata> {
    const { locale } = await props.params;
    const description = "Αναζητήστε στα δημοτικά και τα περιφερειακά συμβούλια του OpenCouncil. Βρείτε αναφορές σε θέματα, τοποθετήσεις συμβούλων, στατιστικά και πολλά άλλα χρησιμοποιώντας την έξυπνη αναζήτηση του OpenCouncil.";

    const ogImageUrl = buildOgImageUrl(locale, { pageType: 'search' });

    return withCanonicalUrl('/search', {
        title: "Αναζήτηση | OpenCouncil",
        description,
        keywords: [
            'αναζήτηση',
            'δημοτικά συμβούλια',
            'περιφερειακά συμβούλια',
            'τοποθετήσεις',
            'θέματα',
            'στατιστικά',
            'δημοτικοί σύμβουλοι',
            'περιφερειακοί σύμβουλοι',
            'OpenCouncil',
            'έξυπνη αναζήτηση',
            'τοπική αυτοδιοίκηση'
        ],
        authors: [{ name: 'OpenCouncil' }],
        openGraph: {
            title: "Αναζήτηση | OpenCouncil",
            description,
            type: 'website',
            siteName: 'OpenCouncil',
            images: [
                {
                    url: ogImageUrl,
                    width: 1200,
                    height: 630,
                    alt: "Αναζήτηση στα Δημοτικά και τα Περιφερειακά Συμβούλια - OpenCouncil",
                }
            ],
            locale: getOgLocale(locale),
        },
        twitter: {
            card: 'summary_large_image',
            title: "Αναζήτηση | OpenCouncil",
            description,
            images: [ogImageUrl],
            creator: '@opencouncil',
            site: '@opencouncil'
        },
        other: {
            'search:type': 'intelligent',
            'search:scope': 'municipal-councils',
            'search:features': 'transcripts,statistics,people',
        }
    });
}

export default async function SearchPage(props: { params: Promise<{ locale: string }> }) {
    const params = await props.params;

    const {
        locale
    } = params;

    return <Suspense fallback={<div>Loading...</div>}>
        <SearchPageComponent />
    </Suspense>
}