/**
 * The addresses that next/image accepts in each environment. next/image throws
 * in development for an address outside this list, so a stored logo that the
 * list does not name breaks each page of its city.
 *
 * Jest cannot load the ESM config, so a child Node process loads it with the
 * environment of each mode. Next's own matcher then answers.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { hasRemoteMatch } from 'next/dist/shared/lib/match-remote-pattern';
import type { ImageConfigComplete } from 'next/dist/shared/lib/image-config';

const root = path.resolve(__dirname, '../../..');

type Images = Pick<ImageConfigComplete, 'domains' | 'remotePatterns' | 'dangerouslyAllowLocalIP'>;

function loadImages(environment: Record<string, string>): Images {
    const script = "const { default: config } = await import('./next.config.mjs');"
        + " const resolved = typeof config === 'function' ? await config('test', { defaultConfig: {} }) : await config;"
        + ' console.log(JSON.stringify(resolved.images));';
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: root,
        env: { PATH: process.env.PATH ?? '', SKIP_ENV_VALIDATION: '1', ...environment } as unknown as NodeJS.ProcessEnv,
        encoding: 'utf8',
    });
    if (result.status !== 0) throw new Error(result.stderr);
    return JSON.parse(result.stdout.trim().split('\n').pop() ?? '');
}

const accepts = (images: Images, url: string) => hasRemoteMatch(images.domains, images.remotePatterns, new URL(url));

// What the runner exports for `--storage=local` (flake.nix).
const localStorage = (port: number) => ({
    DO_SPACES_PATH_STYLE: 'true',
    DO_SPACES_ENDPOINT: `http://localhost:${port}`,
    DO_SPACES_BUCKET: 'opencouncil-dev',
});
const spaces = { DO_SPACES_ENDPOINT: 'https://fra1.digitaloceanspaces.com', DO_SPACES_BUCKET: 'townhalls-gr' };

const LOGO = 'city-logos/a.png';
const EARLIER_START = `http://localhost:19123/opencouncil-dev/${LOGO}`;
const PREVIEW = `https://storage.opencouncil.dev/pr-1175/${LOGO}`;
const SPACES = `https://townhalls-gr.fra1.digitaloceanspaces.com/${LOGO}`;

describe('next.config.mjs images', () => {
    describe.each([
        ['with the local storage', localStorage(19999)],
        ['with --storage=env', spaces],
    ])('in development %s', (_name, storage) => {
        let images: Images;
        beforeAll(() => { images = loadImages({ NODE_ENV: 'development', ...storage }); });

        it.each([
            ['the local storage of an earlier start', EARLIER_START],
            ['the local storage on the port of this start', `http://localhost:19999/opencouncil-dev/${LOGO}`],
            ['the shared storage of the previews', PREVIEW],
            ['the storage of production', SPACES],
        ])('accepts %s', (_case, url) => {
            expect(accepts(images, url)).toBe(true);
        });

        it.each([
            ['another path of a local server', 'http://localhost:3000/api/secret'],
            ['a bucket whose name only starts the same', `http://localhost:19123/opencouncil-dev-2/${LOGO}`],
            ['a path that leaves the bucket', 'http://localhost:19123/opencouncil-dev/../api/secret'],
            ['the loopback address by number', `http://127.0.0.1:19123/opencouncil-dev/${LOGO}`],
            ['https on localhost', `https://localhost:19123/opencouncil-dev/${LOGO}`],
            ['another port of the preview host', `https://storage.opencouncil.dev:8443/pr-1175/${LOGO}`],
            ['the preview host over http', `http://storage.opencouncil.dev/pr-1175/${LOGO}`],
            ['a preview app', `https://pr-1175.opencouncil.dev/${LOGO}`],
            ['any other host', `https://example.com/opencouncil-dev/${LOGO}`],
        ])('refuses %s', (_case, url) => {
            expect(accepts(images, url)).toBe(false);
        });
    });

    it('keeps the storage of .env when it is another path-style server', () => {
        const images = loadImages({
            NODE_ENV: 'development', DO_SPACES_PATH_STYLE: 'true', DO_SPACES_ENDPOINT: 'http://localhost:9000', DO_SPACES_BUCKET: 'mine',
        });
        expect(accepts(images, `http://localhost:9000/mine/${LOGO}`)).toBe(true);
        expect(accepts(images, `http://localhost:9001/mine/${LOGO}`)).toBe(false);
    });

    it.each<[string, Record<string, string>]>([
        ['unset', {}],
        ["'false'", { DO_SPACES_PATH_STYLE: 'false' }],
    ])('adds nothing to a production build with DO_SPACES_PATH_STYLE %s', (_case, pathStyle) => {
        const images = loadImages({ NODE_ENV: 'production', ...spaces, ...pathStyle });
        expect(images.remotePatterns).toEqual([]);
        expect(images.dangerouslyAllowLocalIP).toBe(false);
        expect(accepts(images, SPACES)).toBe(true);
    });

    it('accepts only the shared storage in the build of the previews', () => {
        const images = loadImages({
            NODE_ENV: 'production', DO_SPACES_PATH_STYLE: 'true', DO_SPACES_ENDPOINT: 'https://storage.opencouncil.dev',
        });
        expect(images.remotePatterns).toEqual([{ protocol: 'https', hostname: 'storage.opencouncil.dev', port: '', pathname: '/**' }]);
        expect(images.dangerouslyAllowLocalIP).toBe(false);
    });

    it('names the storages that flake.nix sets', () => {
        const flake = fs.readFileSync(path.join(root, 'flake.nix'), 'utf8');
        expect(flake).toContain('export DO_SPACES_ENDPOINT="http://localhost:$storage_port"');
        expect(flake).toContain('export DO_SPACES_BUCKET=opencouncil-dev\n');
        expect(flake).toContain('export DO_SPACES_ENDPOINT=https://storage.opencouncil.dev\n');
    });
});
