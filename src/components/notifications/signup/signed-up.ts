/**
 * Set in this tab when a signup for the municipality is saved. A signed-out
 * reader who signs up gets no session until they open the link in their inbox,
 * so without it a page would invite them again to the list they just joined.
 */
export const signedUpKey = (cityId: string) => `oc:signed-up:${cityId}`;
