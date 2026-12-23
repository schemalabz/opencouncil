"use client";

import { BadgeWithExplanation } from "@/components/ui/badge-with-explanation";

/** `region` is true when the notification is about a region, not a municipality (#994). */
export function ReasonBadge({ reason, region = false }: { reason: string; region?: boolean }) {
    const badges = {
        proximity: {
            label: 'Τοποθεσία',
            variant: 'default' as const,
            explanation: 'Αυτό το θέμα επιλέχθηκε επειδή βρίσκεται κοντά σε μία από τις τοποθεσίες που έχετε επιλέξει στις προτιμήσεις ενημερώσεών σας.'
        },
        topic: {
            label: 'Θεματική',
            variant: 'secondary' as const,
            explanation: 'Αυτό το θέμα επιλέχθηκε επειδή αφορά μία από τις θεματικές κατηγορίες που έχετε επιλέξει στις προτιμήσεις ενημερώσεών σας.'
        },
        generalInterest: {
            label: 'Γενικού ενδιαφέροντος',
            variant: 'outline' as const,
            explanation: `Αυτό το θέμα επιλέχθηκε ως θέμα γενικού ενδιαφέροντος για όλους τους χρήστες που λαμβάνουν ενημερώσεις για ${region ? 'την Περιφέρεια' : 'τον Δήμο'}.`
        }
    };

    const badge = badges[reason as keyof typeof badges] || badges.generalInterest;

    return (
        <BadgeWithExplanation
            label={badge.label}
            explanation={badge.explanation}
            variant={badge.variant}
            className="text-xs"
        />
    );
}

