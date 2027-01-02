/** @jest-environment node */

import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers'

/**
 * The uploads against the S3 server that local development and the PR previews
 * run (SeaweedFS). It checks the signature and the access of every file, as
 * Spaces does. The mock in helpers/s3 checks neither.
 */

const BUCKET = 'uploads-test'
const KEY = 'upload-key'
const SECRET = 'upload-secret'
const PDF = Buffer.from('%PDF-1.4 the agenda of a meeting')

let container: StartedTestContainer | undefined
let s3: typeof import('@/lib/s3')
let uploads: typeof import('@/lib/uploads')

beforeAll(async () => {
    container = await new GenericContainer('chrislusf/seaweedfs:4.55')
        .withEnvironment({ AWS_ACCESS_KEY_ID: KEY, AWS_SECRET_ACCESS_KEY: SECRET })
        .withCommand(['server', '-s3', '-dir=/data', '-ip.bind=0.0.0.0'])
        .withExposedPorts(8333)
        .withWaitStrategy(Wait.forHttp('/', 8333).forStatusCodeMatching(status => status === 200 || status === 403))
        .start()
    process.env.DO_SPACES_ENDPOINT = `http://${container.getHost()}:${container.getMappedPort(8333)}`
    process.env.DO_SPACES_PATH_STYLE = 'true'
    process.env.DO_SPACES_BUCKET = BUCKET
    process.env.DO_SPACES_KEY = KEY
    process.env.DO_SPACES_SECRET = SECRET
    // The S3 client reads its settings when its module loads.
    jest.resetModules()
    s3 = await import('@/lib/s3')
    uploads = await import('@/lib/uploads')
    const { CreateBucketCommand } = await import('@aws-sdk/client-s3')
    // The S3 port answers a moment before the server can store.
    for (let attempt = 1; ; attempt++) {
        try {
            await s3.s3Client.send(new CreateBucketCommand({ Bucket: BUCKET }))
            break
        } catch (error) {
            if (attempt === 20) throw error
            await new Promise(resolve => setTimeout(resolve, 500))
        }
    }
}, 180_000)

afterAll(async () => {
    for (const name of ['ENDPOINT', 'PATH_STYLE', 'BUCKET', 'KEY', 'SECRET']) delete process.env[`DO_SPACES_${name}`]
    delete process.env.NEXTAUTH_URL
    await container?.stop()
})

const start = (kind: 'agenda' | 'municipalMinutes') =>
    uploads.startUpload({ cityId: 'chania', councilMeetingId: 'nov5_2026', kind }, 'pdf', PDF.length)

async function put(url: string, headers: Record<string, string>, body: Buffer = PDF): Promise<number> {
    return (await fetch(url, { method: 'PUT', headers, body: new Uint8Array(body) })).status
}

describe('an upload with the URLs that startUpload signs', () => {
    it('makes an agenda that everyone can open', async () => {
        const plan = await start('agenda')
        expect(await put(plan.parts[0].uploadUrl, plan.headers)).toBe(200)

        const file = await fetch(plan.publicUrl, { headers: { Origin: 'https://pr-1.opencouncil.dev' } })
        expect(file.status).toBe(200)
        // The pages read some files with a fetch, as the highlight download does.
        expect(file.headers.get('access-control-allow-origin')).toBe('https://pr-1.opencouncil.dev')
        expect(file.headers.get('content-type')).toBe('application/pdf')
        expect(Buffer.from(await file.arrayBuffer())).toEqual(PDF)
        expect(s3.bucketKeyOf(plan.publicUrl)).toBe(plan.key)
    })

    it("keeps the municipality's own minutes closed, except through a signed URL", async () => {
        const plan = await start('municipalMinutes')
        expect(await put(plan.parts[0].uploadUrl, plan.headers)).toBe(200)

        expect((await fetch(plan.publicUrl)).status).toBe(403)
        expect((await fetch(await s3.presignGet(plan.key, 60))).status).toBe(200)
    })

    it('refuses a file of another size, and a public file without its access header', async () => {
        const plan = await start('agenda')
        const { 'x-amz-acl': _acl, ...withoutAcl } = plan.headers
        expect(await put(plan.parts[0].uploadUrl, plan.headers, Buffer.concat([PDF, PDF]))).toBe(403)
        expect(await put(plan.parts[0].uploadUrl, withoutAcl)).toBe(403)
        expect(await s3.objectSize(plan.key)).toBeNull()
    })

    it('lets a browser on another origin send the file', async () => {
        const plan = await start('agenda')
        const preflight = await fetch(plan.parts[0].uploadUrl, {
            method: 'OPTIONS',
            headers: { Origin: 'https://pr-1.opencouncil.dev', 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'content-type,x-amz-acl' },
        })
        expect(preflight.status).toBe(200)
        // The browser sends the file only when the answer allows the origin, the method and the headers.
        expect(preflight.headers.get('access-control-allow-origin')).toBe('https://pr-1.opencouncil.dev')
        expect(preflight.headers.get('access-control-allow-methods')).toContain('PUT')
        expect(preflight.headers.get('access-control-allow-headers')).toContain('x-amz-acl')
    })
})

it('joins the parts of a big file into one public file', async () => {
    const parts = [Buffer.alloc(5 * 1024 * 1024, 'a'), Buffer.from('the end')]
    const key = s3.objectKey('uploads', ['chania', 'recording'], 'mp4')
    const uploadId = await s3.startMultipartUpload(key, 'video/mp4')
    for (const [index, part] of parts.entries()) {
        expect(await put(await s3.presignPart(key, uploadId, index + 1, part.length, 300), {}, part)).toBe(200)
    }
    await s3.completeMultipartUpload(key, uploadId, await s3.listUploadedParts(key, uploadId))

    const file = await fetch(s3.constructPublicUrl(BUCKET, key))
    expect(file.status).toBe(200)
    expect((await file.arrayBuffer()).byteLength).toBe(parts[0].length + parts[1].length)
})

it('stores a logo at an address that the site draws, also when the caller asks for the CDN', async () => {
    const { isStoredImageUrl } = await import('@/lib/utils/storedImageUrl')
    const { url, key } = await s3.uploadFile(new File([new Uint8Array(PDF)], 'logo.png', { type: 'image/png' }), { prefix: 'city-logos', useCdn: true })
    expect((await fetch(url)).status).toBe(200)
    expect(isStoredImageUrl(url)).toBe(true)
    expect(isStoredImageUrl(url.replace(BUCKET, 'other-bucket'))).toBe(false)

    await s3.deleteFile(BUCKET, key)
    expect(await s3.objectSize(key)).toBeNull()
})

it('keeps a held email and its attachment closed, and deletes both after their time', async () => {
    process.env.NEXTAUTH_URL = 'https://pr-1.opencouncil.dev'
    const mailbox = await import('@/lib/email/heldEmails')
    const id = await mailbox.holdEmail({
        from: 'operations', to: 'clerk@example.org', subject: 'Minutes', html: '<p>Hello</p>',
        attachments: [{ filename: 'minutes.pdf', content: PDF, contentType: 'application/pdf' }],
    })
    expect((await mailbox.listHeldEmails()).emails.map(email => email.id)).toEqual([id])
    expect((await mailbox.getHeldAttachment(id, 0))?.bytes).toEqual(PDF)

    const keys = await s3.listObjectKeys(BUCKET, 'held-emails/')
    expect(keys).toHaveLength(2)
    for (const key of keys) expect((await fetch(s3.constructPublicUrl(BUCKET, key))).status).toBe(403)

    expect(await mailbox.deleteExpiredHeldEmails(new Date(Date.now() + 8 * 24 * 60 * 60 * 1000))).toBe(2)
    expect(await s3.listObjectKeys(BUCKET, 'held-emails/')).toEqual([])
})
