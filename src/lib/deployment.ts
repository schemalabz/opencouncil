/**
 * True under `next dev`. In this module, which imports nothing, so that the
 * proxy's imports can read it without `@/lib/utils`.
 */
export const IS_DEV = process.env.NODE_ENV === 'development';

function deploymentTarget(): string {
    return process.env.DEPLOYMENT_ENV
        ?? (process.env.NODE_ENV === 'development' ? 'development' : 'production');
}

/**
 * Whether this deployment holds its emails in the mailbox (/admin/mailbox)
 * instead of sending them (#1222): everywhere but production. Sign-in emails
 * do not ask; they always go out (src/auth.config.ts). An unrecognized value
 * holds. Without DEPLOYMENT_ENV, only `NODE_ENV=development` holds: a
 * production build sends, on a laptop too.
 */
export function holdsEmails(): boolean {
    return deploymentTarget() !== 'production';
}

// The dev-tooling gate (issue #250): dev tooling is allowed in local dev and on
// previews, never on staging or real production.
//
// Reads process.env directly rather than @/env.mjs so that data-access modules
// (src/lib/db/*) can share this single gate without importing env.mjs, which the
// jest transform cannot parse. DEPLOYMENT_ENV is still declared and validated in
// env.mjs, which the rest of the app imports, so an invalid value is caught at
// startup there; here an unrecognized value simply resolves to the locked
// (production) side. The default mirrors env.mjs: NODE_ENV drives it when
// DEPLOYMENT_ENV is unset.
//
// `devToolsAllowed()` reads the environment on each call, so callers that must
// react to a value set at request/test time use it. `DEV_TOOLS_ALLOWED` captures
// the value at module load for the common case.
export function devToolsAllowed(): boolean {
    const target = deploymentTarget();
    return target === 'development' || target === 'preview';
}

export const DEV_TOOLS_ALLOWED = devToolsAllowed();
