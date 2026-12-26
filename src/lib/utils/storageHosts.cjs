// Plain CommonJS: next.config.mjs imports it, and so does the app.

/**
 * The hosts that serve the images we store. next/image loads only these
 * (next.config.mjs), the OG renderer fetches only these (og/remoteImage.ts),
 * and an image from any other host is copied into storage before its URL is
 * saved (storedImages.ts). data.opencouncil.gr is the CDN in front of the
 * bucket, which serves the subject illustrations.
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

module.exports = { IMAGE_STORAGE_HOSTS, pathStyleBucketUrl };
