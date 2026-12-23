import type { AdministrativeBodyType, AuthorityType, DocumentKind } from '@prisma/client';

/**
 * The rules that depend on the kind of local authority (#993). A `City` row
 * holds an authority, not a town: a municipality (δήμος) or a region
 * (περιφέρεια). The two share every table, so the kind is a column of the row.
 *
 * The rules of the data are functions in this file: which bodies an authority
 * has, and the official name that the city form proposes. The texts that
 * differ stay next to their readers: the `.municipality`/`.region` message
 * pairs read through {@link authorityKey}, the body type labels in
 * src/lib/utils/administrativeBodies.ts, and the role titles in
 * src/lib/utils/roles.ts (CITY_HEAD_TITLE, INDEPENDENT_MEMBER_LABEL,
 * DEPUTY_HEAD_TITLES).
 *
 * Some Greek texts are not in the message catalogs: the offer letter, the
 * usage report, the consultation pages. They take the noun of the authority
 * from {@link AUTHORITY_FORMS_EL}.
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

/** The word that opens the official name of each kind of authority. */
const OFFICIAL_NAME: Record<AuthorityType, { own: string; en: string }> = {
    municipality: { own: 'Δήμος', en: 'Municipality of' },
    region: { own: 'Περιφέρεια', en: 'Region of' },
};

/** The kinds of authority, in the order that a list shows them. */
export const AUTHORITY_TYPES = Object.keys(OFFICIAL_NAME) as AuthorityType[];

/** Narrow an unvalidated value — a URL parameter — to a kind of authority. */
export function toAuthorityType(value: string | undefined): AuthorityType | undefined {
    return AUTHORITY_TYPES.find(type => type === value);
}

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

export type GreekCase = 'nominative' | 'genitive' | 'accusative';

type AuthorityFormsEl = {
    /** The definite article of the noun: "ο", "του", "τον". */
    article: Record<GreekCase, string>;
    /** The noun in lower case: "δήμος", "δήμου", "δήμο". */
    noun: Record<GreekCase, string>;
    /** "this", for the accusative: "αυτόν τον δήμο", "αυτή την περιφέρεια". */
    thisAccusative: string;
    /** The people that the authority serves. A region has "πολίτες": Greek has no word for the residents of a region. */
    residents: string;
    /** The adjective of the council, in the genitive: "του δημοτικού συμβουλίου". */
    councilAdjectiveGenitive: string;
};

/**
 * The Greek forms of the noun of each kind of authority. Greek inflects the
 * noun and its article, and the two kinds differ in gender, so a text cannot
 * put one word in place of the other.
 */
export const AUTHORITY_FORMS_EL: Record<AuthorityType, AuthorityFormsEl> = {
    municipality: {
        article: { nominative: 'ο', genitive: 'του', accusative: 'τον' },
        noun: { nominative: 'δήμος', genitive: 'δήμου', accusative: 'δήμο' },
        thisAccusative: 'αυτόν',
        residents: 'δημότες',
        councilAdjectiveGenitive: 'δημοτικού',
    },
    region: {
        article: { nominative: 'η', genitive: 'της', accusative: 'την' },
        noun: { nominative: 'περιφέρεια', genitive: 'περιφέρειας', accusative: 'περιφέρεια' },
        thisAccusative: 'αυτή',
        residents: 'πολίτες',
        councilAdjectiveGenitive: 'περιφερειακού',
    },
};

/** The text with a capital first letter, for a form that opens a sentence: "Η Περιφέρεια Αττικής απάντησε". */
export function withCapital(text: string): string {
    return text.charAt(0).toLocaleUpperCase('el') + text.slice(1);
}

/**
 * The Greek noun of a kind of authority with its article: "τον δήμο",
 * "της Περιφέρειας". `capital` gives the noun a capital letter, for a text
 * that means one authority ("στάλθηκε στον Δήμο"). `article: false` gives the
 * noun alone, for a label.
 */
export function authorityNounEl(
    authorityType: AuthorityType,
    grammaticalCase: GreekCase,
    { capital = false, article = true }: { capital?: boolean; article?: boolean } = {}
): string {
    const forms = AUTHORITY_FORMS_EL[authorityType];
    const noun = capital ? withCapital(forms.noun[grammaticalCase]) : forms.noun[grammaticalCase];
    return article ? `${forms.article[grammaticalCase]} ${noun}` : noun;
}

/**
 * "To the authority", as one word with its article: "στον Δήμο", "στην
 * Περιφέρεια". Greek joins the preposition to the article, so the text cannot
 * write the preposition by itself.
 */
export function toAuthorityEl(authorityType: AuthorityType, options: { capital?: boolean } = {}): string {
    return `σ${authorityNounEl(authorityType, 'accusative', options)}`;
}

/**
 * The official name of a Greek authority with its article, in a case: "ο
 * Δήμος Χανίων", "του Δήμου Χανίων", "την Περιφέρεια Αττικής".
 *
 * The official name opens with the noun in the nominative ("Δήμος Χανίων").
 * A text that writes it after "για το Δήμο" gives "για το Δήμο Δήμος Χανίων",
 * so this function inflects the first word. A name that does not open with
 * the noun gets the noun before it ("τον Δήμο Χανιά"): the sentence stays a
 * sentence, and the name stays as the record has it.
 */
export function officialNameEl(
    city: { authorityType: AuthorityType; name_municipality: string },
    grammaticalCase: GreekCase,
    { article = true }: { article?: boolean } = {}
): string {
    const opening = `${OFFICIAL_NAME[city.authorityType].own} `;
    const place = city.name_municipality.startsWith(opening)
        ? city.name_municipality.slice(opening.length)
        : city.name_municipality;
    return `${authorityNounEl(city.authorityType, grammaticalCase, { capital: true, article })} ${place}`;
}

/**
 * The name of an authority in a Greek text that wrote "Δήμος {short name}"
 * before regions: "τον Δήμο Χανιά". A municipality keeps that text. The short
 * name of a region is the name of an area ("Αττική"), so a region reads by
 * its official name: "την Περιφέρεια Αττικής".
 */
export function authorityWithShortNameEl(
    city: { authorityType: AuthorityType; name_municipality: string },
    shortName: string,
    grammaticalCase: GreekCase,
    { article = true }: { article?: boolean } = {}
): string {
    return isRegion(city)
        ? officialNameEl(city, grammaticalCase, { article })
        : `${authorityNounEl(city.authorityType, grammaticalCase, { capital: true, article })} ${shortName}`;
}
