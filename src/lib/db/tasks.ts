'use server'
import { getAdminRealms, hasRight, isUserAuthorizedToEdit, withRight, withUserAuthorizedToEdit } from "../auth";
import prisma from "./prisma";
import { Prisma, Realm, TaskStatus } from '@prisma/client';
import { CORE_PROCESSING_TASKS, FINISHED_TASK_STATUSES, MeetingTaskType, SUPERADMIN_TASK_TYPES, TASK_CONFIG, taskScope, taskTypesSatisfying } from "@/lib/tasks/types";
import { getHighlightPermissions } from "./highlights";
import { findVoiceprintTasks } from "./voiceprintTasks";
import { deleteTaskStatusDirect } from "./tasksInternal";
import { TASK_NOT_DELETABLE_MESSAGE } from "@/lib/tasks/resultStage";
import { redactTask } from "@/lib/tasks/redactTask";

// Derived type for meeting task completion status
export type MeetingTaskStatus = {
    [K in MeetingTaskType]: boolean;
} & {
    /**
     * A person completed the human review. `humanReview` also reads true when
     * a stand-in succeeded (fixFromMinutes), and a stand-in confirms no
     * speaker name. Read this field to decide whether the names are verified
     * (issue #982) and whether a person can still complete the review.
     */
    reviewedByPerson: boolean;
};

/**
 * The tasks of the realms the viewer administers (null: every realm, for a
 * superadmin). A TaskStatus reaches its city through its meeting. A realm
 * admin gets no superadmin-scope task (a voiceprint), as in the task list of
 * a meeting.
 */
const tasksInRealms = (realms: Realm[] | null): Prisma.TaskStatusWhereInput =>
    realms ? { councilMeeting: { city: { realm: { in: realms } } }, type: { notIn: SUPERADMIN_TASK_TYPES } } : {};

// The two list functions are Server Actions of the /admin/tasks panel, so they
// read the viewer's realms themselves instead of taking them from the caller.
// A viewer has the `admin` right on every task of these realms.

export async function getActiveTasks(): Promise<TaskStatus[]> {
    const realms = await getAdminRealms();
    const tasks = await prisma.taskStatus.findMany({
        where: {
            status: { notIn: FINISHED_TASK_STATUSES },
            ...tasksInRealms(realms),
        },
        orderBy: { updatedAt: 'desc' },
    });
    return tasks.map(task => redactTask(task, { voiceprints: true }));
}

const RECENT_TASKS_PAGE_SIZE = 20;

export async function getRecentTasks(offset: number = 0): Promise<{ tasks: TaskStatus[]; hasMore: boolean }> {
    const realms = await getAdminRealms();
    const tasks = await prisma.taskStatus.findMany({
        where: {
            status: { in: FINISHED_TASK_STATUSES },
            ...tasksInRealms(realms),
        },
        orderBy: { updatedAt: 'desc' },
        skip: offset,
        take: RECENT_TASKS_PAGE_SIZE + 1,
    });
    const hasMore = tasks.length > RECENT_TASKS_PAGE_SIZE;
    return { tasks: tasks.slice(0, RECENT_TASKS_PAGE_SIZE).map(task => redactTask(task, { voiceprints: true })), hasMore };
}

/**
 * The tasks of a meeting, with their bodies. A superadmin-scope task (a
 * voiceprint) is left out for anyone but a superadmin: its body holds a
 * person's voice, and its existence tells that the person consented.
 * redactTask says what each reader gets of the bodies.
 */
export async function getTasksForMeeting(cityId: string, meetingId: string): Promise<TaskStatus[]> {
    await withRight('tasks.run', { councilMeetingId: meetingId, cityId: cityId })
    const [superadmin, voiceprints] = await Promise.all([
        isUserAuthorizedToEdit({}),
        hasRight('admin', { councilMeetingId: meetingId, cityId: cityId }),
    ]);
    try {
        const tasks = await prisma.taskStatus.findMany({
            where: {
                cityId: cityId,
                councilMeetingId: meetingId,
                ...(superadmin ? {} : { type: { notIn: SUPERADMIN_TASK_TYPES } }),
            },
            orderBy: {
                createdAt: 'desc',
            },
        });

        return tasks.map(task => redactTask(task, { voiceprints }));
    } catch (error) {
        console.error('Error fetching tasks:', error);
        throw new Error('Failed to fetch tasks');
    }
}

// The taskStatuses route reads and deletes a single task through
// tasksInternal.ts (server-only), because it settles access itself and those
// functions must stay off the Server Action surface.

export async function deleteTaskStatus(taskStatusId: string): Promise<void> {
    // Called directly from client components (admin tasks + voiceprint actions),
    // so it must gate itself. Scope to the task's own city; a missing task
    // requires superadmin so a bare delete cannot be fired against any id.
    const task = await prisma.taskStatus.findUnique({
        where: { id: taskStatusId },
        select: { type: true, cityId: true, councilMeetingId: true },
    });
    await withUserAuthorizedToEdit(task ? taskScope(task) : {});
    if (!task) {
        throw new Error('The task is gone.');
    }
    if (await deleteTaskStatusDirect(taskStatusId, task) === 0) {
        throw new Error(TASK_NOT_DELETABLE_MESSAGE);
    }
}

/**
 * Get generateHighlight tasks for a specific highlight within a meeting
 */
export async function getGenerateHighlightTasksForHighlight(cityId: string, meetingId: string, highlightId: string): Promise<TaskStatus[]> {
    // Check authorization: city editors can view any highlight's tasks, regular users only their own
    const permissions = await getHighlightPermissions(cityId, meetingId);
    if (!permissions) {
        throw new Error('Authentication required');
    }

    if (!permissions.canEdit) {
        // Regular users can only view tasks for their own highlights
        const highlight = await prisma.highlight.findUnique({
            where: { id: highlightId },
            select: { createdById: true }
        });

        if (!highlight || highlight.createdById !== permissions.userId) {
            throw new Error('Not authorized to view tasks for this highlight');
        }
    }

    try {
        const tasks = await prisma.taskStatus.findMany({
            where: {
                type: 'generateHighlight',
                cityId,
                councilMeetingId: meetingId,
            },
            orderBy: { createdAt: 'desc' },
        });
        // Filter tasks that contain this highlightId in their requestBody.parts[0].id.
        // The creator of a highlight reads these too, so the callback token goes.
        return tasks.filter(task => {
            try {
                const body = JSON.parse(task.requestBody) as { parts?: Array<{ id?: string }> };
                return body.parts && body.parts.length > 0 && body.parts[0].id === highlightId;
            } catch {
                return false;
            }
        }).map(task => redactTask(task, { voiceprints: false }));
    } catch (error) {
        console.error('Error fetching generateHighlight tasks:', error);
        throw new Error('Failed to fetch tasks for highlight');
    }
}

/**
 * The voiceprint tasks of a person, with their bodies. A superadmin's read,
 * as the voiceprint dialog that calls it: the bodies hold the person's
 * voice, and a task tells that the person consented.
 */
export async function getVoiceprintTasksForPerson(personId: string): Promise<TaskStatus[]> {
    await withUserAuthorizedToEdit({});
    try {
        const tasks = await findVoiceprintTasks(personId);
        return tasks.map(task => redactTask(task, { voiceprints: true }));
    } catch (error) {
        console.error('Error fetching voiceprint tasks:', error);
        throw new Error('Failed to fetch voiceprint tasks for person');
    }
}

/**
 * Derive which meeting tasks have been completed for a specific meeting
 */
export async function getMeetingTaskStatus(cityId: string, meetingId: string): Promise<MeetingTaskStatus> {
    // Public/cached: called inside the createCache-wrapped getMeetingData path,
    // so it must not call headers() (auth). Returns only which processing tasks
    // have completed (booleans) — no sensitive data — and drives public meeting
    // status. Do not add an auth gate here.
    // Single optimized query to get all succeeded tasks for this meeting.
    // A task that stands in for a required step counts for it (see
    // TaskConfig.standsInFor), so the query reads those rows too.
    const succeededTasks = await prisma.taskStatus.findMany({
        where: {
            cityId,
            councilMeetingId: meetingId,
            type: { in: [...new Set(CORE_PROCESSING_TASKS.flatMap(taskTypesSatisfying))] },
            status: 'succeeded'
        },
        select: {
            type: true,
            version: true
        },
        orderBy: [
            { type: 'asc' },
            { version: 'desc' }
        ]
    });

    // Create a set of completed task types for O(1) lookup
    const completedTaskTypes = new Set(succeededTasks.map(task => task.type));

    // Initialize all task types as false, then set completed ones to true. A
    // required step reads as done when the step itself or a stand-in succeeded.
    const taskStatus: MeetingTaskStatus = {} as MeetingTaskStatus;
    
    for (const taskType of Object.keys(TASK_CONFIG) as MeetingTaskType[]) {
        taskStatus[taskType] = taskTypesSatisfying(taskType).some(type => completedTaskTypes.has(type));
    }
    taskStatus.reviewedByPerson = completedTaskTypes.has('humanReview');

    return taskStatus;
}
