import { readFile } from 'fs/promises';
import { join } from 'path';

type ImageType = 'png' | 'jpg' | 'gif' | 'bmp';

export interface FetchedImage {
    data: Buffer;
    type: ImageType;
}

/** Detect image type from magic bytes in the buffer. */
function detectImageType(buf: Buffer): ImageType {
    if (buf[0] === 0x89 && buf[1] === 0x50) return 'png';
    if (buf[0] === 0xFF && buf[1] === 0xD8) return 'jpg';
    if (buf[0] === 0x47 && buf[1] === 0x49) return 'gif';
    if (buf[0] === 0x42 && buf[1] === 0x4D) return 'bmp';
    return 'png'; // fallback
}

/** Read image dimensions from buffer headers (PNG and JPEG). */
function getImageDimensions(buf: Buffer, type: string): { width: number; height: number } | null {
    if (type === 'png' && buf.length >= 24) {
        // PNG: IHDR chunk at offset 16 — width (4 bytes BE), height (4 bytes BE)
        return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (type === 'jpg' && buf.length >= 4) {
        // JPEG: scan for SOF0/SOF2 marker (0xFF 0xC0 or 0xFF 0xC2)
        let i = 2;
        while (i < buf.length - 9) {
            if (buf[i] !== 0xFF) { i++; continue; }
            const marker = buf[i + 1];
            if (marker === 0xC0 || marker === 0xC2) {
                return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
            }
            // Skip to next marker using segment length
            const segLen = buf.readUInt16BE(i + 2);
            i += 2 + segLen;
        }
    }
    return null;
}

/**
 * Scale image to fit within a bounding box (in points) while preserving aspect ratio.
 * Uses native pixel dimensions only to compute the ratio — the output size is
 * determined entirely by maxWidth/maxHeight, so the logo always occupies the
 * intended amount of page real estate regardless of source resolution.
 */
export function scaleImage(buf: Buffer, type: string, maxWidth: number, maxHeight: number): { width: number; height: number } {
    const dims = getImageDimensions(buf, type);
    if (!dims) return { width: maxWidth, height: maxHeight };
    const ratio = dims.width / dims.height;
    // Fit within the bounding box: if wider than tall, width is the constraint; otherwise height
    if (ratio >= maxWidth / maxHeight) {
        return { width: maxWidth, height: Math.round(maxWidth / ratio) };
    }
    return { width: Math.round(maxHeight * ratio), height: maxHeight };
}

/** The image at a URL, or null when the request fails: a document prints without a logo that does not load. */
export async function fetchImage(url: string): Promise<FetchedImage | null> {
    try {
        const response = await fetch(url);
        if (!response.ok) return null;
        const data = Buffer.from(await response.arrayBuffer());
        return { data, type: detectImageType(data) };
    } catch {
        return null;
    }
}

export async function getOpenCouncilLogo(): Promise<Buffer | null> {
    try {
        return await readFile(join(process.cwd(), 'public', 'logo.png'));
    } catch {
        return null;
    }
}
