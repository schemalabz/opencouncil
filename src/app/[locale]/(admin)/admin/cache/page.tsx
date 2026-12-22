import { Metadata } from 'next';
import { CacheRevalidationForm } from '@/components/admin/cache/CacheRevalidationForm';
import { CacheStats } from '@/components/admin/cache/CacheStats';
import { withUserAuthorizedToEdit } from '@/lib/auth';
import { AdminPage, AdminPageHeader } from '@/components/admin/AdminPage';

export const metadata: Metadata = {
    title: 'Cache Revalidation - Admin',
    description: 'Revalidate cache across the application',
};

export default async function CacheRevalidationPage() {
    await withUserAuthorizedToEdit({});
    return (
        <AdminPage width="medium">
            <AdminPageHeader
                title="Cache"
                description={
                    <>
                        This page is intended for debugging purposes and should be used when there are issues with cache in production that require manual intervention. For a better understanding of Next.js caching mechanisms, please refer to{' '}
                        <a
                            href="https://blog.webdevsimplified.com/2024-01/next-js-app-router-cache/"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-foreground underline underline-offset-2"
                        >
                            this comprehensive guide on Next.js App Router caching
                        </a>
                        {' '}and the{' '}
                        <a
                            href="https://nextjs.org/docs/app/deep-dive/caching"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-foreground underline underline-offset-2"
                        >
                            official Next.js caching documentation
                        </a>.
                    </>
                }
            />

            <CacheStats />
            <CacheRevalidationForm />
        </AdminPage>
    );
}
