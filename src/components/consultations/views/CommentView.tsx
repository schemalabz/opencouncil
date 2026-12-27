"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Mail } from "lucide-react";
import { Link } from "@/i18n/routing";
import { captureEvent } from "@/lib/analytics/capture";
import { captureConsultationNextStep } from "../analytics";
import { cn } from "@/lib/utils";
import type { ConsultationCommentWithUpvotes } from "@/lib/db/consultations";
import type { EntityDisplay } from "../entityDisplay";
import type { CommentSend, ConfirmedPendingComment, PendingCommentConfirmation, UnsentField, UnsentInput } from "../types";
import { buildConsultationUrl } from "../consultationUrl";
import CommentList, { type CommentListProps } from "./CommentList";
import { cardClass, Dot, headingClass, inputClass, pageClass, primaryButtonClass, SectionLabel, textareaClass, textLinkClass, navigateTo, ViewHeader, ViewLink } from "./ui";

export interface CommentViewProps {
    display: EntityDisplay;
    /** The form reads what the reader typed from here when it opens, and writes each change back. */
    unsent: UnsentInput;
    /** The state of this item's last send, which the page holds: it outlives the form. */
    send: CommentSend | null;
    onSend: (entityId: string, send: CommentSend) => void;
    hasUnsentComment: CommentListProps['hasUnsentComment'];
    backHref: string;
    consultationId: string;
    cityId: string;
    active: boolean;
    /** What opening the comment's confirmation link did, when the reader arrived from it. */
    confirmation: ConfirmedPendingComment | null;
    /** Where the municipality's notifications signup is, offered once the comment is in. */
    notificationsHref: string;
    cityHref: string;
    municipalityName?: string;
    /** Whether the reader administers the city: the comments below get the response controls. */
    canRespond?: boolean;
    /** The reader's account, read on the server: the session hook has no user until it loads. */
    currentUserId?: string;
    comments: ConsultationCommentWithUpvotes[];
    onUpvoted: CommentListProps['onUpvoted'];
    onDeleted: CommentListProps['onDeleted'];
    onResponded: CommentListProps['onResponded'];
}

const SEND_FAILED = 'Κάτι πήγε στραβά. Δοκιμάστε ξανά σε λίγο.';

const CONFIRMATION_PROBLEM: Record<Exclude<PendingCommentConfirmation, 'published'>, string> = {
    expired: 'Ο σύνδεσμος έληξε: ισχύει 24 ώρες. Γράψτε το σχόλιο ξανά παρακάτω.',
    'not-found': 'Δεν βρήκαμε το σχόλιο που επιβεβαιώνετε. Γράψτε το ξανά παρακάτω.',
    unavailable: 'Δεν μπορέσαμε να δημοσιεύσουμε το σχόλιο αυτή τη στιγμή.',
};

/** A form field whose value outlives the form. */
function useUnsentField(unsent: UnsentInput, field: UnsentField): [string, (value: string) => void] {
    const [value, setValue] = useState(() => unsent.get(field) ?? '');
    return [value, next => {
        unsent.set(field, next);
        setValue(next);
    }];
}

/**
 * The comment form for one place, chapter or article. A signed-in reader's comment goes live at once;
 * anyone else leaves a name and an email, and the comment goes live when they open the link we send.
 */
export default function CommentView({ display, unsent, send, onSend, hasUnsentComment, backHref, consultationId, cityId, active, confirmation, notificationsHref, cityHref, municipalityName, canRespond, currentUserId, comments, onUpvoted, onDeleted, onResponded }: CommentViewProps) {
    const router = useRouter();
    const { data: session, status } = useSession();
    const signedIn = status === 'authenticated' && !!session?.user;
    const textField: UnsentField = `text:${display.id}`;
    const [text, setText] = useUnsentField(unsent, textField);
    const [name, setName] = useUnsentField(unsent, 'name');
    const [email, setEmail] = useUnsentField(unsent, 'email');
    const submitting = send?.kind === 'sending';
    // Once the link has done its work, `pending` leaves the URL, so a reload or a shared link does not
    // repeat it. When the regulation could not be reached it stays, so a reload tries again.
    const result = confirmation?.result ?? null;
    useEffect(() => {
        if (result && result !== 'unavailable') {
            navigateTo(buildConsultationUrl('', { view: 'comment', entityId: display.id }), { replace: true });
        }
    }, [result, display.id]);

    // The comment is in (published now, or waiting for its email): the reader's next step.
    const commentIsIn = send?.kind === 'published' || send?.kind === 'pending' || result === 'published';
    const nextStep = (target: 'notifications' | 'city' | 'another_place') =>
        captureConsultationNextStep({ consultation_id: consultationId, city_id: cityId, target });
    // `municipalityName` is the full name, "Δήμος Παπάγου - Χολαργού".
    const municipality = municipalityName ? `ο ${municipalityName}` : 'ο Δήμος';

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (!text.trim() || submitting) return;
        const fail = (message: string) => onSend(display.id, { kind: 'error', message });
        onSend(display.id, { kind: 'sending' });
        let response: Response;
        try {
            response = await fetch(`/api/consultations/${consultationId}/comments`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    cityId,
                    entityType: display.commentType,
                    entityId: display.id,
                    body: text,
                    ...(signedIn ? {} : { name, email }),
                }),
            });
        } catch {
            fail(SEND_FAILED); // no connection
            return;
        }
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            fail(data.error === 'A valid email is required' ? 'Ελέγξτε το email σας.' : SEND_FAILED);
            return;
        }
        if (response.status === 202 && data.emailSent === false) {
            // The server kept nothing it could confirm, so the form stays filled in for another try.
            fail('Δεν μπορέσαμε να στείλουμε το email επιβεβαίωσης. Ελέγξτε τη διεύθυνση και πατήστε ξανά «Αποστολή στον Δήμο».');
            return;
        }
        unsent.delete(textField);
        onSend(display.id, response.status === 202 ? { kind: 'pending', email: email.trim() } : { kind: 'published' });
        captureEvent('consultation_comment_submitted', {
            consultation_id: consultationId,
            city_id: cityId,
            entity_type: display.commentType,
            pending: response.status === 202,
        });
        if (response.status !== 202) router.refresh();
    };

    return (
        <div className={pageClass}>
            <ViewHeader backHref={backHref} title="Το σχόλιό σας" />
            <div className="flex flex-col gap-4 px-4 pb-8 pt-4">
                {result === 'published' && (
                    <div role="status" className="flex items-start gap-3 rounded-2xl bg-green-50 p-4 text-green-900">
                        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                        <p className="text-[17px]">Το σχόλιό σας δημοσιεύτηκε και στάλθηκε στον Δήμο. Ευχαριστούμε.</p>
                    </div>
                )}
                {confirmation && result && result !== 'published' && (
                    <div role="status" className="flex items-start gap-3 rounded-2xl bg-[#fff7ed] p-4 text-[#431407]">
                        <Mail className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                        <p className="text-[17px]">
                            {CONFIRMATION_PROBLEM[result]}
                            {result === 'unavailable' && (
                                <>
                                    {' '}
                                    {/* A full page load, so that the server opens the confirmation link again. */}
                                    <a href={`?${new URLSearchParams({ view: 'comment', entity: display.id, pending: confirmation.pendingId })}`} className={textLinkClass}>
                                        Δοκιμάστε ξανά
                                    </a>
                                </>
                            )}
                        </p>
                    </div>
                )}

                <div className={cn(cardClass, "flex items-center gap-3 px-4 py-3")}>
                    <Dot color={display.color} />
                    <div className="text-[15px] leading-snug">
                        <div className="font-semibold">{display.where ?? display.what}</div>
                        {display.where && <div className="text-stone-600">{display.what}</div>}
                    </div>
                </div>

                {!active ? (
                    <p className={cn(cardClass, "p-4 text-[17px] text-stone-700")}>Η διαβούλευση έχει λήξει. Δεν δεχόμαστε πια σχόλια.</p>
                ) : send?.kind === 'published' ? (
                    <div role="status" className="flex items-start gap-3 rounded-2xl bg-green-50 p-4 text-green-900">
                        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                        <p className="text-[17px]">Το σχόλιό σας δημοσιεύτηκε και στάλθηκε στον Δήμο.</p>
                    </div>
                ) : send?.kind === 'pending' ? (
                    <div role="status" className="flex items-start gap-3 rounded-2xl bg-[#fff7ed] p-4 text-[#431407]">
                        <Mail className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                        <p className="text-[17px]">Σχεδόν έτοιμο. Σας στείλαμε email στο <strong>{send.email}</strong>. Πατήστε τον σύνδεσμο μέσα σε 24 ώρες για να δημοσιευτεί το σχόλιο.</p>
                    </div>
                ) : (
                    <form onSubmit={submit} className="flex flex-col gap-4">
                        <div className="flex flex-col gap-2">
                            <label htmlFor="comment-text" className="text-[17px] font-semibold">Τι θα θέλατε να αλλάξει, ή να μείνει όπως είναι;</label>
                            <textarea
                                id="comment-text"
                                required
                                rows={6}
                                maxLength={5000}
                                readOnly={submitting}
                                value={text}
                                onChange={(e) => setText(e.target.value)}
                                placeholder="Γράψτε ελεύθερα, όπως θα το λέγατε σε έναν γείτονα."
                                className={textareaClass}
                            />
                        </div>
                        {signedIn ? (
                            <p className="text-[15px] text-stone-600">Σχολιάζετε ως <strong>{session?.user?.name || session?.user?.email}</strong>.</p>
                        ) : (
                            <>
                                <div className="flex flex-col gap-2">
                                    <label htmlFor="comment-name" className="text-[15px] font-semibold">Το όνομά σας</label>
                                    <input id="comment-name" required autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />
                                </div>
                                <div className="flex flex-col gap-2">
                                    <label htmlFor="comment-email" className="text-[15px] font-semibold">Το email σας</label>
                                    <input id="comment-email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} />
                                    <p className="text-[15px] leading-snug text-stone-600">Θα σας στείλουμε έναν σύνδεσμο για να επιβεβαιώσετε το σχόλιο. Χωρίς κωδικούς, χωρίς εγγραφή.</p>
                                </div>
                            </>
                        )}
                        {send?.kind === 'error' && <p role="alert" className="text-[15px] font-semibold text-red-700">{send.message}</p>}
                        <button type="submit" disabled={submitting || !text.trim()} className={primaryButtonClass}>
                            {submitting ? 'Αποστολή…' : 'Αποστολή στον Δήμο'}
                        </button>
                        <p className="text-[13px] leading-relaxed text-stone-600">
                            Το σχόλιο δημοσιεύεται εδώ με το όνομά σας και στέλνεται στον Δήμο μαζί με το email σας. Μπορείτε να το διαγράψετε όποτε θέλετε.
                        </p>
                    </form>
                )}

                {commentIsIn && (
                    <section aria-label="Και τώρα;" className={cn(cardClass, "flex flex-col gap-3 p-5")}>
                        <h2 className={cn(headingClass, "text-xl!")}>Και τώρα;</h2>
                        <p className="text-[17px] leading-relaxed text-stone-700">
                            Όταν κλείσει η διαβούλευση, {municipality} θα συζητήσει το σχέδιο. Ο Νότης, ο ψηφιακός ενημερωμένος γείτονας του OpenCouncil, σας ενημερώνει όταν συζητιέται ή αποφασίζεται κάτι για τα θέματα και τις περιοχές που διαλέγετε.
                        </p>
                        <Link href={notificationsHref} onClick={() => nextStep('notifications')} className={cn(primaryButtonClass, "no-underline hover:no-underline")}>
                            Θέλω ενημερώσεις
                        </Link>
                        <p className="-mt-1 text-[13px] leading-snug text-stone-600">Email, WhatsApp ή SMS · Τις περισσότερες εβδομάδες, τίποτα.</p>
                        <div className="flex flex-col gap-2 pt-1 text-[17px]">
                            <Link href={cityHref} onClick={() => nextStep('city')} className={textLinkClass}>Τι άλλο συζητά {municipality}</Link>
                            <ViewLink href={backHref} onClick={() => nextStep('another_place')} className={textLinkClass}>Σχολιάστε και άλλο σημείο</ViewLink>
                        </div>
                    </section>
                )}

                {comments.length > 0 && (
                    <section id="comments" className="flex flex-col gap-3 pt-2" aria-label="Σχόλια εδώ">
                        <SectionLabel>Τι έχουν πει άλλοι εδώ ({comments.length})</SectionLabel>
                        <CommentList
                            comments={comments}
                            currentUserId={currentUserId}
                            hasUnsentComment={hasUnsentComment}
                            municipalityName={municipalityName}
                            canRespond={canRespond}
                            onUpvoted={onUpvoted}
                            onDeleted={onDeleted}
                            onResponded={onResponded}
                        />
                    </section>
                )}
            </div>
        </div>
    );
}
