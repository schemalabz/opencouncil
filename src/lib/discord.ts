/**
 * Discord Admin Alerts Integration
 *
 * Alerts about a specific council meeting. Reads the database to resolve the
 * city's realm; the runtime-agnostic primitives live in `discord-core.ts`.
 */

import type { DocumentKind, DocumentSendTrigger, GrantRole, Realm } from '@prisma/client';
import { env } from '@/env.mjs';
import { formatDate, formatDateTime, formatWeekday } from '@/lib/formatters/time';
import { formatDurationMs, formatWorkHours } from '@/lib/formatters/time';
import { getCityRealm } from '@/lib/db/cityRealm';
import { hasGoogleAccount } from '@/lib/db/accounts';
import { realmBaseUrl } from '@/lib/utils/realmBaseUrl';
import { meetingSubject, type MeetingRef } from '@/lib/alertSubject';
import { linesToFieldValues, sendAdminAlert, truncateField } from '@/lib/discord-core';
import type { ReviewerInfo } from '@/lib/db/reviews';
import type { ReviewLoad, ReviewStatusSummary } from '@/lib/reviews/reviewStatus';
import type { PollDecisionsMeetingResult } from '@/lib/tasks/pollDecisions';
import { DOCUMENT_NAMES } from '@/lib/documents/settings';

/** The page under a meeting that an alert links to. */
type MeetingPath = '' | '/admin' | '/decisions';

/**
 * The realm to build a city's links on, or null when it cannot be resolved.
 *
 * Never rejects: most alert callers fire and forget without a `.catch()`, so a
 * rejection here would turn a Discord message into a crash.
 */
async function cityRealm(cityId: string): Promise<Realm | null> {
    return getCityRealm(cityId).catch((error) => {
        console.error(`Failed to resolve the realm of ${cityId} for a Discord alert link:`, error);
        return null;
    });
}

/**
 * Absolute URL of a meeting page, on the domain of the realm that owns the city.
 *
 * Resolved here rather than threaded through ~20 alert call sites, where one
 * omission would silently produce a dead link.
 */
async function meetingUrl(ref: MeetingRef, path: MeetingPath = ''): Promise<string> {
    return `${realmBaseUrl(await cityRealm(ref.cityId))}/${ref.cityId}/${ref.meetingId}${path}`;
}

/** Many meetings as one subject. Sorted, so that the same meetings always give the same subject. */
function meetingsSubject(refs: MeetingRef[]): string | null {
    return refs.map((ref) => meetingSubject(ref)).sort().join(',') || null;
}

/**
 * Send admin alert when a new council meeting is added
 */
export async function sendMeetingCreatedAdminAlert(data: {
    cityName: string;
    meetingName: string;
    meetingDate: Date;
    meetingId: string;
    cityId: string;
}): Promise<void> {
    const meetingPageUrl = await meetingUrl(data);

    await sendAdminAlert({
        category: 'tasks',
        kind: 'meeting-added',
        subject: meetingSubject(data),
        title: `🆕 ${data.cityId}: ${data.meetingId}`,
        description: `Scheduled for ${formatWeekday(data.meetingDate)}, ${formatDateTime(data.meetingDate)}`,
        color: 0x00ff00, // Green
        fields: [
            {
                name: 'Municipality',
                value: data.cityName,
                inline: true,
            },
            {
                name: 'Meeting',
                value: data.meetingName,
                inline: true,
            },
            {
                name: 'Date',
                value: formatDate(data.meetingDate, undefined, 'en'),
                inline: false,
            },
            {
                name: 'View Meeting',
                value: `[Open in OpenCouncil](${meetingPageUrl})`,
                inline: false,
            },
        ],
    });
}

const TASK_STATUS_CONFIG = {
    started: { emoji: '▶️', color: 0x0099ff, prefix: 'Processing' },
    completed: { emoji: '✅', color: 0x00ff00, prefix: 'Completed' },
    failed: { emoji: '❌', color: 0xff0000, prefix: 'Failed' },
} as const;

/**
 * Send admin alert for task lifecycle events (started, completed, failed)
 */
export async function sendTaskAdminAlert(data: {
    status: 'started' | 'completed' | 'failed';
    taskType: string;
    cityName: string;
    meetingName: string;
    taskId: string;
    cityId: string;
    meetingId: string;
    error?: string;
    /** What the task's result held, shown after the meeting. */
    details?: { name: string; value: string; inline?: boolean }[];
    /** The meeting now waits for a person to start its next step. A failed task always asks for a person. */
    nextStepNeedsPerson?: boolean;
}): Promise<void> {
    const config = TASK_STATUS_CONFIG[data.status];

    const meetingAdminUrl = await meetingUrl(data, '/admin');

    await sendAdminAlert({
        category: data.status === 'failed' || data.nextStepNeedsPerson ? 'todo' : 'tasks',
        kind: `task-${data.status}`,
        subject: meetingSubject(data, data.taskType),
        title: `${config.emoji} ${data.taskType} - ${data.cityId}`,
        description: `${config.prefix}: ${data.meetingId}`,
        color: config.color,
        fields: [
            {
                name: 'Task Type',
                value: data.taskType,
                inline: true,
            },
            {
                name: 'Municipality',
                value: data.cityName,
                inline: true,
            },
            {
                name: 'Meeting',
                value: data.meetingName,
                inline: false,
            },
            ...(data.details ?? []).map((detail) => ({ ...detail, value: truncateField(detail.value), inline: detail.inline ?? false })),
            {
                name: 'Task ID',
                value: `\`${data.taskId}\``,
                inline: false,
            },
            ...(data.error ? [{
                name: 'Error',
                value: data.error.substring(0, 1024), // Discord field value limit
                inline: false,
            }] : []),
            {
                name: 'Admin Panel',
                value: `[Open Meeting Admin](${meetingAdminUrl})`,
                inline: false,
            },
        ],
    });
}

/**
 * Send admin alert when a user completes onboarding
 */
export async function sendUserOnboardedAdminAlert(data: {
    cityId?: string;
    cityName: string;
    onboardingSource: 'notification_preferences' | 'petition' | 'admin_invite' | 'profile';
    /**
     * The user, when they have signed in: the alert then says whether a
     * Google account is linked. Absent for an admin invite, and for a signup
     * that created the user. A database session does not record which
     * provider opened it, so the link is the signal we have.
     */
    signedInUserId?: string;
}): Promise<void> {
    const sourceLabels = {
        notification_preferences: 'Notification Preferences',
        petition: 'Petition',
        admin_invite: 'Admin Invite',
        profile: 'Profile Form',
    };
    // Looked up here, off the caller's save path: a failed lookup costs the
    // field, not the save.
    let googleLinked: boolean | null = null;
    if (data.signedInUserId) {
        try {
            googleLinked = await hasGoogleAccount(data.signedInUserId);
        } catch (error) {
            console.error('Could not read the linked accounts for the onboarding alert:', error);
        }
    }

    const title = data.cityId
        ? `✨ User Onboarded - ${data.cityId}`
        : '✨ User Onboarded';

    await sendAdminAlert({
        category: 'growth',
        kind: 'user-onboarded',
        subject: data.cityId ?? null,
        title,
        description: `A user has completed onboarding.`,
        color: 0x9b59b6, // Purple
        fields: [
            {
                name: 'Municipality',
                value: data.cityName,
                inline: true,
            },
            {
                name: 'Onboarding Source',
                value: sourceLabels[data.onboardingSource],
                inline: true,
            },
            ...(googleLinked === null ? [] : [{
                name: 'Google Account',
                value: googleLinked ? 'Linked' : 'Not linked',
                inline: true,
            }]),
        ],
        footer: {
            text: 'PII not transmitted for privacy',
        },
    });
}

/**
 * A councillor scanned their QR and now administers their own Person. The
 * name is the public council record, not the user's; the account stays out.
 */
export async function sendPersonClaimedAdminAlert(data: {
    cityId: string;
    cityName: string;
    personName: string;
}): Promise<void> {
    await sendAdminAlert({
        category: 'growth',
        kind: 'person-claimed',
        subject: data.cityId,
        title: `🪪 Person Claimed - ${data.cityId}`,
        description: `A councillor linked their account through a claim QR. Review the link under ${env.NEXTAUTH_URL}/admin/users.`,
        color: 0x1abc9c, // Teal
        fields: [
            { name: 'Municipality', value: data.cityName, inline: true },
            { name: 'Person', value: data.personName, inline: true },
        ],
        footer: {
            text: 'PII not transmitted for privacy',
        },
    });
}

/** Full role fields that fit in one message: Discord refuses an embed over 6,000 characters. */
const ROLE_FIELDS_PER_ALERT = 5;

/**
 * An account that held a role is gone: it deleted itself, or a superadmin
 * deleted it. The grant rows went with the account, so this alert is the
 * trace of what it held (#875). The account stays out: the roles and their
 * scopes say what the team lost, and the Team tab says who is left. No role
 * is cut: a long list takes more fields, and then more messages.
 */
export async function sendAccountDeletedAdminAlert(data: {
    deletedBy: 'self' | 'superadmin';
    /** Each active role the account held, with its scope as the Team tab names it. */
    roles: { role: GrantRole; scope: string }[];
}): Promise<void> {
    const roles = linesToFieldValues(data.roles.map((held) => `${held.role} · ${held.scope}`));
    const messages = Math.ceil(roles.length / ROLE_FIELDS_PER_ALERT);
    for (let i = 0; i < messages; i++) {
        await sendAdminAlert({
            category: 'growth',
            kind: 'account-deleted',
            subject: null,
            title: messages > 1 ? `🗑️ Account Deleted (${i + 1}/${messages})` : '🗑️ Account Deleted',
            description: data.deletedBy === 'self'
                ? 'An account that held roles deleted itself. Its roles went with it.'
                : 'A superadmin deleted an account that held roles. Its roles went with it.',
            color: 0x95a5a6, // Grey
            fields: [
                { name: 'Deleted by', value: data.deletedBy === 'self' ? 'The account itself' : 'A superadmin', inline: true },
                ...roles.slice(i * ROLE_FIELDS_PER_ALERT, (i + 1) * ROLE_FIELDS_PER_ALERT)
                    .map((value) => ({ name: 'Roles', value, inline: false })),
            ],
            footer: {
                text: 'PII not transmitted for privacy',
            },
        });
    }
}

/**
 * Send admin alert when a petition is received
 */
export async function sendPetitionReceivedAdminAlert(data: {
    cityId: string;
    cityName: string;
    isResident: boolean;
    isCitizen: boolean;
}): Promise<void> {
    await sendAdminAlert({
        category: 'growth',
        kind: 'petition-received',
        subject: data.cityId,
        title: `📝 New Petition Received - ${data.cityId}`,
        description: `A petition has been submitted for a municipality.`,
        color: 0xf39c12, // Orange
        fields: [
            {
                name: 'Municipality',
                value: data.cityName,
                inline: true,
            },
            {
                name: 'Resident',
                value: data.isResident ? '✓ Yes' : '✗ No',
                inline: true,
            },
            {
                name: 'Citizen',
                value: data.isCitizen ? '✓ Yes' : '✗ No',
                inline: true,
            },
        ],
        footer: {
            text: 'PII not transmitted for privacy',
        },
    });
}

/**
 * Send admin alert when someone signs up for notifications
 */
export async function sendNotificationSignupAdminAlert(data: {
    cityId: string;
    cityName: string;
    locationCount: number;
    topicCount: number;
}): Promise<void> {
    await sendAdminAlert({
        category: 'growth',
        kind: 'notification-signup',
        subject: data.cityId,
        title: `🔔 New Notification Signup - ${data.cityId}`,
        description: `A user has signed up for notifications.`,
        color: 0x3498db, // Light blue
        fields: [
            {
                name: 'Municipality',
                value: data.cityName,
                inline: true,
            },
            {
                name: 'Locations',
                value: data.locationCount.toString(),
                inline: true,
            },
            {
                name: 'Topics',
                value: data.topicCount.toString(),
                inline: true,
            },
        ],
        footer: {
            text: 'PII not transmitted for privacy',
        },
    });
}

/**
 * Send admin alert when notifications are created for a meeting
 */
export async function sendNotificationsCreatedAdminAlert(data: {
    cityName: string;
    meetingName: string;
    notificationType: string;
    notificationsCreated: number;
    subjectsTotal: number;
    cityId: string;
    meetingId: string;
    autoSend: boolean;
}): Promise<void> {
    const adminNotificationsUrl = `${env.NEXTAUTH_URL}/admin/notifications`;

    const meetingPageUrl = await meetingUrl(data);

    await sendAdminAlert({
        category: data.autoSend ? 'tasks' : 'todo',
        kind: 'notifications-created',
        subject: meetingSubject(data, data.notificationType),
        title: `📬 Notifications Created - ${data.cityId}`,
        description: `${data.notificationsCreated} ${data.notificationType} notifications created for ${data.meetingId}`,
        color: 0x9b59b6, // Purple
        fields: [
            {
                name: 'Municipality',
                value: data.cityName,
                inline: true,
            },
            {
                name: 'Type',
                value: data.notificationType === 'beforeMeeting' ? 'Before Meeting' : 'After Meeting',
                inline: true,
            },
            {
                name: 'Meeting',
                value: data.meetingName,
                inline: false,
            },
            {
                name: 'Users Notified',
                value: data.notificationsCreated.toString(),
                inline: true,
            },
            {
                name: 'Total Subjects',
                value: data.subjectsTotal.toString(),
                inline: true,
            },
            {
                name: 'Status',
                value: data.autoSend ? '✅ Sent Immediately' : '⏸️ Pending Approval',
                inline: false,
            },
            {
                name: 'Links',
                value: `[View Meeting](${meetingPageUrl}) | [Manage Notifications](${adminNotificationsUrl})`,
                inline: false,
            },
        ],
    });
}

/**
 * Send admin alert when the app failed to create the notifications of a meeting
 * by itself (after a task, or on its release). Nothing retries them: an admin
 * creates them from the meeting's admin panel. It takes ids only, because the
 * failure may be the read of the meeting itself.
 */
export async function sendNotificationsFailedAdminAlert(data: {
    cityId: string;
    meetingId: string;
    /** The notification type, or `release` when the release path failed before it chose one. */
    notificationType: string;
    error: string;
}): Promise<void> {
    const meetingAdminUrl = await meetingUrl(data, '/admin');

    await sendAdminAlert({
        category: 'todo',
        kind: 'notifications-not-created',
        subject: meetingSubject(data, data.notificationType),
        title: `❌ Notifications Not Created - ${data.cityId}`,
        description: `${data.notificationType} notifications for ${data.meetingId} failed. Create them from the admin panel.`,
        color: 0xe74c3c, // Red
        fields: [
            {
                name: 'Error',
                value: truncateField(data.error),
                inline: false,
            },
            {
                name: 'Admin Panel',
                value: `[Open Meeting Admin](${meetingAdminUrl})`,
                inline: false,
            },
        ],
    });
}

/**
 * Send admin alert when notifications are sent/released
 */
export async function sendNotificationsSentAdminAlert(data: {
    cityId: string;
    meetingId: string;
    cityName: string;
    meetingName: string;
    notificationCount: number;
    emailsSent: number;
    failed: number;
    // Failed sends whose deliveries stay pending, so a re-release retries them.
    leftPending: number;
}): Promise<void> {
    // Only send if we actually sent some notifications
    if (data.emailsSent === 0 && data.failed === 0) {
        return;
    }

    const adminNotificationsUrl = `${env.NEXTAUTH_URL}/admin/notifications`;
    const color = data.failed > 0 ? 0xe74c3c : 0x2ecc71; // Red if failures, green if all success

    const meetingPageUrl = await meetingUrl(data);

    await sendAdminAlert({
        category: data.failed > 0 ? 'todo' : 'tasks',
        kind: 'notifications-sent',
        subject: meetingSubject(data),
        title: `📤 Notifications Sent - ${data.cityId}`,
        description: `Delivery batch completed for ${data.notificationCount} notifications for ${data.meetingId}`,
        color,
        fields: [
            {
                name: 'Municipality',
                value: data.cityName,
                inline: true,
            },
            {
                name: 'Meeting',
                value: data.meetingName,
                inline: true,
            },
            {
                name: '📧 Emails Sent',
                value: data.emailsSent.toString(),
                inline: true,
            },
            {
                name: '❌ Failed',
                value: data.leftPending > 0
                    ? `${data.failed} (${data.leftPending} left pending, re-release from Manage Notifications)`
                    : data.failed.toString(),
                inline: true,
            },
            {
                name: 'Links',
                value: `[View Meeting](${meetingPageUrl}) | [Manage Notifications](${adminNotificationsUrl})`,
                inline: false,
            },
        ],
    });
}

/**
 * Send admin alert when a human review is completed
 */
export async function sendHumanReviewCompletedAdminAlert(data: {
    cityId: string;
    cityName: string;
    meetingId: string;
    meetingName: string;
    primaryReviewer: ReviewerInfo;
    secondaryReviewers: ReviewerInfo[];
    editCount: number;
    totalUtterances: number;
    estimatedReviewTimeMs: number;
    totalReviewTimeMs: number; // Total time from all reviewers
    sessionDurations: number[]; // Array of session durations in milliseconds
    sessionReviewerIds: string[]; // Array of reviewer IDs for each session (to mark primary vs secondary)
    meetingDurationMs: number;
    reviewEfficiency: number;
    manualReviewTime?: string;
}): Promise<void> {
    const adminReviewsUrl = `${env.NEXTAUTH_URL}/admin/reviews`;
    const meetingPageUrl = await meetingUrl(data);

    const primaryReviewTime = formatDurationMs(data.estimatedReviewTimeMs);
    const totalReviewTime = formatDurationMs(data.totalReviewTimeMs);
    const meetingDuration = formatDurationMs(data.meetingDurationMs);
    const efficiency = `1:${data.reviewEfficiency.toFixed(1)}`;
    
    // Format sessions with durations, marking secondary reviewers with ↳
    const sessionDurationsFormatted = data.sessionDurations
        .map((ms, index) => {
            const duration = formatDurationMs(ms);
            const isSecondary = data.sessionReviewerIds[index] !== data.primaryReviewer.userId;
            return isSecondary ? `↳${duration}` : duration;
        })
        .join(' + ');
    const sessionsDisplay = `${data.sessionDurations.length} (${sessionDurationsFormatted})`;
    
    // If manual time provided, format it for display
    const reviewTimeDisplay = data.manualReviewTime 
        ? `${primaryReviewTime} (Reviewer estimate: ${data.manualReviewTime})`
        : primaryReviewTime;

    // Format primary reviewer
    const primaryReviewerName = data.primaryReviewer.userName || data.primaryReviewer.userEmail;
    
    // Format secondary reviewers if any
    const secondaryReviewersText = data.secondaryReviewers.length > 0
        ? data.secondaryReviewers
            .map(r => `${r.userName || r.userEmail} (${r.editCount} edits)`)
            .join(', ')
        : 'None';

    const fields: Array<{
        name: string;
        value: string;
        inline?: boolean;
    }> = [
        {
            name: 'Municipality',
            value: data.cityName,
            inline: true,
        },
        {
            name: 'Meeting',
            value: data.meetingName,
            inline: true,
        },
        {
            name: '👤 Primary Reviewer',
            value: `${primaryReviewerName} (${data.editCount} / ${data.totalUtterances} utterances edited)`,
            inline: false,
        },
    ];

    // Add secondary reviewers field if there are any
    if (data.secondaryReviewers.length > 0) {
        fields.push({
            name: '👥 Additional Reviewers',
            value: secondaryReviewersText,
            inline: false,
        });
    }

    // Add time fields
    fields.push({
        name: '⏱️ Review Time (Primary)',
        value: reviewTimeDisplay,
        inline: true,
    });
    
    // Add total time field only if there are secondary reviewers
    if (data.secondaryReviewers.length > 0) {
        fields.push({
            name: '⏱️ Total Time (All)',
            value: totalReviewTime,
            inline: true,
        });
    }
    
    fields.push(
        {
            name: '🎬 Sessions',
            value: sessionsDisplay,
            inline: false,
        },
        {
            name: '⚡ Efficiency',
            value: efficiency,
            inline: true,
        },
        {
            name: '📊 Meeting Duration',
            value: meetingDuration,
            inline: true,
        },
        {
            name: 'View Meeting',
            value: `[Open Meeting](${meetingPageUrl})`,
            inline: true,
        },
        {
            name: 'All Reviews',
            value: `[View All Reviews](${adminReviewsUrl})`,
            inline: false,
        }
    );

    await sendAdminAlert({
        category: 'tasks',
        kind: 'review-completed',
        subject: meetingSubject(data),
        title: `✅ Human Review Completed - ${data.cityId}`,
        description: `${data.meetingId}`,
        color: 0x2ecc71, // Green
        fields,
    });
}

/**
 * A document went out to the body's back office (see src/lib/documents/send.ts).
 */
export async function sendDocumentSentAdminAlert(data: {
    document: DocumentKind;
    cityId: string;
    cityName: string;
    meetingId: string;
    meetingName: string;
    recipientEmails: string[];
    administrativeBodyName: string;
    trigger: DocumentSendTrigger;
    /** Subjects without a decision when the minutes went out; 0 for a complete document. */
    missingSubjects: number;
}): Promise<void> {
    const meetingPageUrl = await meetingUrl(data);
    const name = DOCUMENT_NAMES[data.document].en;
    const incomplete = data.missingSubjects > 0;

    await sendAdminAlert({
        category: incomplete ? 'todo' : 'tasks',
        kind: 'document-sent',
        subject: meetingSubject(data, data.document),
        title: `📧 ${name} Sent${incomplete ? ' (incomplete)' : ''} - ${data.cityId}`,
        description: `${name} email sent for ${data.meetingId} (trigger: ${data.trigger})`,
        color: incomplete ? 0xf39c12 : 0x2ecc71, // Orange when incomplete, green otherwise
        fields: [
            {
                name: 'Municipality',
                value: data.cityName,
                inline: true,
            },
            {
                name: 'Administrative Body',
                value: data.administrativeBodyName,
                inline: true,
            },
            {
                name: 'Meeting',
                value: data.meetingName,
                inline: false,
            },
            {
                name: data.recipientEmails.length > 1 ? 'Recipients' : 'Recipient',
                value: data.recipientEmails.join(', '),
                inline: false,
            },
            ...(incomplete ? [{
                name: 'Subjects without a decision',
                value: String(data.missingSubjects),
                inline: true,
            }] : []),
            {
                name: 'View Meeting',
                value: `[Open in OpenCouncil](${meetingPageUrl})`,
                inline: false,
            },
        ],
    });
}

/**
 * Send batch started alert when the pollDecisions cron dispatches tasks.
 * Replaces individual "started" alerts for cron-triggered polls.
 */
export async function sendPollDecisionsBatchStartedAlert(data: {
    dispatchedCount: number;
    skippedCount: number;
    meetings: Array<{ cityId: string; meetingId: string }>;
    errors: Array<{ cityId: string; meetingId: string; error: string }>;
}): Promise<void> {
    if (data.dispatchedCount === 0 && data.errors.length === 0) return;

    const meetingList = data.meetings
        .map(m => `\`${m.cityId}/${m.meetingId}\``)
        .join('\n');

    const fields: Array<{ name: string; value: string; inline?: boolean }> = [
        { name: 'Dispatched', value: data.dispatchedCount.toString(), inline: true },
        { name: 'Skipped (backoff)', value: data.skippedCount.toString(), inline: true },
    ];

    if (meetingList) {
        fields.push({
            name: 'Meetings',
            value: truncateField(meetingList),
            inline: false,
        });
    }

    if (data.errors.length > 0) {
        const errorText = data.errors
            .map(e => `\`${e.cityId}/${e.meetingId}\`: ${e.error}`)
            .join('\n');
        fields.push({
            name: 'Dispatch Errors',
            value: truncateField(errorText),
            inline: false,
        });
    }

    await sendAdminAlert({
        category: data.errors.length > 0 ? 'todo' : 'tasks',
        kind: 'decision-polls-started',
        subject: meetingsSubject(data.errors.length > 0 ? data.errors : data.meetings),
        title: `▶️ pollDecisions cron: ${data.dispatchedCount} tasks dispatched`,
        description: data.errors.length > 0
            ? `${data.errors.length} dispatch error(s)`
            : 'Batch dispatched successfully',
        color: 0x3498db, // Blue
        fields,
    });
}

/**
 * Whether a poll left something in this meeting for a person. A subject
 * without a decision does not count: most of them wait for the municipality to
 * publish, and there is nothing to do until then.
 */
function meetingNeedsPerson(m: PollDecisionsMeetingResult): boolean {
    return m.status === 'failed' || m.unplaced > 0 || m.conflicts > 0 || m.unread > 0;
}

/**
 * Send batch completed alert when all pollDecisions tasks in a cron batch finish.
 * Aggregates results from all sibling tasks into a single summary.
 */
export async function sendPollDecisionsBatchCompletedAlert(data: {
    succeededCount: number;
    failedCount: number;
    totalMatches: number;
    totalReassignments: number;
    totalConflicts: number;
    totalExtractions: number;
    totalUnplaced: number;
    totalSuggested: number;
    totalUnmatchedSubjects: number;
    totalReadIssues: number;
    totalUnread: number;
    meetingBreakdown: PollDecisionsMeetingResult[];
}): Promise<void> {
    const hasFailures = data.failedCount > 0;

    // The channel, the colour and the log line read this.
    const open = data.meetingBreakdown.filter(meetingNeedsPerson);
    const needsPerson = open.length > 0;
    const color = hasFailures ? 0xff0000 : needsPerson ? 0xf39c12 : 0x00ff00;

    // What this batch leaves open: candidates without a subject, subjects
    // without a decision, and ADA collisions. Not all of it is work for a
    // person (see needsPerson).
    const needsReview = data.totalUnplaced + data.totalUnmatchedSubjects + data.totalConflicts;

    const parts: string[] = [];
    if (data.totalMatches > 0) parts.push(`${data.totalMatches} linked`);
    if (needsReview > 0) parts.push(`${needsReview} to review`);
    if (data.totalUnread > 0) parts.push(`${data.totalUnread} not read`);
    if (hasFailures) parts.push(`${data.failedCount} failure(s)`);
    const title = parts.length > 0
        ? `📋 pollDecisions: ${parts.join(' · ')}`
        : '📋 pollDecisions batch completed (no new links, nothing to review)';

    const fields: Array<{ name: string; value: string; inline?: boolean }> = [
        { name: 'Succeeded', value: data.succeededCount.toString(), inline: true },
        { name: 'Failed', value: data.failedCount.toString(), inline: true },
        { name: 'Linked', value: data.totalMatches.toString(), inline: true },
    ];

    if (data.totalUnplaced > 0) {
        const suggestedNote = data.totalSuggested > 0 ? ` (${data.totalSuggested} suggested)` : '';
        fields.push({ name: 'Unplaced candidates', value: `${data.totalUnplaced}${suggestedNote}`, inline: true });
    }

    if (data.totalUnmatchedSubjects > 0) {
        fields.push({ name: 'Unmatched subjects', value: data.totalUnmatchedSubjects.toString(), inline: true });
    }

    if (data.totalConflicts > 0) {
        fields.push({ name: 'Conflicts', value: data.totalConflicts.toString(), inline: true });
    }

    if (data.totalReassignments > 0) {
        fields.push({ name: 'Reassignments', value: data.totalReassignments.toString(), inline: true });
    }

    if (data.totalExtractions > 0) {
        fields.push({ name: 'Extracted', value: data.totalExtractions.toString(), inline: true });
    }

    if (data.totalReadIssues > 0) {
        fields.push({ name: 'Read issues', value: `${data.totalReadIssues} (unreadable / no meeting date)`, inline: true });
    }

    if (data.totalUnread > 0) {
        fields.push({ name: 'Linked, not read', value: `${data.totalUnread} (poll the meeting again)`, inline: true });
    }

    // Per-meeting breakdown for meetings with results or failures
    const notable = data.meetingBreakdown.filter(
        m => m.matches > 0 || m.reassignments > 0 || m.conflicts > 0 || m.extractions > 0
            || m.unplaced > 0 || m.unmatchedSubjects > 0 || m.readIssues > 0 || m.unread > 0 || m.status === 'failed'
    );

    if (notable.length > 0) {
        const breakdown = notable
            .map(m => {
                const parts: string[] = [`\`${m.cityId}/${m.meetingId}\``];
                if (m.status === 'failed') {
                    parts.push(`**FAILED**: ${m.error?.substring(0, 200) ?? 'unknown error'}`);
                } else {
                    const details: string[] = [];
                    if (m.matches > 0) details.push(`${m.matches} linked`);
                    if (m.unplaced > 0) details.push(m.suggested > 0 ? `${m.unplaced} unplaced (${m.suggested} suggested)` : `${m.unplaced} unplaced`);
                    if (m.unmatchedSubjects > 0) details.push(`${m.unmatchedSubjects} unmatched subject(s)`);
                    if (m.conflicts > 0) details.push(`${m.conflicts} conflict(s)`);
                    if (m.reassignments > 0) details.push(`${m.reassignments} reassignment(s)`);
                    if (m.extractions > 0) details.push(`${m.extractions} extracted`);
                    if (m.readIssues > 0) details.push(`${m.readIssues} read issue(s)`);
                    if (m.unread > 0) details.push(`${m.unread} linked, not read`);
                    parts.push(details.join(', '));
                }
                return parts.join(' — ');
            })
            .join('\n');
        fields.push({
            name: 'Details',
            value: truncateField(breakdown),
            inline: false,
        });
    }

    // Review links: decisions work lives on the meeting decisions page since
    // the DecisionsPanel dialog was retired; failures still point at the admin
    // page, where task errors are handled.
    const actionable = data.meetingBreakdown.filter(m => m.matches > 0 || m.conflicts > 0 || m.unplaced > 0 || m.unmatchedSubjects > 0 || m.unread > 0 || m.status === 'failed');
    if (actionable.length > 0) {
        // Prisma batches same-tick findUnique calls by query shape, so these
        // resolve in one round trip without a hand-rolled per-city cache.
        const links = (await Promise.all(actionable.map(async m => {
            const url = await meetingUrl(m, m.status === 'failed' ? '/admin' : '/decisions');
            return `[${m.cityId}/${m.meetingId}](${url})`;
        }))).join(' | ');
        fields.push({
            name: 'Review',
            value: truncateField(links),
            inline: false,
        });
    }

    await sendAdminAlert({
        category: needsPerson ? 'todo' : 'tasks',
        kind: 'decision-polls-completed',
        subject: meetingsSubject(needsPerson ? open : data.meetingBreakdown),
        title,
        description: `${data.succeededCount + data.failedCount} task(s) completed`,
        color,
        fields,
    });
}

/** Discord limits the size of a message. The title keeps the full count. */
const HELD_MINUTES_ALERT_LISTED = 20;

/**
 * Minutes past their threshold with a linked decision that we did not read (see
 * sendDueDocuments). One alert for each daily run, until the meetings are read:
 * the back office gets nothing in the meantime, and is not told why. The oldest
 * meetings come first.
 */
export async function sendMinutesHeldForReadingAlert(meetings: Array<{ cityId: string; meetingId: string; unread: number }>): Promise<void> {
    const lines = await Promise.all(meetings.slice(0, HELD_MINUTES_ALERT_LISTED).map(async m =>
        `[${m.cityId}/${m.meetingId}](${await meetingUrl(m, '/decisions')}) — ${m.unread} not read`));
    if (meetings.length > lines.length) lines.push(`…and ${meetings.length - lines.length} more`);
    await sendAdminAlert({
        category: 'todo',
        kind: 'minutes-held',
        subject: meetingsSubject(meetings),
        title: `⏳ Minutes held: ${meetings.length} meeting(s) wait for us to read a decision`,
        description: 'The minutes are overdue. The decisions are linked, but we did not read them. Poll the meeting again. The municipality is not told.',
        color: 0xf39c12, // Orange
        fields: linesToFieldValues(lines).map((value, i) => ({ name: i === 0 ? 'Meetings' : 'Meetings (continued)', value, inline: false })),
    });
}

/**
 * The status of the reviews at the start of the day (see sendDailyReviewStatus):
 * how much is left, who has it, and whether it grows. The Reviews page has the
 * transcripts. It goes out also when nothing waits, so that a missing message
 * always means a failure.
 */
export async function sendReviewStatusAlert(status: ReviewStatusSummary): Promise<void> {
    const count = (transcripts: number) => `${transcripts} ${transcripts === 1 ? 'transcript' : 'transcripts'}`;
    const load = ({ leftMs, transcripts }: ReviewLoad) => `${formatWorkHours(leftMs)} · ${count(transcripts)}`;
    const people = status.reviewers.map(reviewer => `**${reviewer.name}**: ${load(reviewer)}`);
    if (status.unassigned.transcripts > 0) people.push(`**Unassigned**: ${load(status.unassigned)}`);

    const lines = status.transcripts === 0
        ? ['No transcript of a meeting in the last 30 days waits for a review.']
        : [`${status.overdue} past the deadline · ${status.dueToday} due today`, '', ...people];

    await sendAdminAlert({
        category: 'operations',
        kind: 'review-status',
        subject: null,
        title: status.transcripts === 0
            ? '📋 Reviews: nothing waits (last 30 days)'
            : `📋 Reviews: ${formatWorkHours(status.leftMs)} left in ${count(status.transcripts)}`,
        description: [
            ...lines,
            '',
            `Yesterday: ${formatWorkHours(status.yesterday.newMs)} new, ${formatWorkHours(status.yesterday.reviewedMs)} completed`,
            `[Open the reviews](${env.NEXTAUTH_URL}/admin/reviews)`,
        ].join('\n'),
        color: status.overdue > 0 ? 0xf39c12 : 0x00ff00, // Orange when a transcript is late, else green
        fields: [],
    });
}

/**
 * A document send failed, or its outcome is unknown (see src/lib/documents/send.ts).
 */
export async function sendDocumentSendFailedAdminAlert(data: {
    document: DocumentKind;
    cityId: string;
    meetingId: string;
    error: string;
}): Promise<void> {
    const meetingPageUrl = await meetingUrl(data);
    const name = DOCUMENT_NAMES[data.document].en;

    await sendAdminAlert({
        category: 'todo',
        kind: 'document-send-failed',
        subject: meetingSubject(data, data.document),
        title: `❌ ${name} Send Failed - ${data.cityId}`,
        description: `Failed to send the ${name.toLowerCase()} for ${data.meetingId}`,
        color: 0xff0000, // Red
        fields: [
            {
                name: 'Meeting',
                value: `${data.cityId}/${data.meetingId}`,
                inline: false,
            },
            {
                name: 'Error',
                value: data.error.substring(0, 1024), // Discord field value limit
                inline: false,
            },
            {
                name: 'View Meeting',
                value: `[Open in OpenCouncil](${meetingPageUrl})`,
                inline: false,
            },
        ],
    });
}

/**
 * Send admin alert when the poll-livestreams cron auto-matched a meeting to a
 * YouTube video and triggered transcription. Lets a human sanity-check the match.
 */
export async function sendLivestreamMatchedAlert(data: {
    cityId: string;
    cityName: string;
    meetingId: string;
    meetingName: string;
    videoUrl: string;
    videoTitle: string;
    confidence: number;
    reasoning: string;
}): Promise<void> {
    const meetingAdminUrl = await meetingUrl(data, '/admin');

    await sendAdminAlert({
        category: 'tasks',
        kind: 'livestream-matched',
        subject: meetingSubject(data),
        title: `🎥 Livestream auto-matched - ${data.cityId}`,
        description: `Transcription triggered for ${data.meetingId}`,
        color: 0x2ecc71, // Green
        fields: [
            {
                name: 'Municipality',
                value: data.cityName,
                inline: true,
            },
            {
                name: 'Confidence',
                value: data.confidence.toFixed(2),
                inline: true,
            },
            {
                name: 'Meeting',
                value: data.meetingName,
                inline: false,
            },
            {
                name: 'Matched Video',
                value: `[${truncateField(data.videoTitle, 256)}](${data.videoUrl})`,
                inline: false,
            },
            {
                name: 'Reasoning',
                value: truncateField(data.reasoning),
                inline: false,
            },
            {
                name: 'Admin Panel',
                value: `[Open Meeting Admin](${meetingAdminUrl})`,
                inline: false,
            },
        ],
    });
}

/**
 * Posted when the poller gives up on a matched video after exhausting its automatic attempts.
 *
 * Carries the distinct failure messages rather than only the latest, because the shape of that set is
 * the signal the cap deliberately refuses to interpret: one message repeated means a code fix is due,
 * several different ones mean something flakier. Judging that is the reader's job.
 */
export async function sendLivestreamRetriesExhaustedAlert(data: {
    cityId: string;
    cityName: string;
    meetingId: string;
    meetingName: string;
    videoUrl: string;
    videoTitle: string;
    attempts: number;
    errors: string[];
}): Promise<void> {
    const meetingAdminUrl = await meetingUrl(data, '/admin');
    const errorText = data.errors.length > 0
        ? data.errors.map(e => `- ${e}`).join('\n')
        : 'No error text recorded.';

    await sendAdminAlert({
        category: 'todo',
        kind: 'livestream-attempts-used-up',
        subject: meetingSubject(data),
        title: `\u{1F6D1} Livestream transcription keeps failing - ${data.cityId}`,
        description:
            `Gave up on ${data.meetingId} after ${data.attempts} automatic attempts. ` +
            `Re-trigger from the admin panel once the cause is fixed \u2014 the cap only stops the poller, never a person.`,
        color: 0xe74c3c, // Red
        fields: [
            {
                name: 'Municipality',
                value: data.cityName,
                inline: true,
            },
            {
                name: 'Attempts',
                value: String(data.attempts),
                inline: true,
            },
            {
                name: 'Meeting',
                value: data.meetingName,
                inline: false,
            },
            {
                name: 'Matched Video',
                value: `[${truncateField(data.videoTitle, 256)}](${data.videoUrl})`,
                inline: false,
            },
            {
                name: `Distinct errors (newest first)`,
                value: truncateField(errorText),
                inline: false,
            },
            {
                name: 'Admin Panel',
                value: `[Open Meeting Admin](${meetingAdminUrl})`,
                inline: false,
            },
        ],
    });
}

/** A meeting whose channel listing or matcher failed several polls in a row. */
export interface LivestreamMatcherFailure {
    cityId: string;
    cityName: string;
    meetingId: string;
    meetingName: string;
    failures: number;
    error: string;
}

/** Meetings listed one by one in the matcher-failing alert. Discord allows 25 fields. */
const MATCHER_FAILING_ALERT_LISTED = 10;
/** Discord's limit on the name of a field. */
const DISCORD_FIELD_NAME_LIMIT = 256;

/**
 * Posted when the poll-livestreams cron could not list the YouTube channel of a meeting, or get
 * an answer from the matcher, several polls in a row. One alert per cron run names every meeting
 * that reached the count in that run, so an outage of YouTube or of the API posts one alert.
 * Each run of failures of a meeting is in one alert only (marked in Valkey at the call site).
 */
export async function sendLivestreamMatcherFailingAlert(meetings: LivestreamMatcherFailure[]): Promise<void> {
    const listed = meetings.slice(0, MATCHER_FAILING_ALERT_LISTED);
    const fields = await Promise.all(listed.map(async meeting => ({
        name: truncateField(`${meeting.cityName} · ${meeting.meetingName}`, DISCORD_FIELD_NAME_LIMIT),
        value: truncateField(
            `${meeting.failures} failures in a row · [Open Meeting Admin](${await meetingUrl(meeting, '/admin')})\n` +
            meeting.error,
        ),
        inline: false,
    })));
    if (meetings.length > listed.length) {
        fields.push({
            name: 'More meetings',
            value: `${meetings.length - listed.length} more meetings are not listed.`,
            inline: false,
        });
    }

    await sendAdminAlert({
        category: 'todo',
        kind: 'livestream-matcher-failing',
        subject: meetingsSubject(meetings),
        title: `\u{1F6A8} Livestream matcher keeps failing - ${meetings.length === 1 ? meetings[0].cityId : `${meetings.length} meetings`}`,
        description:
            `The poller could not list the YouTube channel, or get an answer from the matcher, several polls in a row, ` +
            `so it cannot find the livestream of the meetings below. ` +
            `Link the video from the admin panel if the cause is not fixed in time.`,
        color: 0xe74c3c, // Red
        fields,
    });
}

/**
 * Send admin alert when the poll-livestreams cron found a video that may be the recording of
 * MORE THAN ONE council meeting (e.g. a combined λογοδοσία + τακτική stream), or a video of a
 * body that has more than one sitting on the day. The poller starts none of them.
 * Fired once per day of sittings (dedup via Valkey at the call site).
 */
export async function sendLivestreamMultipleMeetingsAlert(data: {
    cityId: string;
    cityName: string;
    channelUrl: string;
    video?: { url: string; title: string };
    /** The sittings that the video may hold, in time order. */
    meetings: { meetingId: string; meetingName: string }[];
    reasoning: string;
}): Promise<void> {
    const meetingLines = await Promise.all(data.meetings.map(async m => {
        const adminUrl = await meetingUrl({ cityId: data.cityId, meetingId: m.meetingId }, '/admin');
        return `- [${truncateField(m.meetingName, 100)}](${adminUrl})`;
    }));

    await sendAdminAlert({
        category: 'todo',
        kind: 'livestream-needs-person',
        subject: meetingsSubject(data.meetings.map(({ meetingId }) => ({ cityId: data.cityId, meetingId }))),
        title: `⚠️ Livestream needs manual handling - ${data.cityId}`,
        description: data.meetings.length > 1
            ? `This body has ${data.meetings.length} meetings on one day. One video often holds all of them, so the poller does not start a transcription on such a day. ` +
              `Wait for the last stream to end. Then start each meeting from the admin panel: from its own video, or from its part of the shared video.`
            : `The video appears to be the recording of more than one meeting, so the poller did not start a transcription. ` +
              `Cut the video and start the transcription from the admin panel.`,
        color: 0xf39c12, // Yellow/orange
        fields: [
            {
                name: 'Municipality',
                value: data.cityName,
                inline: true,
            },
            {
                name: data.meetings.length > 1 ? 'Meetings' : 'Meeting',
                value: truncateField(meetingLines.join('\n')),
                inline: false,
            },
            ...(data.video ? [{
                name: 'Candidate Video',
                value: `[${truncateField(data.video.title, 256)}](${data.video.url})`,
                inline: false,
            }] : []),
            {
                name: 'Channel',
                value: data.channelUrl,
                inline: false,
            },
            {
                name: 'Reasoning',
                value: truncateField(data.reasoning),
                inline: false,
            },
        ],
    });
}

/**
 * processAgenda read something in the agenda that a person must decide: the
 * invitation differs from the meeting record, or the agenda holds more than
 * one meeting, which a record cannot. Nothing was overwritten.
 */
export async function sendAgendaReadingAlert(data: {
    cityId: string;
    cityName: string;
    meetingId: string;
    meetingName: string;
    problems: string[];
}): Promise<void> {
    const meetingAdminUrl = await meetingUrl(data, '/admin');

    await sendAdminAlert({
        category: 'todo',
        kind: 'agenda-needs-look',
        subject: meetingSubject(data),
        title: `⚠️ The agenda needs a look - ${data.cityId}`,
        description: `processAgenda read the agenda of ${data.meetingId}; nothing was overwritten`,
        color: 0xf39c12, // Yellow/orange
        fields: [
            { name: 'Municipality', value: data.cityName, inline: true },
            { name: 'Meeting', value: data.meetingName, inline: false },
            { name: 'To decide', value: truncateField(data.problems.join('\n')), inline: false },
            { name: 'Admin Panel', value: `[Open Meeting Admin](${meetingAdminUrl})`, inline: false },
        ],
    });
}
