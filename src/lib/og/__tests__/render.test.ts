import { createElement } from 'react';

// The body of an ImageResponse renders when it is read, so a failed render rejects there.
const mockRead = jest.fn<Promise<ArrayBuffer>, []>();
jest.mock('next/og', () => ({
    ImageResponse: class {
        headers: Headers;
        constructor(_element: unknown, options: { headers?: Record<string, string> }) {
            this.headers = new Headers({ 'content-type': 'image/png', ...options.headers });
        }
        arrayBuffer() { return mockRead(); }
    },
}));
jest.mock('@/lib/og/serverAssets', () => ({ OG_FONTS: [] }));
jest.mock('@/lib/og/subjectImage', () => ({
    SUBJECT_OG_SIZE: { width: 1200, height: 630 },
    subjectOgElement: jest.fn(async () => ({ element: null, settled: true })),
}));

import SubjectOgImage from '@/app/[locale]/(city)/[cityId]/(meetings)/[meetingId]/subjects/[subjectId]/opengraph-image';
import { getOgConcurrencyStats, tryAcquireOgSlot } from '../concurrency';
import { ogCacheControl, renderImage } from '../render';

const subjectImage = () => SubjectOgImage({
    params: Promise.resolve({ locale: 'el', cityId: 'chania', meetingId: 'm1', subjectId: 's1' }),
});

describe.each([
    ['renderImage', () => renderImage(createElement('div'), { headers: { 'Cache-Control': ogCacheControl(true) } })],
    ['the subject image', subjectImage],
])('%s', (_name, render) => {
    let logged: jest.SpyInstance;

    beforeEach(() => {
        mockRead.mockReset();
        logged = jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterEach(() => jest.restoreAllMocks());

    it('answers with the bytes and the headers of the image', async () => {
        mockRead.mockResolvedValue(new Uint8Array([1, 2, 3]).buffer);
        const response = await render();
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toBe('image/png');
        expect(response.headers.get('cache-control')).toBe(ogCacheControl(true));
        expect((await response.arrayBuffer()).byteLength).toBe(3);
    });

    it('answers 500 that no cache keeps, logs the error and frees the slot when the render fails', async () => {
        const error = new Error('Image size cannot be determined');
        mockRead.mockRejectedValue(error);
        const response = await render();
        expect(response.status).toBe(500);
        expect(response.headers.get('cache-control')).toBe('private, no-store');
        expect(logged).toHaveBeenCalledWith(expect.any(String), error);
        expect(getOgConcurrencyStats().active).toBe(0);
    });

    it('answers 429 and does not render when every slot is taken', async () => {
        const slots = Array.from({ length: getOgConcurrencyStats().max }, () => tryAcquireOgSlot());
        const response = await render();
        slots.forEach(slot => slot?.release());
        expect(response.status).toBe(429);
        expect(mockRead).not.toHaveBeenCalled();
    });
});
