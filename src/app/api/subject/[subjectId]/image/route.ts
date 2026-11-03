import { NextRequest, NextResponse, after } from 'next/server';
import * as z from 'zod';
import { UnreadableImageError, isSubjectImageId } from '@opencouncil/subject-images';
import { subjectIsPublic } from '@/lib/db/subject';
import { getCurrentUser, hasRight, isUserAuthorizedToEdit } from '@/lib/auth';
import { handleApiError, notAuthorizedError } from '@/lib/api/errors';
import { parseFormData, readFormData } from '@/lib/api/form-data-parser';
import { imageFile } from '@/lib/zod-schemas/primitives';
import { isStorageConfigured } from '@/lib/s3';
import {
    generateImageForSubject,
    generateImageForSubjectInBackground,
    generationOffReason,
    isSubjectImageGenerationEnabled,
    reportLookupFailure,
    resolveSubjectImage,
    storeSubjectImage,
} from '@/lib/subjectImages';

/**
 * A subject's illustration.
 *
 * GET redirects to the stored image, or answers 404 and asks for the image in
 * the background, so old subjects get theirs as people look at them. The
 * <img> that got the 404 hides itself and leaves the topic placeholder the
 * browser drew under it. The redirect is cacheable for a few minutes: Cloudflare
 * then absorbs the repeat loads a landing page of cards makes, and the ETag in
 * the target URL keeps a replaced image from ever being served stale. Admins
 * bust the browser copy with a query parameter after they change an image.
 */

const REDIRECT_CACHE = 'public, max-age=300, s-maxage=300';
const MISS_CACHE = 'public, max-age=60, s-maxage=60';

type RouteContext = { params: Promise<{ subjectId: string }> };

// The declared type is whatever the client set. storeSubjectImage reads the
// real one from the bytes, so the schema checks the size only.
const subjectImageUploadSchema = z.object({ file: imageFile() });

/** The id names an object in the bucket before it is looked up, so it is checked before anything else. */
function invalidId(subjectId: string) {
    return isSubjectImageId(subjectId) ? null : NextResponse.json({ error: 'Invalid subject id' }, { status: 400 });
}

export async function GET(_request: NextRequest, context: RouteContext) {
    const { subjectId } = await context.params;
    const invalid = invalidId(subjectId);
    if (invalid) return invalid;

    // A bucket or a fallback that cannot be reached (bad credentials, an
    // outage) must not break every card on the page: answer as a miss, and do
    // not queue a generation that would fail at the same store.
    let lookupFailed = false;
    let resolved = null;
    try {
        resolved = await resolveSubjectImage(subjectId);
    } catch (error) {
        lookupFailed = true;
        await reportLookupFailure(subjectId, error);
    }
    if (resolved) {
        return NextResponse.redirect(resolved.url, { status: 302, headers: { 'Cache-Control': REDIRECT_CACHE } });
    }

    // A generation is billed and its object is public, so only a subject the
    // requester may see asks for one: a released meeting of a public city, or
    // any subject for who reads the drafts of that meeting.
    const visible = await subjectIsPublic(subjectId);
    if (visible === null) {
        return NextResponse.json({ error: 'Subject not found' }, { status: 404 });
    }
    if (!visible.public && !(await hasRight('drafts.read', { cityId: visible.cityId, councilMeetingId: visible.councilMeetingId }))) {
        return NextResponse.json({ error: 'Subject not found' }, { status: 404 });
    }

    if (!lookupFailed && isSubjectImageGenerationEnabled()) {
        after(() => generateImageForSubjectInBackground(subjectId));
    }

    return NextResponse.json({ error: 'No image yet' }, { status: 404, headers: { 'Cache-Control': MISS_CACHE } });
}

export async function POST(request: NextRequest, context: RouteContext) {
    const { subjectId } = await context.params;
    const invalid = invalidId(subjectId);
    if (invalid) return invalid;
    // Either branch writes a permanent, public object under this id, so an
    // admin of the city of the subject asks for it.
    const subject = await subjectIsPublic(subjectId);
    if (!subject) {
        return NextResponse.json({ error: 'Subject not found' }, { status: 404 });
    }
    if (!(await isUserAuthorizedToEdit({ cityId: subject.cityId }))) {
        return handleApiError(notAuthorizedError(Boolean(await getCurrentUser())));
    }
    const contentType = request.headers.get('content-type') ?? '';

    if (contentType.includes('multipart/form-data')) {
        if (!isStorageConfigured()) {
            return NextResponse.json({ error: 'Image storage is not configured (DO_SPACES_KEY, DO_SPACES_SECRET)' }, { status: 503 });
        }
        let file: File;
        try {
            ({ file } = parseFormData(await readFormData(request), subjectImageUploadSchema));
        } catch (error) {
            return handleApiError(error, 'Failed to read the upload');
        }
        try {
            await storeSubjectImage(subjectId, Buffer.from(await file.arrayBuffer()));
        } catch (error) {
            if (error instanceof UnreadableImageError) {
                return NextResponse.json({ error: error.message }, { status: 400 });
            }
            return handleApiError(error, 'Image upload failed');
        }
        return NextResponse.json({ ok: true, mode: 'upload' });
    }

    const body = await request.json().catch(() => ({}));
    if (body?.mode !== 'generate') {
        return NextResponse.json({ error: 'Expected { mode: "generate" } or a multipart file upload' }, { status: 400 });
    }
    const generationOff = generationOffReason();
    if (generationOff) {
        return NextResponse.json({ error: `Image generation is off: ${generationOff}` }, { status: 503 });
    }

    try {
        const outcome = await generateImageForSubject(subjectId, { force: true });
        // A forced run only ever reports 'generated' or throws; anything else
        // means nothing was drawn, and the admin must not be told otherwise.
        if (outcome !== 'generated') {
            return NextResponse.json({ error: `Image was not regenerated (${outcome})`, outcome }, { status: 409 });
        }
        return NextResponse.json({ ok: true, mode: 'generate', outcome });
    } catch (error) {
        return handleApiError(error, 'Image generation failed');
    }
}
