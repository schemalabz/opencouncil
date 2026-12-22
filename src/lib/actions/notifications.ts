"use server";

import {
    getUserPreferences as getUserPreferencesInternal,
    saveNotificationPreferences as saveNotificationPreferencesInternal,
    savePetition as savePetitionInternal,
} from "@/lib/db/notifications";
import { followSubject as followSubjectInternal } from "@/lib/db/subjectInterest";

/** Return the signed-in user's onboarding preferences. */
export async function getUserPreferences() {
    return getUserPreferencesInternal();
}

/** Save the public notification signup form after server-side validation. */
export async function saveNotificationPreferences(
    data: Parameters<typeof saveNotificationPreferencesInternal>[0],
) {
    return saveNotificationPreferencesInternal(data);
}

/** Save the public petition form after server-side validation. */
export async function savePetition(
    data: Parameters<typeof savePetitionInternal>[0],
) {
    return savePetitionInternal(data);
}

/** Add the topic and the place of a subject to the signed-in reader's preference. */
export async function followSubject(subjectId: string) {
    return followSubjectInternal(subjectId);
}
