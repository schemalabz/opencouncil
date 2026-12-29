import { runInThisContext } from 'node:vm'

/** The zones that the tests put the machine in: a server, a reader in Greece, a reader in Canada. */
export const MACHINE_ZONES = ['UTC', 'Europe/Athens', 'America/Toronto']

/**
 * Inside a test, `process.env` is a copy that jest makes, so a write to its
 * `TZ` has no effect on `Date`. This is the environment of the process itself.
 */
const { env } = runInThisContext('process') as NodeJS.Process

function setZone(timeZone: string | undefined) {
    if (timeZone === undefined) delete env.TZ
    else env.TZ = timeZone
}

/** The zone that `Date` reads now. A name in `TZ` can be an alias of it, and `TZ` can be absent. */
function currentZone(): string {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
}

/** Sets `TZ`, and throws when the runtime does not then read the zone `expected`. */
function moveTo(timeZone: string | undefined, expected: string) {
    setZone(timeZone)
    const actual = currentZone()
    if (actual !== expected) throw new Error(`The machine is in ${actual}, not in ${expected}`)
}

/** Runs `read` as on a machine in a time zone. */
export function inMachineZone<T>(timeZone: string, read: () => T): T {
    const original = env.TZ
    const originalZone = currentZone()
    try {
        moveTo(timeZone, timeZone)
        return read()
    } finally {
        moveTo(original, originalZone)
    }
}

/** Puts the machine in a time zone for the tests of the enclosing `describe`. */
export function onMachineIn(timeZone: string) {
    const original = env.TZ
    const originalZone = currentZone()
    beforeAll(() => moveTo(timeZone, timeZone))
    afterAll(() => moveTo(original, originalZone))
}
