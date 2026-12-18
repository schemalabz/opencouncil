import { NextRequest, NextResponse } from 'next/server';
import { cronAuthFailure } from '@/lib/api/cron';
import { cleanMeetingAssets } from '@/lib/muxCleanup';
import { env } from '@/env.mjs';

export async function POST(request: NextRequest) {
    const denied = cronAuthFailure(request);
    if (denied) return denied;
    if (!env.MUX_TOKEN_ID || !env.MUX_TOKEN_SECRET) {
        return NextResponse.json({ error: 'Mux is not configured' }, { status: 503 });
    }
    const dryRun = request.nextUrl.searchParams.get('dryRun') !== 'false';
    const params = request.nextUrl.searchParams;
    const cityId = params.get('cityId');
    const id = params.get('id');
    const start = new Date(params.get('start') ?? Date.now());
    if (!Number.isFinite(+start) || +start > Date.now() || Boolean(cityId) !== Boolean(id)) {
        return NextResponse.json({ error: 'Invalid cleanup cursor' }, { status: 400 });
    }
    const result = await cleanMeetingAssets(start, dryRun, cityId && id ? { cityId, id } : undefined);
    return NextResponse.json({ dryRun, start, ...result });
}
