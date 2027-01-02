import type { FanoutTargetRow } from "../../generated/main-client";
import { AuthorityType, CityPreference } from "@/agent/types";
import { mainDb } from "@/lib/main-db";
import { normalizePhone } from "@/lib/phone";

/**
 * Readers of the notis_fanout_targets and notis_users views. The views'
 * topics/locations columns are loosely-typed Json; the converters here are
 * the one place that turns them into the CityPreference shape wake assembly
 * and the playground wizard consume.
 */

export interface FanoutLocation {
  text: string;
  lng: number | null;
  lat: number | null;
}

/** The non-empty strings under `key` in a JSON array of objects, as the views' columns hold them. */
function stringsOf(value: unknown, key: string): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) =>
      typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>)[key] : null,
    )
    .filter((v): v is string => typeof v === "string" && v.length > 0);
}

export function topicNames(value: unknown): string[] {
  return stringsOf(value, "name");
}

export function locationPoints(value: unknown): FanoutLocation[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (typeof entry !== "object" || entry === null) return null;
      const { text, lng, lat } = entry as Record<string, unknown>;
      if (typeof text !== "string" || text.length === 0) return null;
      return {
        text,
        lng: typeof lng === "number" ? lng : null,
        lat: typeof lat === "number" ? lat : null,
      };
    })
    .filter((v): v is FanoutLocation => v !== null);
}

/** The ids of the bodies a target follows on their own (#829), from the view's loosely-typed column. */
export function followedBodyIds(value: unknown): string[] {
  return stringsOf(value, "id");
}

/** The names of those bodies, as the prompt and the seeded profile say them. */
export function followedBodyNames(value: unknown): string[] {
  return stringsOf(value, "name");
}

/**
 * The kind of the authority, from the text column of a view. A value that
 * this build does not know reads as a municipality, the kind of every city
 * before #994.
 */
export function authorityTypeOf(value: string): AuthorityType {
  return value === "region" ? "region" : "municipality";
}

export function toCityPreferences(rows: FanoutTargetRow[]): CityPreference[] {
  return rows.map((row) => ({
    cityId: row.cityId,
    cityName: row.cityName,
    authorityType: authorityTypeOf(row.authorityType),
    topics: topicNames(row.topics),
    locations: locationPoints(row.locations).map(({ text, lng, lat }) => ({
      text,
      ...(lng !== null && lat !== null ? { lng, lat } : {}),
    })),
    // The follow travels with the preference: the poller woke this reader
    // for the body, and the agent must know they asked for it.
    bodies: followedBodyNames(row.bodies),
  }));
}

/** Live city preferences for one user, straight from the view. */
export async function citiesForUser(userId: string): Promise<CityPreference[]> {
  const rows = await mainDb().fanoutTargetRow.findMany({
    where: { userId },
    orderBy: { cityId: "asc" },
  });
  return toCityPreferences(rows);
}

/** Live city preferences for many users in one view read, keyed by user id. */
export async function citiesForUsers(
  userIds: string[],
): Promise<Map<string, CityPreference[]>> {
  if (userIds.length === 0) return new Map();
  const rows = await mainDb().fanoutTargetRow.findMany({
    where: { userId: { in: userIds } },
    orderBy: [{ userId: "asc" }, { cityId: "asc" }],
  });
  const byUser = new Map<string, FanoutTargetRow[]>();
  for (const row of rows) {
    const list = byUser.get(row.userId) ?? [];
    list.push(row);
    byUser.set(row.userId, list);
  }
  return new Map([...byUser].map(([userId, list]) => [userId, toCityPreferences(list)]));
}

/**
 * The inbound gate: the user this phone belongs to, or null for a stranger.
 * Stored phone formats are mixed (E.164-ish with or without '+'), so the
 * lookup tolerates both — same approach as the main app's message queries.
 * Two accounts can share a number (the main app only refuses that on new
 * writes); the oldest one is the original, so the pick is the same every
 * time rather than whatever row the planner returns first.
 */
export async function findUserByPhone(phone: string) {
  const normalized = normalizePhone(phone);
  if (!normalized) return null;
  return mainDb().notisUserRow.findFirst({
    where: { phone: { in: [normalized, normalized.slice(1)] } },
    orderBy: { createdAt: "asc" },
  });
}
