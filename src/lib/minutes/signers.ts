// Who signs the minutes of a meeting (#1050): the secretary and the person who
// presided (Law 5314/2026, art. 132 and art. 147). This module reads no database.
import { presiderOf, type FixedSentenceValues } from './fixedSentences';
import type { MinutesSigners, MissingValue } from './types';

export interface SignerValues extends Pick<FixedSentenceValues, 'presidentName' | 'standIn'> {
    /**
     * The member with the role «Γραμματέας» on the body on the date of the
     * meeting, as the roster holds the name. Null for a body with no such role.
     */
    secretaryOfRoster: string | null;
    /** `AdministrativeBody.secretaryName`: the secretary of a body whose secretary is not a member. */
    storedSecretaryName: string | null;
}

/**
 * The signers of the minutes. The person who presided has the title of the
 * start sentence (`presiderOf`): «Ο Προεδρεύων» or «Η Προεδρεύουσα» when
 * another person presided, else «Ο Πρόεδρος» or «Η Πρόεδρος». The secretary is
 * the member with the role, else the stored name. The title of the secretary
 * is «Γραμματέας» for each body, with no article: a stored name is free text,
 * so the minutes do not read a gender from it.
 */
export function buildSigners(values: SignerValues): MinutesSigners {
    const missing: MissingValue[] = [];

    const secretaryName = values.secretaryOfRoster?.trim() || values.storedSecretaryName?.trim() || null;
    if (!secretaryName) missing.push('secretary');

    const presider = presiderOf(values);
    if ('missing' in presider) missing.push(presider.missing);

    return {
        secretary: secretaryName ? { title: 'Γραμματέας', name: secretaryName } : null,
        presiding: 'missing' in presider
            ? null
            : { title: `${presider.feminine ? 'Η' : 'Ο'} ${presider.title}`, name: presider.name },
        missing,
    };
}
