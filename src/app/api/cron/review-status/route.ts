import { NextRequest, NextResponse } from "next/server";
import { cronAuthFailure } from "@/lib/api/cron";
import { handleApiError } from "@/lib/api/errors";
import { sendDailyReviewStatus } from "@/lib/reviews/dailyStatus";

/** The status of the transcript reviews, sent to the team once a day. See docs/task-architecture.md. */
export async function GET(request: NextRequest) {
    const refused = cronAuthFailure(request);
    if (refused) return refused;

    try {
        return NextResponse.json(await sendDailyReviewStatus());
    } catch (error) {
        return handleApiError(error, "Failed to send the review status");
    }
}
