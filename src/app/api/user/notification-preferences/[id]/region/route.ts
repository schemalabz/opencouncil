import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { followRegionOfPreference } from '@/lib/db/notifications';
import { handleApiError } from '@/lib/api/errors';

/**
 * Subscribe the reader to the region of the municipality of this preference,
 * with the same places and topics (#994). `region` is null when there was
 * nothing to add: the municipality has no region that readers can follow, or
 * the reader follows it already.
 */
export async function POST(request: NextRequest, props: { params: Promise<{ id: string }> }) {
    const params = await props.params;
    const currentUser = await getCurrentUser();

    if (!currentUser) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    try {
        const region = await followRegionOfPreference(params.id, currentUser.id);
        return NextResponse.json({ region });
    } catch (error) {
        return handleApiError(error, 'Failed to follow the region');
    }
}
