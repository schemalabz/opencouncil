/**
 * The rules in src/env.mjs, loaded as the app loads it. Jest
 * cannot load the ESM-only @t3-oss/env-nextjs, and every other test mocks
 * env.mjs, so this imports it in a child Node process, as next.config.mjs does.
 */
jest.mock('@/env.mjs', () => ({ env: {} }));

import { spawnSync } from 'child_process';
import path from 'path';
import { ALERT_WEBHOOKS } from '@/lib/discord-core';

const root = path.resolve(__dirname, '../..');

// Every required variable except the storage pair. Fake values only.
const required: Record<string, string> = {
    DATABASE_URL: 'postgres://x@localhost/db',
    DIRECT_URL: 'postgres://x@localhost/db',
    RESEND_API_KEY: 'r',
    NEXTAUTH_SECRET: 's',
    NEXTAUTH_URL: 'http://localhost:3000',
    ANTHROPIC_API_KEY: 'a',
    GOOGLE_API_KEY: 'g',
    DO_SPACES_ENDPOINT: 'https://fra1.digitaloceanspaces.com',
    DO_SPACES_BUCKET: 'bucket',
    CDN_URL: 'https://cdn.example',
    TASK_API_URL: 'https://tasks.example',
    TASK_API_KEY: 't',
    ELASTICSEARCH_URL: 'https://es.example',
    ELASTICSEARCH_API_KEY: 'e',
    NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN: 'm',
};

/**
 * Loads src/env.mjs with exactly these variables and prints the values that the tests read, `read` as `variables`;
 * `client` loads it as the browser bundle would.
 */
function loadEnv(extra: Record<string, string>, { client = false, read = [] }: { client?: boolean; read?: string[] } = {}) {
    const script = `${client ? 'globalThis.window = {};' : ''} const { env } = await import('./src/env.mjs');`
        + ` ${client ? '' : 'console.log(JSON.stringify({ fallback: env.SUBJECT_IMAGES_FALLBACK_PREFIX ?? null, pathStyle: env.DO_SPACES_PATH_STYLE,'
            + ` variables: Object.fromEntries(${JSON.stringify(read)}.map((name) => [name, env[name]])) }));`}`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: root,
        // NODE_ENV as `next start` sets it; each case names its DEPLOYMENT_ENV.
        env: { PATH: process.env.PATH ?? '', NODE_ENV: 'production', ...required, ...extra },
        encoding: 'utf8',
    });
    const values: { fallback?: string | null; pathStyle?: unknown; variables?: Record<string, unknown> } = result.status === 0 && !client ? JSON.parse(result.stdout.trim().split('\n').pop() ?? '{}') : {};
    return { ok: result.status === 0, stderr: result.stderr, ...values };
}

const keys = { DO_SPACES_KEY: 'k', DO_SPACES_SECRET: 's' };

describe('src/env.mjs: storage keys and the subject image fallback', () => {
    it('starts production with its keys and no fallback', () => {
        expect(loadEnv({ DEPLOYMENT_ENV: 'production', ...keys })).toMatchObject({ ok: true, fallback: null });
    });

    it("gives every other deployment production's folder, keys or not", () => {
        expect(loadEnv({ DEPLOYMENT_ENV: 'staging', ...keys })).toMatchObject({ ok: true, fallback: 'subject-images/prod/8bit' });
        expect(loadEnv({ DEPLOYMENT_ENV: 'development', DO_SPACES_KEY: '', DO_SPACES_SECRET: '', SUBJECT_IMAGES_FALLBACK_PREFIX: '' }))
            .toMatchObject({ ok: true, fallback: 'subject-images/prod/8bit' });
    });

    it('refuses a fallback in production', () => {
        const { ok, stderr } = loadEnv({ DEPLOYMENT_ENV: 'production', ...keys, SUBJECT_IMAGES_FALLBACK_PREFIX: 'subject-images/prod/8bit' });
        expect(ok).toBe(false);
        expect(stderr).toContain('SUBJECT_IMAGES_FALLBACK_PREFIX: Must be unset in production');
    });

    it('refuses production without keys', () => {
        const { ok, stderr } = loadEnv({ DEPLOYMENT_ENV: 'production' });
        expect(ok).toBe(false);
        expect(stderr).toContain('DO_SPACES_KEY: Required unless SUBJECT_IMAGES_FALLBACK_PREFIX is set');
    });

    it('refuses half a pair', () => {
        const { ok, stderr } = loadEnv({ DEPLOYMENT_ENV: 'staging', DO_SPACES_KEY: 'k' });
        expect(ok).toBe(false);
        expect(stderr).toContain('DO_SPACES_SECRET: Set DO_SPACES_KEY and DO_SPACES_SECRET together, or neither');
    });

    // The browser bundle sees no server variables: the rule must not run there.
    it('does not apply the rule in the browser bundle', () => {
        expect(loadEnv({ DEPLOYMENT_ENV: 'production' }, { client: true }).ok).toBe(true);
    });
});

describe('src/env.mjs: DO_SPACES_PATH_STYLE', () => {
    // The preview server starts the app with SKIP_ENV_VALIDATION=1, and the
    // storage client accepts only a boolean.
    describe.each<[string, Record<string, string>]>([
        ['with the validation', {}],
        ['with SKIP_ENV_VALIDATION=1', { SKIP_ENV_VALIDATION: '1' }],
    ])('%s', (_mode, flag) => {
        it.each<[string, boolean, Record<string, string>]>([
            ['unset', false, {}],
            ['empty', false, { DO_SPACES_PATH_STYLE: '' }],
            ["'false'", false, { DO_SPACES_PATH_STYLE: 'false' }],
            ["'true'", true, { DO_SPACES_PATH_STYLE: 'true' }],
        ])('reads %s as %s', (_case, pathStyle, extra) => {
            expect(loadEnv({ DEPLOYMENT_ENV: 'staging', ...keys, ...flag, ...extra })).toMatchObject({ ok: true, pathStyle });
        });
    });

    it('refuses any other value', () => {
        const { ok, stderr } = loadEnv({ DEPLOYMENT_ENV: 'staging', ...keys, DO_SPACES_PATH_STYLE: '1' });
        expect(ok).toBe(false);
        expect(stderr).toContain("DO_SPACES_PATH_STYLE: Must be 'true' or 'false'");
    });
});

describe('src/env.mjs: the webhooks of the admin alerts', () => {
    // A variable that env.mjs drops or mixes up is silent in production: its
    // alerts go to another channel. The list decides which variables count.
    const names = ['DISCORD_WEBHOOK_URL', ...Object.values(ALERT_WEBHOOKS)];
    const webhooks = Object.fromEntries(names.map((name) => [name, `https://discord.test/${name}`]));

    it('gives each variable its own value', () => {
        expect(loadEnv({ DEPLOYMENT_ENV: 'production', ...keys, ...webhooks }, { read: names })).toMatchObject({ ok: true, variables: webhooks });
    });
});
