/** What a subject page offers to follow: the topic and the place of the subject. */
export interface SubjectInterest<T extends { id: string } = { id: string }, P extends { text: string } = { text: string }> {
    topic: T | null;
    location: P | null;
}

/**
 * What there is to follow in a subject. A retired topic gets no new subjects,
 * and the signup does not list it.
 */
export function subjectInterest<T extends { id: string; deprecated: boolean }, P extends { text: string }>(
    { topic, location }: { topic: T | null; location: P | null },
): SubjectInterest<T, P> {
    return { topic: topic?.deprecated ? null : topic, location };
}

interface Followed {
    topics: readonly { id: string }[];
    locations: readonly { text: string }[];
}

/**
 * What a reader's choice lacks of a subject. The subject card, the signup and
 * the save read this one rule, so the card never offers what the save skips.
 *
 * A saved preference with no topic means every topic (rule 5 of
 * matchUsersToSubjects). One topic added to it would narrow it to that topic,
 * so nothing is missing there. A signup that is not saved yet has made no such
 * choice: pass `saved: false`.
 *
 * A place is the same place when its text is the same.
 */
export function missingInterest<T extends { id: string }, P extends { text: string }>(
    followed: Followed,
    subject: SubjectInterest<T, P>,
    { saved }: { saved: boolean },
): SubjectInterest<T, P> {
    const { topic, location } = subject;
    const everyTopic = saved && followed.topics.length === 0;
    return {
        topic: topic && !everyTopic && !followed.topics.some(({ id }) => id === topic.id) ? topic : null,
        location: location && !followed.locations.some(({ text }) => text === location.text) ? location : null,
    };
}
