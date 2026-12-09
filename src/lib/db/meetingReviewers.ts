import 'server-only';
import { Prisma } from '@prisma/client';
import prisma from '@/lib/db/prisma';
import { peopleOnly } from '@/lib/db/types/user';
import { meetingNameSelect } from '@/lib/db/types/meeting';

export const reviewerUserSelect = {
  id: true,
  name: true,
  email: true,
} satisfies Prisma.UserSelect;

export type ReviewerUser = Prisma.UserGetPayload<{ select: typeof reviewerUserSelect }>;

type MeetingId = {
  cityId: string;
  meetingId: string;
};

export class InvalidReviewerError extends Error {
  constructor() {
    super('The reviewer must be an existing superadmin who is a person');
    this.name = 'InvalidReviewerError';
  }
}

/** Every superadmin who is a person, the people who can own a review. */
export async function getSuperAdmins(): Promise<ReviewerUser[]> {
  return prisma.user.findMany({
    where: { isSuperAdmin: true, ...peopleOnly },
    select: reviewerUserSelect,
    orderBy: { name: 'asc' },
  });
}

export type ReviewerChange = {
  reviewer: ReviewerUser | null;
  /** Who held the review before this call, so a caller can tell a change from a repeat. */
  previousReviewerId: string | null;
};

const reviewEmailMeetingSelect = {
  ...meetingNameSelect,
  city: { select: { name: true, name_en: true, name_municipality: true, realm: true, timezone: true } },
} satisfies Prisma.CouncilMeetingSelect;

export type ReviewEmailMeeting = Prisma.CouncilMeetingGetPayload<{ select: typeof reviewEmailMeetingSelect }>;

/** The meeting and city fields that the review assignment email shows. */
export async function getMeetingForReviewEmail({ cityId, meetingId }: MeetingId): Promise<ReviewEmailMeeting | null> {
  return prisma.councilMeeting.findUnique({
    where: { cityId_id: { cityId, id: meetingId } },
    select: reviewEmailMeetingSelect,
  });
}

/**
 * Assign the review of a meeting to a superadmin, or clear it with null.
 * Throws InvalidReviewerError when the target user is not a superadmin,
 * or is a machine account.
 */
export async function setMeetingReviewer(
  { cityId, meetingId }: MeetingId,
  userId: string | null
): Promise<ReviewerChange> {
  const previous = await prisma.meetingReviewer.findUnique({
    where: { meetingCityId_meetingId: { meetingCityId: cityId, meetingId } },
    select: { userId: true },
  });
  const previousReviewerId = previous?.userId ?? null;

  if (userId === null) {
    await prisma.meetingReviewer.deleteMany({
      where: { meetingCityId: cityId, meetingId },
    });
    return { reviewer: null, previousReviewerId };
  }

  const target = await prisma.user.findUnique({
    where: { id: userId },
    select: { ...reviewerUserSelect, isSuperAdmin: true, isMachine: true },
  });
  if (!target?.isSuperAdmin || target.isMachine) {
    throw new InvalidReviewerError();
  }

  await prisma.meetingReviewer.upsert({
    where: { meetingCityId_meetingId: { meetingCityId: cityId, meetingId } },
    create: { meetingCityId: cityId, meetingId, userId },
    update: { userId },
  });

  const { isSuperAdmin: _, isMachine: __, ...reviewer } = target;
  return { reviewer, previousReviewerId };
}
