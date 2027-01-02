import * as z from 'zod';

// Input validation for the public onboarding Server Actions
// (saveNotificationPreferences / savePetition in src/lib/db/notifications.ts).
// The actions take z.input of these schemas and use the parsed output.
//
// These actions are reachable directly as Server Actions from the onboarding
// client, so their arguments are untrusted. The schemas below validate the
// shape of the known public fields.

// Shared public fields both onboarding actions accept.
const onboardingBaseFields = {
    cityId: z.string().min(1, "cityId is required"),
    email: z.string().optional(),
    phone: z.string().optional(),
    name: z.string().optional(),
    // Where the sign-in link should land when the email already has an
    // account: the page the reader is filling in. Validated again server-side
    // by safeRedirectPath — a relative path only, never another origin.
    returnTo: z.string().max(512).optional(),
};

export const saveNotificationPreferencesSchema = z.object({
    ...onboardingBaseFields,
    // Locations are created server-side inside saveNotificationPreferences
    // (in the preference's transaction), so the client sends their raw
    // data — text + [lng, lat] — not pre-created ids.
    locations: z.array(z.object({
        text: z.string(),
        coordinates: z.tuple([z.number(), z.number()]),
    })),
    topicIds: z.array(z.string()),
    // Channel consent, as the signup's delivery step records it. The signup
    // leaves out notifyByPhone when the phone channel is locked
    // (phoneChannelLocked), and the save then keeps User.notifyByPhone as it
    // is. A flag that a caller leaves out is not written.
    notifyByPhone: z.boolean().optional(),
    notifyByEmail: z.boolean().optional(),
    // The secondary bodies of the city the reader follows (#829). Absent
    // for an older caller, which leaves the row's bodies as they are.
    bodyIds: z.array(z.string()).optional(),
    // The reader ticked the offer of the region of the municipality (#994).
    // The server finds the region itself; the client names none.
    alsoRegion: z.boolean().optional(),
});

export const savePetitionSchema = z.object({
    ...onboardingBaseFields,
    isResident: z.boolean(),
    isCitizen: z.boolean(),
    // The reader's own words for a third relation; null clears it.
    otherRelation: z.string().trim().max(120).nullable().optional(),
});
