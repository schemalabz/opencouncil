import * as z from 'zod';
import { ALLOWED_LOGO_CONTENT_TYPES } from '@/types/upload';
import { MAX_IMAGE_BYTES } from '@/lib/utils/imageUpload';
import { normalizeAda } from '@/lib/utils/ada';
import { vmsg } from './messages';

/**
 * A boolean that arrives as text: a FormData field or a query parameter.
 * It accepts zod's lists in any case: `true`/`1`/`yes`/`on`/`y`/`enabled` and
 * `false`/`0`/`no`/`off`/`n`/`disabled`. Any other value is a validation
 * error, not a silent `false`. The app's own senders send `true` and `false`.
 */
export const stringBoolean = z.stringbool();

/**
 * A boolean query flag: stringBoolean's lists, and an empty value (`?flag=`)
 * as false, as the routes read `?includeUnreleased=` before zod.
 */
export const queryFlag = z.stringbool({
    truthy: ['true', '1', 'yes', 'on', 'y', 'enabled'],
    falsy: ['false', '0', 'no', 'off', 'n', 'disabled', ''],
});

/**
 * A link that a person supplies and that we later render or fetch: http or
 * https only, so `javascript:`, `data:` and `ftp:` fail. It checks the
 * protocol only, not the host. `z.httpUrl()` also checks the host, and it
 * refuses Greek-script domains such as `δήμος.ελ`.
 */
export const webUrl = (params?: { error?: string }) => z.url({ protocol: /^https?$/, ...params });

/** A link that the server fetches itself (an image it copies): https only, as the fetch refuses anything else. */
export const httpsUrl = (params?: { error?: string }) => z.url({ protocol: /^https$/, ...params });

/**
 * An optional text field of a request that an empty string or null clears:
 * `''` becomes null, and an absent field stays absent.
 */
export const blankToNull = <T extends z.ZodType<string, string>>(field: T) => field
    .nullable()
    .optional()
    .transform((value): z.output<T> | null | undefined => (value === '' ? null : value));

/** A WGS84 latitude in degrees. */
export const latitude = z.number().min(-90).max(90);
/** A WGS84 longitude in degrees. */
export const longitude = z.number().min(-180).max(180);

// The catalog texts name the size limit and the logo types. messages.test.ts
// checks them against MAX_IMAGE_BYTES and ALLOWED_LOGO_CONTENT_TYPES.

/** The message of an image larger than MAX_IMAGE_BYTES. */
export const IMAGE_TOO_LARGE = vmsg('imageMaxSize');

/** An uploaded image of any type. */
export const imageFile = () => z.file()
    .max(MAX_IMAGE_BYTES, { error: IMAGE_TOO_LARGE });

/** An uploaded logo of a city or a party: only the types in ALLOWED_LOGO_CONTENT_TYPES. */
export const logoFile = (params?: { error?: string }) => z.file(params)
    .mime([...ALLOWED_LOGO_CONTENT_TYPES], { error: vmsg('logoType') })
    .max(MAX_IMAGE_BYTES, { error: vmsg('logoMaxSize') });

/**
 * In a superRefine, report every entry that shares a key with an earlier
 * entry, at `[...path, index, field]`. `keysOf` gives all keys of an entry:
 * a topic is found by its name and by its English name.
 */
export function refuseDuplicateKeys<E>(ctx: z.RefinementCtx, entries: E[], options: {
    path: PropertyKey[];
    field: string;
    keysOf: (entry: E) => string[];
    message: (entry: E, firstIndex: number) => string;
}): void {
    const firstIndex = new Map<string, number>();
    entries.forEach((entry, index) => {
        const keys = options.keysOf(entry);
        const first = keys.map(key => firstIndex.get(key)).find(i => i !== undefined);
        if (first !== undefined) {
            ctx.addIssue({ code: 'custom', path: [...options.path, index, options.field], message: options.message(entry, first) });
            return;
        }
        keys.forEach(key => firstIndex.set(key, index));
    });
}

/**
 * A Diavgeia ΑΔΑ that a person typed, brought to Diavgeia's own form
 * (normalizeAda). The value reaches the Diavgeia client on the task server,
 * so a value that is not an ΑΔΑ fails here.
 */
export const diavgeiaAda = () => z.string().transform((value, ctx) => {
    const ada = normalizeAda(value);
    if (ada === null) {
        ctx.addIssue({ code: 'custom', message: `${value} is not an ΑΔΑ` });
        return z.NEVER;
    }
    return ada;
});
