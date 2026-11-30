import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { getCurrentUser, withRight } from '@/lib/auth';
import { clearExtractedDataForMeeting } from '@/lib/db/decisions';
import { linkCandidate, resetReading, saveDecision, unlinkDecision } from '@/lib/db/decisionLinks';
import { dismissCandidate, undismissCandidate } from '@/lib/db/decisionCandidates';
import { getMeetingDecisionsView } from '@/lib/db/meetingDecisionsView';
import { issuesFor } from '@/lib/derivation/issueCatalogue';
import { rederiveMeetingOnRequest } from '@/lib/derivation/rederive';
import { DecisionWriteError } from '@/lib/utils/decisionWriteCause';
import { revalidateTag } from 'next/cache';
import { decisionActionSchema, decisionUpsertSchema } from '@/lib/zod-schemas/decision';
import { handleApiError } from '@/lib/api/errors';

export async function GET(
    request: Request,
    props: { params: Promise<{ cityId: string; meetingId: string }> }
) {
    const params = await props.params;
    try {
        await withRight('records.read', { cityId: params.cityId, councilMeetingId: params.meetingId });
        const [view, user] = await Promise.all([getMeetingDecisionsView(params.cityId, params.meetingId), getCurrentUser()]);
        const issues = issuesFor({ isSuperAdmin: user?.isSuperAdmin ?? false }, view.derivation.issues);
        return NextResponse.json({ ...view, derivation: { ...view.derivation, issues } });
    } catch (error) {
        return handleApiError(error, 'Failed to fetch decisions');
    }
}

export async function PUT(
    request: Request,
    props: { params: Promise<{ cityId: string; meetingId: string }> }
) {
    const params = await props.params;
    try {
        await withRight('records.edit', { cityId: params.cityId, councilMeetingId: params.meetingId });

        const session = await auth();
        const parsed = decisionUpsertSchema.parse(await request.json().catch(() => null));

        const decision = await saveDecision(params.cityId, params.meetingId, {
            subjectId: parsed.subjectId,
            pdfUrl: parsed.pdfUrl,
            decisionNumber: parsed.decisionNumber,
            protocolNumber: parsed.protocolNumber,
            ada: parsed.ada,
            title: parsed.title,
            publishDate: parsed.publishDate ? new Date(parsed.publishDate) : undefined,
            createdById: session?.user?.id, // Track who manually added this decision
        });
        return NextResponse.json(decision);
    } catch (error) {
        return writeFailure(error, 'Failed to save decision');
    }
}

export async function DELETE(
    request: Request,
    props: { params: Promise<{ cityId: string; meetingId: string }> }
) {
    const params = await props.params;
    try {
        await withRight('records.edit', { cityId: params.cityId, councilMeetingId: params.meetingId });

        const subjectId = new URL(request.url).searchParams.get('subjectId');
        if (!subjectId) {
            return NextResponse.json({ error: 'subjectId is required' }, { status: 400 });
        }

        await unlinkDecision(params.cityId, params.meetingId, subjectId);
        return NextResponse.json({ success: true });
    } catch (error) {
        return writeFailure(error, 'Failed to delete decision');
    }
}

/**
 * A refused write answers with its cause, so the page never has to read the
 * sentence: 404 for a subject or a candidate outside the meeting, 409 for
 * every other refusal. Any other error goes on to `handleApiError`, which
 * logs it and answers 500 without its message.
 */
function writeFailure(error: unknown, fallback: string) {
    if (!(error instanceof DecisionWriteError)) return handleApiError(error, fallback);
    const notFound = error.writeCause.code === 'subjectNotFound' || error.writeCause.code === 'candidateNotFound';
    return NextResponse.json({ error: error.message, ...error.writeCause }, { status: notFound ? 404 : 409 });
}

export async function POST(
    request: Request,
    props: { params: Promise<{ cityId: string; meetingId: string }> }
) {
    const params = await props.params;
    try {
        // Every action is at least the records keeper's, so the guard runs
        // before the body is read. The extraction operations stay the city
        // admin's: they discard billed work. The re-derive on request stays a
        // superadmin's.
        await withRight('records.edit', { cityId: params.cityId, councilMeetingId: params.meetingId });
        const body = decisionActionSchema.parse(await request.json().catch(() => null));
        if (body.action === 'clearExtractedData' || body.action === 'resetExtraction') {
            await withRight('admin', { cityId: params.cityId });
        }
        if (body.action === 'rederive') {
            const user = await getCurrentUser();
            if (!user?.isSuperAdmin) {
                return NextResponse.json({ error: 'Superadmin required' }, { status: 403 });
            }
        }

        switch (body.action) {
            case 'clearExtractedData': {
                const result = await clearExtractedDataForMeeting(params.cityId, params.meetingId);
                revalidateTag(`city:${params.cityId}:meetings`, 'max');
                return NextResponse.json(result);
            }
            case 'rederive':
                // Replaces the meeting's derived attendance and vote rows from the
                // facts already stored: no poll, no extraction, nothing fetched.
                return NextResponse.json(await rederiveMeetingOnRequest(params.cityId, params.meetingId));
            case 'assignCandidate': {
                const session = await auth();
                await linkCandidate(
                    params.cityId, params.meetingId,
                    { candidateId: body.candidateId, subjectId: body.subjectId },
                    { userId: session?.user?.id },
                );
                return NextResponse.json({ success: true });
            }
            case 'dismissCandidate':
                await dismissCandidate(params.cityId, params.meetingId, body.candidateId);
                return NextResponse.json({ success: true });
            case 'undismissCandidate':
                await undismissCandidate(params.cityId, params.meetingId, body.candidateId);
                return NextResponse.json({ success: true });
            case 'resetExtraction':
                await resetReading(params.cityId, params.meetingId, body.subjectId);
                return NextResponse.json({ success: true });
        }
    } catch (error) {
        return writeFailure(error, 'Failed to run the decision action');
    }
}
