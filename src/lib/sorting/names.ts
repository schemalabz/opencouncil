const collator = new Intl.Collator('el');

/**
 * Compares two names in one fixed collation. A bare `localeCompare` uses the
 * default locale of the machine: the server puts "Open bus" before "Θέμα", a
 * Greek browser puts it after. A list sorted in both places then differs, and
 * React throws away the server's HTML (error #418).
 */
export function compareNames(a: string, b: string): number {
    return collator.compare(a, b);
}
