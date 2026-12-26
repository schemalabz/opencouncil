// Use a Proxy so env values are read from process.env at access time,
// not at module load time. This is critical because ensureTestDb() sets
// DATABASE_URL after modules are imported but before tests run.
const defaults: Record<string, string> = {
    DATABASE_URL: 'postgresql://test:test@localhost:5432/testdb?schema=public',
    DIRECT_URL: 'postgresql://test:test@localhost:5432/testdb?schema=public',
    RESEND_API_KEY: 'test-resend-key',
    NEXTAUTH_SECRET: 'test-nextauth-secret',
    GOOGLE_API_KEY: 'test-google-key',
    DO_SPACES_ENDPOINT: 'https://example.com',
    DO_SPACES_KEY: 'test-key',
    DO_SPACES_SECRET: 'test-secret',
    DO_SPACES_BUCKET: 'test-bucket',
    CDN_URL: 'https://example.com',
    TASK_API_URL: 'https://example.com',
    TASK_API_KEY: 'test-task-key',
    ELASTICSEARCH_URL: 'https://example.com',
    ELASTICSEARCH_API_KEY: 'test-es-key',
    SEED_DATA_URL: 'https://example.com/seed.json',
    SEED_DATA_PATH: './prisma/seed_data.json',
    BIRD_API_KEY: 'test-bird',
    BIRD_WORKSPACE_ID: 'test-workspace',
    BIRD_WHATSAPP_CHANNEL_ID: 'test-channel',
    BIRD_SMS_CHANNEL_ID: 'test-sms',
}

export const env = new Proxy(defaults, {
    get: (target, prop: string) => {
        if (prop === 'DIRECT_URL') {
            return process.env.DIRECT_URL || process.env.DATABASE_URL || target[prop]
        }
        // The schema in src/env.mjs turns this one into a boolean.
        if (prop === 'DO_SPACES_PATH_STYLE') return process.env[prop] === 'true'
        return process.env[prop] || target[prop]
    },
})
