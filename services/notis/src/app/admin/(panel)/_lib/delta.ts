// No database import: the client component DeltaChip runs this in the browser.

/** Relative change in percent; null when the previous period is empty. */
export function pctChange(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return ((current - previous) / previous) * 100;
}

/**
 * Change of a RATE, in percentage points, from two fractions. A rate does not
 * move by a percentage of itself: 4,8% becoming 2,5% is 2,3 points, and
 * calling it «48% down» describes five replies as a collapse.
 */
export function pointsChange(current: number, previous: number): number {
  return (current - previous) * 100;
}

/**
 * Below this the movement is finer than the data can express. At ~200
 * recipients one reply is worth half a point, so a tenth of a point is not a move,
 * it is the chip reacting to a single reader. The fail rate uses the same
 * number, so two rates on one screen agree about what counts as a change.
 */
export const RATE_MOVE_POINTS = 0.5;
/** A count moves by a percentage, and half a percent of a count is noise. */
const COUNT_MOVE_PERCENT = 0.5;

export type Delta =
  /** Neither period has a value: nothing to say. */
  | { kind: "none" }
  /** The previous period has no baseline — not a rise from zero. */
  | { kind: "new" }
  | { kind: "flat" }
  | { kind: "move"; up: boolean; magnitude: number; unit: "percent" | "points"; improving: boolean };

/**
 * What the delta chip says, decided away from the JSX so it can be tested.
 * The chip itself lives in a `.tsx`, and this jest project runs `.ts` only.
 *
 * `null` means "this period has no value", which is not zero: a rate with no
 * denominator never had a value, and calling it 0% turns an absent baseline
 * into a rise. Both callers pass the rate through unchanged for that reason.
 */
export function deltaFor({
  current,
  previous,
  unit = "count",
  invert = false,
}: {
  current: number | null;
  previous: number | null;
  /** `percent` takes fractions (0,025 = 2,5%) and answers in points. */
  unit?: "count" | "percent";
  invert?: boolean;
}): Delta {
  if (current === null && previous === null) return { kind: "none" };
  if (current === 0 && previous === 0) return { kind: "none" };
  if (previous === null || (unit === "count" && previous === 0)) return { kind: "new" };
  // Nothing to compare, and «νέο» would say the opposite of what happened —
  // it means the PREVIOUS period had no baseline. The headline already reads
  // «—» here, and the chip says the same.
  if (current === null) return { kind: "none" };
  const change = unit === "percent" ? pointsChange(current, previous) : pctChange(current, previous);
  if (change === null) return { kind: "new" };
  const threshold = unit === "percent" ? RATE_MOVE_POINTS : COUNT_MOVE_PERCENT;
  if (Math.abs(change) < threshold) return { kind: "flat" };
  return {
    kind: "move",
    up: change > 0,
    magnitude: Math.abs(change),
    unit: unit === "percent" ? "points" : "percent",
    improving: invert ? change < 0 : change > 0,
  };
}
