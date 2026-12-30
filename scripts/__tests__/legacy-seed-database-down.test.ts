/** @jest-environment node */
// prisma/seed.ts runs on import, so this runs it as `prisma db seed` does, with
// a database URL that points nowhere.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.join(__dirname, '..', '..');

jest.setTimeout(120_000);

describe('prisma/seed.ts, when the database is down', () => {
    let dir: string;

    beforeAll(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-seed-'));
    });

    afterAll(() => {
        fs.rmSync(dir, { recursive: true });
    });

    it('stops with an error, and does not say that it connected', () => {
        // Usable seed data, so that only the database can stop the script.
        const seedDataPath = path.join(dir, 'seed_data.json');
        fs.writeFileSync(seedDataPath, JSON.stringify({
            metadata: { extractedAt: new Date().toISOString() },
            cities: [],
            meetings: [],
        }));

        const { status, stdout, stderr } = spawnSync(path.join(root, 'node_modules/.bin/tsx'), ['prisma/seed.ts'], {
            cwd: root,
            env: {
                PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
                NODE_ENV: 'test', SKIP_ENV_VALIDATION: '1',
                DATABASE_URL: 'postgresql://nobody@127.0.0.1:1/none',
                DIRECT_URL: 'postgresql://nobody@127.0.0.1:1/none',
                SEED_DATA_PATH: seedDataPath,
                SEED_DATA_URL: 'http://127.0.0.1:1/none',
            },
            encoding: 'utf8',
            timeout: 60_000,
        });

        expect(stderr).toContain('Error during seeding:');
        expect(stdout).toContain('Checking Prisma client connection...');
        expect(stdout).not.toContain('Successfully connected');
        expect(stdout).not.toContain('Using local seed data file');
        expect(status).toBe(1);
    });
});
