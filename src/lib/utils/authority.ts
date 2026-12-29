import type { AdministrativeBodyType, AuthorityType, DocumentKind } from '@prisma/client';

/**
 * The rules that depend on the kind of local authority (#993). A `City` row
 * holds an authority, not a town: a municipality (δήμος) or a region
 * (περιφέρεια). The two share every table, so the kind is a column of the row.
 *
 * The rules of the data are functions in this file: which bodies an authority
 * has, the official name that the city form proposes, and the forms of that
 * name inside a sentence. The texts that differ stay next to their readers:
 * the `.municipality`/`.region` message pairs read through
 * {@link authorityKey}, the body type labels in
 * src/lib/utils/administrativeBodies.ts, and the role titles in
 * src/lib/utils/roles.ts (CITY_HEAD_TITLE, INDEPENDENT_MEMBER_LABEL,
 * DEPUTY_HEAD_TITLES).
 *
 * Type-only Prisma imports, so this is safe in client components too.
 */

export function isRegion(city: { authorityType: AuthorityType } | null | undefined): boolean {
    return city?.authorityType === 'region';
}

/**
 * The variant of a message that names the authority. Greek and Serbian inflect
 * the noun with its article ("για τον δήμο", "για την περιφέρεια"), so each
 * message carries one form for each kind and the city picks one.
 *
 * The leaf is the enum value. translation-key-references.test.ts reads a
 * `t(authorityKey('x', city))` call as a reference to one leaf for each value
 * of the enum, so a kind with no text fails there and not on a page.
 */
export function authorityKey(key: string, city: { authorityType: AuthorityType }): string {
    return `${key}.${city.authorityType}`;
}

/**
 * The body types of a region: the regional council and its committees. A
 * region has no communities and no youth council.
 *
 * A const array: translation-key-references.test.ts reads from it the members
 * of the two message groups that name the bodies of a region.
 */
export const REGION_BODY_TYPES = ['council', 'committee'] as const satisfies readonly AdministrativeBodyType[];

/** The body types each kind of authority may have. Null is every type. */
const BODY_TYPES: Record<AuthorityType, readonly AdministrativeBodyType[] | null> = {
    municipality: null,
    region: REGION_BODY_TYPES,
};

/** Whether an authority of this kind may have a body of this type. */
export function authorityAllowsBodyType(city: { authorityType: AuthorityType }, type: AdministrativeBodyType): boolean {
    const allowed = BODY_TYPES[city.authorityType];
    return allowed === null || allowed.includes(type);
}

/** The text of the error for a body type that an authority of this kind may not have. */
export function bodyTypeRefusal(city: { authorityType: AuthorityType }, type: AdministrativeBodyType): string {
    return `A ${city.authorityType} has no administrative body of type ${type}`;
}

/**
 * Whether each meeting of an authority of this kind must name its body.
 *
 * A meeting with no body reads as a meeting of the council everywhere: on the
 * pages, and in the task backend, which names the council in its prompts. A
 * municipality has such meetings from the time before the bodies. A region
 * has several committees, and a committee meeting with no body would read as a
 * meeting of the regional council, so a region has no such meeting.
 */
export function authorityRequiresMeetingBody(city: { authorityType: AuthorityType }): boolean {
    return isRegion(city);
}

/**
 * Whether the platform builds this document for an authority of this kind.
 *
 * The minutes hold municipal law: the mayor attends the council and has no
 * vote, and the document prints the line of the mayor. Nobody checked the rule
 * for the head of a region yet (#993, task 8), so a region gets no minutes: no
 * preview, no DOCX and no email to its back office.
 */
export function authorityHasDocument(city: { authorityType: AuthorityType }, kind: DocumentKind): boolean {
    return kind !== 'minutes' || !isRegion(city);
}

/**
 * Whether a person must review the kind that the invitation of a meeting of
 * an authority of this kind gives.
 *
 * The task backend reads the kind with the rules of the municipal law for a
 * municipality. Nobody checked the equivalent rules for a regional council
 * yet (opencouncil-tasks#124, task 5), so its rules for a region give each kind
 * by its purpose only. The kind of a region meeting is still written, because
 * the name of the meeting comes from it, and the admins get a note to review it.
 */
export function authorityMeetingKindNeedsReview(city: { authorityType: AuthorityType }): boolean {
    return isRegion(city);
}

/** The word that opens the official name of each kind of authority, with its forms in Greek. */
const OFFICIAL_NAME: Record<AuthorityType, { own: string; accusative: string; genitive: string; feminine: boolean; en: string }> = {
    municipality: { own: 'Δήμος', accusative: 'Δήμο', genitive: 'Δήμου', feminine: false, en: 'Municipality of' },
    region: { own: 'Περιφέρεια', accusative: 'Περιφέρεια', genitive: 'Περιφέρειας', feminine: true, en: 'Region of' },
};

/**
 * The official names that the city form proposes from the short name: "Δήμος
 * Χανιά", "Region of Thessalia". A proposal only: Greek puts the place in the
 * genitive ("Δήμος Χανίων"), so a person corrects it.
 */
export function proposedOfficialName(authorityType: AuthorityType, name: string): string {
    return `${OFFICIAL_NAME[authorityType].own} ${name}`;
}

export function proposedOfficialNameEn(authorityType: AuthorityType, latinName: string): string {
    return `${OFFICIAL_NAME[authorityType].en} ${latinName}`;
}

/** The name of an authority inside a Greek sentence. */
export interface AuthorityNameForms {
    accusative: string;
    genitive: string;
    feminine: boolean;
}

function nameForms({ accusative, genitive, feminine }: typeof OFFICIAL_NAME[AuthorityType], place: string): AuthorityNameForms {
    return { accusative: `${accusative} ${place}`, genitive: `${genitive} ${place}`, feminine };
}

/**
 * The forms of a name that opens with the word of its kind, in the nominative
 * («Δήμος Αθηναίων») or in the accusative («Δήμο Αθηναίων»). Only that word
 * changes: the place after it is in the genitive already. Null for a name that
 * opens with no such word.
 */
function openingWordForms(name: string): AuthorityNameForms | null {
    for (const kind of Object.values(OFFICIAL_NAME)) {
        const word = [kind.own, kind.accusative].find(form => name.startsWith(`${form} `));
        if (word) return nameForms(kind, name.slice(word.length + 1));
    }
    return null;
}

/**
 * The official name (`City.name_municipality`) inside a Greek sentence:
 * «Δήμος Αθηναίων» gives «Δήμο Αθηναίων» and «Δήμου Αθηναίων».
 *
 * The word that opens the name gives the kind. `authorityType` gives it for a
 * name that has no such word («Χαλανδρίου»), and the forms then add the word.
 *
 * The caller writes the article for `feminine`, because the texts differ
 * («για το Δήμο», «στον Δήμο»).
 */
export function officialNameForms(officialName: string, authorityType: AuthorityType): AuthorityNameForms {
    return openingWordForms(officialName) ?? nameForms(OFFICIAL_NAME[authorityType], officialName);
}

/**
 * The recipient of an offer (`Offer.recipientName`) inside a Greek sentence. A
 * person types this name, in the nominative or in the accusative, and it can be
 * a name of another kind («Σύνδεσμος Δήμων»): that name stays as it is.
 */
export function recipientNameForms(recipientName: string): AuthorityNameForms {
    return openingWordForms(recipientName) ?? { accusative: recipientName, genitive: recipientName, feminine: false };
}
