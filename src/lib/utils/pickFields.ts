/** `true` for each key: a Prisma select of the fields, and a pick mask of a zod object. */
export function selectOf<K extends string>(keys: readonly K[]): Record<K, true> {
    return Object.fromEntries(keys.map((key) => [key, true])) as Record<K, true>;
}

/** The named fields of a record, all of them, for a projection. */
export function pickFields<T extends object, K extends keyof T>(record: T, keys: readonly K[]): Pick<T, K> {
    return Object.fromEntries(keys.map((key) => [key, record[key]])) as Pick<T, K>;
}

/** The named fields that are set: a field that cannot be undefined is always in it. */
type DefinedFields<T, K extends keyof T> =
    { [P in K as undefined extends T[P] ? never : P]: T[P] }
    & { [P in K as undefined extends T[P] ? P : never]?: Exclude<T[P], undefined> };

/**
 * The named fields of an input that are set, for a write. A field that is
 * undefined stays out, so the write leaves the stored value as it is; null
 * stays in and clears it.
 */
export function definedFields<T extends object, K extends keyof T>(fields: T, keys: readonly K[]): DefinedFields<T, K> {
    return Object.fromEntries(
        keys.filter((key) => fields[key] !== undefined).map((key) => [key, fields[key]]),
    ) as DefinedFields<T, K>;
}
