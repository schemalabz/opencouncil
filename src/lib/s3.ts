import {
    S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand, ListObjectsV2Command, ObjectCannedACL,
    CreateMultipartUploadCommand, UploadPartCommand, ListPartsCommand, CompleteMultipartUploadCommand,
} from '@aws-sdk/client-s3'
import { Upload } from '@aws-sdk/lib-storage'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { env } from '@/env.mjs'
import { isS3NotFound } from '@opencouncil/subject-images/store'

/** The storage key pair, or null where the deployment has none (see crossVariableIssue in src/env.mjs). */
function storageCredentials() {
    return env.DO_SPACES_KEY && env.DO_SPACES_SECRET
        ? { accessKeyId: env.DO_SPACES_KEY, secretAccessKey: env.DO_SPACES_SECRET }
        : null
}

/** Whether this deployment can write to the bucket. Contributors get no key. */
export function isStorageConfigured(): boolean {
    return storageCredentials() !== null
}

// Global S3 client instance. Without a key, its credentials provider throws,
// so every request and every presigned URL fails at once and the server log
// names the keys, instead of a 403 from Spaces later (or, for a browser
// upload, a CORS error). A provider also keeps the SDK from searching its
// default chain (~/.aws, the instance metadata endpoint).
export const s3Client = new S3Client({
    endpoint: env.DO_SPACES_ENDPOINT,
    region: 'fra-1',
    forcePathStyle: env.DO_SPACES_PATH_STYLE,
    // By default the SDK signs the checksum of an empty body into a presigned
    // PUT. Spaces ignores it; a strict S3 server refuses the file.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    credentials: storageCredentials() ?? (async () => { throw new Error('Storage needs DO_SPACES_KEY and DO_SPACES_SECRET') }),
})

// Upload configuration types
export interface UploadOptions {
    bucket?: string
    prefix?: string
    acl?: ObjectCannedACL
    contentType?: string
    useCdn?: boolean
}

export interface UploadResult {
    url: string
    key: string
    filename: string
}
// Utility functions
export function extractFileExtension(filename: string): string {
    return filename.split('.').pop() || 'bin'
}

/** A key part keeps letters, digits, `_` and `-`: a part can be free text, and a `/` would move the file. */
const keyPart = (part: string) => part.replace(/[^A-Za-z0-9_-]+/g, '-')

/**
 * The key of every file that we store: `{prefix}/{part}_{part}_{random}.{ext}`,
 * or `{prefix}/{uuid}.{ext}` without parts. The parts keep the file
 * recognizable in the bucket. The random part makes each key new, so a file
 * never replaces another one and needs no lookup first. It also keeps the
 * task server, which caches a download by its file name, from reading an
 * older file under the same name.
 */
export function objectKey(prefix: string, parts: string[], extension: string): string {
    const name = parts.length > 0 ? `${objectKeyPrefix(prefix, parts)}${crypto.randomUUID().slice(0, 8)}` : `${prefix}/${crypto.randomUUID()}`
    return `${name}.${keyPart(extension).toLowerCase() || 'bin'}`
}

/** The start of every key that objectKey makes from these parts: all but the random part and the extension. */
export function objectKeyPrefix(prefix: string, parts: string[]): string {
    return `${prefix}/${parts.map(keyPart).join('_')}_`
}

export function constructPublicUrl(bucket: string, key: string, useCdn: boolean = false): string {
    if (env.DO_SPACES_PATH_STYLE) {
        return `${env.DO_SPACES_ENDPOINT}/${bucket}/${key}`
    }
    if (useCdn) {
        return `${env.CDN_URL}/${key}`
    }
    const endpoint = env.DO_SPACES_ENDPOINT?.replace('https://', '')
    return `https://${bucket}.${endpoint}/${key}`
}

// Main upload function
export async function uploadFile(
    file: File,
    options: UploadOptions = {}
): Promise<UploadResult> {
    const {
        bucket = env.DO_SPACES_BUCKET,
        prefix = 'uploads',
        acl = 'public-read' as ObjectCannedACL,
        contentType = file.type,
        useCdn = false
    } = options

    const key = objectKey(prefix, [], extractFileExtension(file.name))

    const upload = new Upload({
        client: s3Client,
        params: {
            Bucket: bucket,
            Key: key,
            Body: Buffer.from(await file.arrayBuffer()),
            ACL: acl,
            ContentType: contentType,
        },
    })

    await upload.done()
    const url = constructPublicUrl(bucket, key, useCdn)

    return {
        url,
        key,
        filename: key.slice(key.lastIndexOf('/') + 1)
    }
}

/** Stores a file that only the app can read, under exactly this key. */
export async function putPrivateObject(key: string, body: Buffer | string, contentType: string): Promise<void> {
    await s3Client.send(new PutObjectCommand({
        Bucket: env.DO_SPACES_BUCKET, Key: key, Body: body, ContentType: contentType, ACL: 'private',
    }))
}

/** The content of a stored file, or null when the bucket has no file under the key. */
export async function readObject(key: string): Promise<Buffer | null> {
    try {
        const object = await s3Client.send(new GetObjectCommand({ Bucket: env.DO_SPACES_BUCKET, Key: key }))
        return object.Body ? Buffer.from(await object.Body.transformToByteArray()) : Buffer.alloc(0)
    } catch (error) {
        if (isS3NotFound(error)) return null
        throw error
    }
}

/** The size of a stored file, or null when the bucket has no file under the key. */
export async function objectSize(key: string): Promise<number | null> {
    try {
        const head = await s3Client.send(new HeadObjectCommand({ Bucket: env.DO_SPACES_BUCKET, Key: key }))
        return head.ContentLength ?? 0
    } catch (error) {
        if (isS3NotFound(error)) return null
        throw error
    }
}

/** Every key under `prefix` in `bucket`, across all pages of the listing. */
export async function listObjectKeys(bucket: string, prefix: string): Promise<string[]> {
    const keys: string[] = []
    let token: string | undefined
    do {
        const page = await s3Client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }))
        for (const object of page.Contents ?? []) {
            if (object.Key) keys.push(object.Key)
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined
    } while (token)
    return keys
}

// Delete file
export async function deleteFile(bucket: string, key: string): Promise<void> {
    await s3Client.send(new DeleteObjectCommand({
        Bucket: bucket,
        Key: key,
    }))
}

// --- Direct uploads -------------------------------------------------------
//
// A client with no keys of ours sends a file straight to the bucket, with
// URLs that we sign. One PUT carries at most 5 GB; a bigger file goes up in
// parts (a multipart upload), each part with its own URL.

/**
 * A signed PUT of a whole file of exactly `sizeBytes`: the length is a signed
 * header, so the bucket refuses a PUT of any other size. The ACL of a public
 * file is a signed header too: the PUT must send `x-amz-acl: public-read`, or
 * the bucket refuses it. (In the query string, Spaces ignores an ACL.)
 */
export async function presignPut(
    key: string, contentType: string, sizeBytes: number, expiresIn: number, { publicRead = true }: { publicRead?: boolean } = {},
): Promise<string> {
    const command = new PutObjectCommand({
        Bucket: env.DO_SPACES_BUCKET,
        Key: key,
        ContentType: contentType,
        ContentLength: sizeBytes,
        ...(publicRead ? { ACL: 'public-read' } : {}),
    })
    return getSignedUrl(s3Client, command, { expiresIn, unhoistableHeaders: new Set(['x-amz-acl']) })
}

/**
 * Opens a multipart upload and returns its id. The file carries its ACL and
 * its content type from the start, so the parts need no headers.
 */
export async function startMultipartUpload(
    key: string, contentType: string, { publicRead = true }: { publicRead?: boolean } = {},
): Promise<string> {
    const { UploadId } = await s3Client.send(new CreateMultipartUploadCommand({
        Bucket: env.DO_SPACES_BUCKET,
        Key: key,
        ContentType: contentType,
        ...(publicRead ? { ACL: 'public-read' } : {}),
    }))
    if (!UploadId) throw new Error(`The bucket opened no multipart upload for ${key}`)
    return UploadId
}

/** The key of a file in our bucket, read from its URL as constructPublicUrl builds it; null for any other URL. */
export function bucketKeyOf(url: string): string | null {
    const bucketUrl = new URL(constructPublicUrl(env.DO_SPACES_BUCKET, ''))
    let parsed: URL
    try {
        parsed = new URL(url)
    } catch {
        return null
    }
    const inBucket = parsed.origin === bucketUrl.origin && parsed.pathname.startsWith(bucketUrl.pathname)
    const key = parsed.pathname.slice(bucketUrl.pathname.length)
    if (!inBucket || !key) return null
    return decodeURIComponent(key)
}

/**
 * A signed GET of a file in our bucket. It reads a private file too, so the
 * caller must first check that whoever can see the URL may read the file.
 */
export async function presignGet(key: string, expiresIn: number): Promise<string> {
    return getSignedUrl(s3Client, new GetObjectCommand({ Bucket: env.DO_SPACES_BUCKET, Key: key }), { expiresIn })
}

/** A signed PUT of one part of a multipart upload, of exactly `sizeBytes`, as presignPut. */
export async function presignPart(
    key: string, uploadId: string, partNumber: number, sizeBytes: number, expiresIn: number,
): Promise<string> {
    const command = new UploadPartCommand({
        Bucket: env.DO_SPACES_BUCKET,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
        ContentLength: sizeBytes,
    })
    return getSignedUrl(s3Client, command, { expiresIn })
}

export interface UploadedPart {
    partNumber: number
    size: number
    etag: string
}

/** The parts that the bucket holds for a multipart upload, by part number. */
export async function listUploadedParts(key: string, uploadId: string): Promise<UploadedPart[]> {
    const parts: UploadedPart[] = []
    let marker: string | undefined
    do {
        const page = await s3Client.send(new ListPartsCommand({
            Bucket: env.DO_SPACES_BUCKET,
            Key: key,
            UploadId: uploadId,
            PartNumberMarker: marker,
        }))
        for (const part of page.Parts ?? []) {
            if (part.PartNumber && part.ETag) {
                parts.push({ partNumber: part.PartNumber, size: part.Size ?? 0, etag: part.ETag })
            }
        }
        marker = page.IsTruncated ? page.NextPartNumberMarker : undefined
    } while (marker)
    return parts.sort((a, b) => a.partNumber - b.partNumber)
}

/** Joins the parts into one file, under the key of the upload. */
export async function completeMultipartUpload(key: string, uploadId: string, parts: UploadedPart[]): Promise<void> {
    await s3Client.send(new CompleteMultipartUploadCommand({
        Bucket: env.DO_SPACES_BUCKET,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: { Parts: parts.map(part => ({ PartNumber: part.partNumber, ETag: part.etag })) },
    }))
}
