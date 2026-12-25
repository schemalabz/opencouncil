import * as React from 'react';
import { Section, Heading, Text, Button } from '@react-email/components';
import { BaseTemplate } from '../components/BaseTemplate';
import type { AuthorityType } from '@prisma/client';
import { DEFAULT_LOCALE, type AppLocale } from '@/i18n/config';
import { toAuthorityEl } from '@/lib/utils/authority';
import { emailCopy } from '../copy';

/**
 * Copy for the magic-link email, per locale.
 *
 * A local table rather than a next-intl catalog because `next-intl/server`
 * imports `next/headers` at module top level (`server/react-server/RequestLocale.js`,
 * pulled in statically by `getConfig`), and this template is rendered from
 * `auth.config.ts`, which `proxy.ts` reaches. Passing an explicit locale to
 * `getTranslations` would skip `getRequestLocale()` at runtime, but the import is
 * unconditional, so the module graph is the problem rather than the call.
 *
 * Note this is *not* about `fs`: Next 16 runs the proxy on the Node runtime.
 *
 * Keyed by `AppLocale` so a new locale fails compilation here until its copy
 * exists — though in practice only realm default locales are reachable, see
 * `localeForRequest`.
 */
const COPY: Record<AppLocale, {
    subject: string;
    heading: string;
    body: string;
    cta: string;
    disclaimer: string;
}> = {
    el: {
        subject: 'Συνδεθείτε στο OpenCouncil',
        heading: 'Καλώς ήρθατε στο OpenCouncil',
        body: 'Πατήστε το παρακάτω κουμπί για να συνδεθείτε στο λογαριασμό σας.',
        cta: 'Σύνδεση',
        disclaimer: 'Αν δεν ζητήσατε εσείς αυτό το email, μπορείτε να το αγνοήσετε με ασφάλεια.',
    },
    en: {
        subject: 'Sign in to OpenCouncil',
        heading: 'Welcome to OpenCouncil',
        body: 'Click the button below to sign in to your account.',
        cta: 'Sign in',
        disclaimer: "If you didn't request this email, you can safely ignore it.",
    },
    fr: {
        subject: 'Connectez-vous à OpenCouncil',
        heading: 'Bienvenue sur OpenCouncil',
        body: 'Cliquez sur le bouton ci-dessous pour vous connecter à votre compte.',
        cta: 'Se connecter',
        disclaimer: "Si vous n'êtes pas à l'origine de cette demande, vous pouvez ignorer cet e-mail.",
    },
    sr: {
        subject: 'Пријавите се на OpenCouncil',
        heading: 'Добро дошли на OpenCouncil',
        body: 'Кликните на дугме испод да бисте се пријавили на свој налог.',
        cta: 'Пријавите се',
        disclaimer: 'Уколико сте грешком примили ову поруку, можете је слободно занемарити.',
    },
    'sr-Latn': {
        subject: 'Prijavite se na OpenCouncil',
        heading: 'Dobro došli na OpenCouncil',
        body: 'Kliknite na dugme ispod da biste se prijavili na svoj nalog.',
        cta: 'Prijavite se',
        disclaimer: 'Ukoliko ste greškom primili ovu poruku, možete je slobodno zanemariti.',
    },
};

/** "To the authority" in each locale: the comment goes to a municipality or to a region. */
const TO_AUTHORITY: Record<AppLocale, Record<AuthorityType, string>> = {
    el: { municipality: toAuthorityEl('municipality', { capital: true }), region: toAuthorityEl('region', { capital: true }) },
    en: { municipality: 'to the municipality', region: 'to the region' },
    fr: { municipality: 'à la municipalité', region: 'à la région' },
    sr: { municipality: 'општини', region: 'региону' },
    'sr-Latn': { municipality: 'opštini', region: 'regionu' },
};

/**
 * The same email when the link publishes a comment the reader wrote while signed out
 * (submitPendingConsultationComment): they asked to comment, not to sign in.
 */
const confirmCommentCopy = (authorityType: AuthorityType): typeof COPY => ({
    el: {
        subject: 'Επιβεβαιώστε το σχόλιό σας',
        heading: 'Ένα βήμα ακόμη',
        body: `Πατήστε το κουμπί για να δημοσιευτεί το σχόλιό σας στη διαβούλευση και να σταλεί ${TO_AUTHORITY.el[authorityType]}.`,
        cta: 'Δημοσίευση σχολίου',
        disclaimer: 'Αν δεν γράψατε εσείς σχόλιο, αγνοήστε αυτό το email. Τίποτα δεν θα δημοσιευτεί.',
    },
    en: {
        subject: 'Confirm your comment',
        heading: 'One more step',
        body: `Click the button to publish your comment on the consultation and send it ${TO_AUTHORITY.en[authorityType]}.`,
        cta: 'Publish comment',
        disclaimer: "If you didn't write a comment, ignore this email. Nothing will be published.",
    },
    fr: {
        subject: 'Confirmez votre commentaire',
        heading: 'Encore une étape',
        body: `Cliquez sur le bouton pour publier votre commentaire dans la consultation et l’envoyer ${TO_AUTHORITY.fr[authorityType]}.`,
        cta: 'Publier le commentaire',
        disclaimer: "Si vous n'avez pas écrit de commentaire, ignorez cet e-mail. Rien ne sera publié.",
    },
    sr: {
        subject: 'Потврдите свој коментар',
        heading: 'Још један корак',
        body: `Кликните на дугме да бисте објавили коментар у јавној расправи и послали га ${TO_AUTHORITY.sr[authorityType]}.`,
        cta: 'Објави коментар',
        disclaimer: 'Ако нисте написали коментар, занемарите ову поруку. Ништа неће бити објављено.',
    },
    'sr-Latn': {
        subject: 'Potvrdite svoj komentar',
        heading: 'Još jedan korak',
        body: `Kliknite na dugme da biste objavili komentar u javnoj raspravi i poslali ga ${TO_AUTHORITY['sr-Latn'][authorityType]}.`,
        cta: 'Objavi komentar',
        disclaimer: 'Ako niste napisali komentar, zanemarite ovu poruku. Ništa neće biti objavljeno.',
    },
});

/** What the confirmation email needs from the pending comment that its link publishes. */
export interface PendingCommentForEmail {
    /** The comment as plain text, so the reader sees what they confirm. */
    quote: string;
    /** The kind of the authority that runs the consultation: the email names where the comment goes. */
    authorityType: AuthorityType;
}

export type AuthEmailPurpose = 'signIn' | 'confirmComment';

/**
 * What a magic link is for, read from where it lands: a consultation comment view that names a
 * `pending` comment is the link that publishes it. Anything else, or an unreadable link, is a sign-in.
 */
export function authEmailPurpose(magicLinkUrl: string): AuthEmailPurpose {
    try {
        const callbackUrl = new URL(magicLinkUrl).searchParams.get('callbackUrl');
        if (!callbackUrl) return 'signIn';
        const target = new URL(callbackUrl, 'https://opencouncil.invalid');
        const isComment = target.pathname.includes('/consultation/')
            && target.searchParams.get('view') === 'comment'
            && !!target.searchParams.get('pending');
        return isComment ? 'confirmComment' : 'signIn';
    } catch {
        return 'signIn';
    }
}

/**
 * The auth email's copy for a locale, falling back to the app default. Only the
 * confirmation of a comment names an authority. A caller that does not know
 * the kind gets the text of a municipality, which is the text from before
 * regions.
 */
export function authEmailCopy(locale: string, purpose: AuthEmailPurpose = 'signIn', authorityType: AuthorityType = 'municipality') {
    return emailCopy(purpose === 'confirmComment' ? confirmCommentCopy(authorityType) : COPY, locale, DEFAULT_LOCALE);
}

interface AuthEmailProps {
    url: string;
    /** UI locale of the domain the sign-in was requested from. */
    locale: string;
    purpose?: AuthEmailPurpose;
    /** The comment a confirmation link publishes, as plain text, so the reader sees what they confirm. */
    quote?: string | null;
    /** The kind of the authority that a confirmed comment goes to. */
    authorityType?: AuthorityType;
}

export const AuthEmail = ({ url, locale, purpose = 'signIn', quote, authorityType }: AuthEmailProps): React.ReactElement => {
    const copy = authEmailCopy(locale, purpose, authorityType);

    return (
        <BaseTemplate previewText={copy.subject} locale={locale}>
            <Section style={{ textAlign: 'center' }}>
                <Heading
                    style={{
                        color: '#1f2937',
                        fontSize: '24px',
                        fontWeight: '600',
                        margin: '30px 0',
                    }}
                >
                    {copy.heading}
                </Heading>

                <Text
                    style={{
                        color: '#4b5563',
                        fontSize: '16px',
                        margin: '16px 0',
                    }}
                >
                    {copy.body}
                </Text>

                {quote && (
                    <Text
                        style={{
                            backgroundColor: '#f3f4f6',
                            borderRadius: '6px',
                            color: '#1f2937',
                            fontSize: '16px',
                            lineHeight: '24px',
                            margin: '16px 0',
                            padding: '12px 16px',
                            textAlign: 'left',
                            whiteSpace: 'pre-wrap',
                        }}
                    >
                        {quote}
                    </Text>
                )}

                <Button
                    href={url}
                    style={{
                        backgroundColor: '#2563eb',
                        borderRadius: '6px',
                        color: '#ffffff',
                        display: 'inline-block',
                        fontSize: '16px',
                        fontWeight: '600',
                        padding: '12px 24px',
                        textDecoration: 'none',
                        margin: '24px 0',
                    }}
                >
                    {copy.cta}
                </Button>

                <Text
                    style={{
                        color: '#6b7280',
                        fontSize: '14px',
                        margin: '24px 0',
                    }}
                >
                    {copy.disclaimer}
                </Text>
            </Section>
        </BaseTemplate>
    );
};
