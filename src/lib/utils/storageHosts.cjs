// Plain CommonJS: next.config.mjs imports it, and so does the app.

/**
 * The hosts that serve the images we store. next/image loads only these
 * (next.config.mjs), the OG renderer fetches only these (og/remoteImage.ts),
 * and an image from any other host is copied into storage before its URL is
 * saved (storedImages.ts). data.opencouncil.gr is the CDN in front of the
 * bucket, which serves the subject illustrations.
 * The two functions below add the storages that are not on Spaces.
 */
const IMAGE_STORAGE_HOSTS = ['townhalls-gr.fra1.digitaloceanspaces.com', 'data.opencouncil.gr', 'fra1.digitaloceanspaces.com'];

/**
 * The address of this deployment's own bucket, where the storage has the
 * bucket in the path (DO_SPACES_PATH_STYLE): local development and the PR
 * previews. Null for a Spaces bucket, which the list above names. It reads
 * process.env because next.config.mjs needs it before src/env.mjs can load.
 */
function pathStyleBucketUrl() {
    if (process.env.DO_SPACES_PATH_STYLE !== 'true' || !process.env.DO_SPACES_ENDPOINT) return null;
    // The build of the previews knows the host and not the bucket: each preview has its own.
    const bucket = process.env.DO_SPACES_BUCKET;
    return new URL(bucket ? `/${bucket}/` : '/', process.env.DO_SPACES_ENDPOINT);
}

/**
 * The storages whose addresses the database of a developer can hold, beside
 * the one that this start uses: the bucket of `nix run .#dev`, whose port
 * changes between starts and checkouts, and the shared storage of the previews
 * (`--preview-db`). Empty outside `next dev`.
 * The form is the one of images.remotePatterns, where no port means any port.
 */
function developmentStoragePatterns() {
    if (process.env.NODE_ENV !== 'development') return [];
    return [
        { protocol: 'http', hostname: 'localhost', pathname: '/opencouncil-dev/**' },
        { protocol: 'https', hostname: 'storage.opencouncil.dev', port: '', pathname: '/**' },
    ];
}

module.exports = { IMAGE_STORAGE_HOSTS, pathStyleBucketUrl, developmentStoragePatterns };
