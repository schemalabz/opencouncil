/**
 * The `logger` for every Anthropic client of the app and of Notis.
 *
 * The SDK passes the request, the response or a stream chunk as the extra
 * arguments of a log call, and they can hold what a person wrote. The console
 * gets the message only, at every level, so ANTHROPIC_LOG=debug is safe too.
 */
export const messageOnlyLogger = {
    error: (message: string) => console.error(`[anthropic] ${message}`),
    warn: (message: string) => console.warn(`[anthropic] ${message}`),
    info: (message: string) => console.info(`[anthropic] ${message}`),
    debug: (message: string) => console.debug(`[anthropic] ${message}`),
}
