import { IMAGE_STORAGE_HOSTS, pathStyleBucketUrl } from '@/lib/utils/storageHosts.cjs';

/** https with no credentials and no port: the only form of URL that the server fetches an image from. */
export function isPlainHttpsUrl(url: URL): boolean {
    return url.protocol === 'https:' && !url.username && !url.password && !url.port;
}

/**
 * Whether the site draws this URL as it is: a plain https URL on our storage,
 * or a file in the bucket of a deployment with its own path-style storage.
 */
export function isStoredImageUrl(rawUrl: string): boolean {
    try {
        const url = new URL(rawUrl);
        const ownBucket = pathStyleBucketUrl();
        if (ownBucket && url.href.startsWith(ownBucket.href)) return true;
        return isPlainHttpsUrl(url) && IMAGE_STORAGE_HOSTS.includes(url.hostname);
    } catch {
        return false;
    }
}
