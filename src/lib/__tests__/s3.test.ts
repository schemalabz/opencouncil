const mockEnv: { DO_SPACES_ENDPOINT: string; DO_SPACES_KEY?: string; DO_SPACES_SECRET?: string; DO_SPACES_BUCKET: string; DO_SPACES_PATH_STYLE?: boolean; CDN_URL?: string } = {
    DO_SPACES_ENDPOINT: 'https://fra1.digitaloceanspaces.com',
    DO_SPACES_KEY: 'key',
    DO_SPACES_SECRET: 'secret',
    DO_SPACES_BUCKET: 'bucket',
};
// A getter: the import below runs before mockEnv is initialised.
jest.mock('@/env.mjs', () => ({ get env() { return mockEnv; } }));

import { bucketKeyOf, constructPublicUrl, extractFileExtension, objectKey, objectKeyPrefix, presignGet, presignPart, presignPut } from '../s3';

const UUID_V4 = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';

describe('objectKey', () => {
    it('starts every key of the same parts with objectKeyPrefix', () => {
        const prefix = objectKeyPrefix('uploads', ['chania', '../other', 'agenda']);
        expect(prefix).toBe('uploads/chania_-other_agenda_');
        expect(objectKey('uploads', ['chania', '../other', 'agenda'], 'pdf').startsWith(prefix)).toBe(true);
    });

    it('joins the parts and adds a random part', () => {
        expect(objectKey('uploads', ['chania', 'nov5_2026', 'agenda'], 'pdf')).toMatch(/^uploads\/chania_nov5_2026_agenda_[0-9a-f]{8}\.pdf$/);
    });

    it('names the file with a v4 UUID when there are no parts, and lowers the extension', () => {
        expect(objectKey('party-logos', [], 'PNG')).toMatch(new RegExp(`^party-logos/${UUID_V4}\\.png$`));
    });

    it('keeps a free-text part from moving the file to another folder', () => {
        expect(objectKey('uploads', ['chania', '../other/city', 'agenda'], 'pdf')).toMatch(/^uploads\/chania_-other-city_agenda_[0-9a-f]{8}\.pdf$/);
    });

    it('gives a different key on each call', () => {
        const keys = new Set(Array.from({ length: 50 }, () => objectKey('uploads', ['chania', 'agenda'], 'pdf')));
        expect(keys.size).toBe(50);
    });
});

describe('extractFileExtension', () => {
    it('falls back to bin when the name ends with a dot', () => {
        expect(extractFileExtension('file.')).toBe('bin');
    });
});

describe('signed URLs', () => {
    it('signs a whole-file PUT with the public ACL and the length of the file', async () => {
        const url = new URL(await presignPut('uploads/a.pdf', 'application/pdf', 1000, 300));
        expect(url.host).toBe('bucket.fra1.digitaloceanspaces.com');
        expect(url.pathname).toBe('/uploads/a.pdf');
        expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;host;x-amz-acl');
        expect(url.searchParams.get('x-amz-acl')).toBeNull();
        expect([...url.searchParams.keys()].filter(name => name.includes('checksum'))).toEqual([]);
        expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    });

    it('signs a private PUT without an ACL', async () => {
        const url = new URL(await presignPut('uploads/a.pdf', 'application/pdf', 1000, 300, { publicRead: false }));
        expect(url.searchParams.get('x-amz-acl')).toBeNull();
        expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;host');
    });

    it('signs a GET of a file in our bucket', async () => {
        const url = new URL(await presignGet('uploads/a_minutes_0a1b2c3d.pdf', 86400));
        expect(url.host).toBe('bucket.fra1.digitaloceanspaces.com');
        expect(url.pathname).toBe('/uploads/a_minutes_0a1b2c3d.pdf');
        expect(url.searchParams.get('X-Amz-Expires')).toBe('86400');
        expect(url.searchParams.get('X-Amz-Signature')).toBeTruthy();
    });

    it('reads a key only from a URL of our bucket', () => {
        expect(bucketKeyOf('https://bucket.fra1.digitaloceanspaces.com/uploads/a.pdf')).toBe('uploads/a.pdf');
        expect(bucketKeyOf('https://other.fra1.digitaloceanspaces.com/uploads/a.pdf')).toBeNull();
        expect(bucketKeyOf('https://bucket.fra1.digitaloceanspaces.com/')).toBeNull();
        expect(bucketKeyOf('not a url')).toBeNull();
    });

    it('signs one part of a multipart upload, with the length of the part', async () => {
        const url = new URL(await presignPart('uploads/a.mp4', 'upload-1', 3, 1024, 43200));
        expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;host');
        expect(url.searchParams.get('uploadId')).toBe('upload-1');
        expect(url.searchParams.get('partNumber')).toBe('3');
        expect(url.searchParams.get('X-Amz-Expires')).toBe('43200');
    });
});

describe('without storage keys', () => {
    // A presigned URL is signed locally: without this check it would be signed
    // with empty credentials and fail later, at the browser, as a CORS error.
    it('fails at once and names the missing keys', async () => {
        try {
            mockEnv.DO_SPACES_KEY = undefined;
            mockEnv.DO_SPACES_SECRET = undefined;
            let keyless: typeof import('../s3') | undefined;
            // The client reads the keys when the module loads.
            jest.isolateModules(() => { keyless = require('../s3'); });
            await expect(keyless!.presignPut('uploads/a.pdf', 'application/pdf', 1000, 300))
                .rejects.toThrow('Storage needs DO_SPACES_KEY and DO_SPACES_SECRET');
        } finally {
            mockEnv.DO_SPACES_KEY = 'key';
            mockEnv.DO_SPACES_SECRET = 'secret';
        }
    });
});

describe('the address of a file', () => {
    afterEach(() => {
        mockEnv.DO_SPACES_ENDPOINT = 'https://fra1.digitaloceanspaces.com';
        delete mockEnv.DO_SPACES_PATH_STYLE;
    });

    it('has the bucket in the host on Spaces, or is on the CDN', () => {
        mockEnv.CDN_URL = 'https://data.opencouncil.gr';
        expect(constructPublicUrl('bucket', 'uploads/a.pdf')).toBe('https://bucket.fra1.digitaloceanspaces.com/uploads/a.pdf');
        expect(constructPublicUrl('bucket', 'uploads/a.pdf', true)).toBe('https://data.opencouncil.gr/uploads/a.pdf');
    });

    it('has the bucket in the path on a path-style storage, which has no CDN', () => {
        mockEnv.DO_SPACES_ENDPOINT = 'http://localhost:9000';
        mockEnv.DO_SPACES_PATH_STYLE = true;
        const url = 'http://localhost:9000/bucket/uploads/a.pdf';
        expect(constructPublicUrl('bucket', 'uploads/a.pdf')).toBe(url);
        expect(constructPublicUrl('bucket', 'uploads/a.pdf', true)).toBe(url);
        expect(bucketKeyOf(url)).toBe('uploads/a.pdf');
        expect(bucketKeyOf('http://localhost:9000/bucket-2/uploads/a.pdf')).toBeNull();
        expect(bucketKeyOf('http://localhost:9000/bucket/')).toBeNull();
    });
});
