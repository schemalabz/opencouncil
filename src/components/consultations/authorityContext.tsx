"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { AuthorityType } from "@prisma/client";

/**
 * The kind of the authority that runs the consultation. The texts of the
 * consultation pages are Greek and name the authority ("στάλθηκε στον Δήμο"),
 * so each view reads the kind here and takes the noun from
 * `authorityNounEl` (src/lib/utils/authority.ts).
 *
 * There is no default kind: a view outside the provider would word a region
 * as a municipality, and nothing would show the error.
 */
const ConsultationAuthorityContext = createContext<AuthorityType | null>(null);

export function ConsultationAuthorityProvider({ authorityType, children }: { authorityType: AuthorityType; children: ReactNode }) {
    return <ConsultationAuthorityContext.Provider value={authorityType}>{children}</ConsultationAuthorityContext.Provider>;
}

export function useConsultationAuthority(): AuthorityType {
    const authorityType = useContext(ConsultationAuthorityContext);
    if (!authorityType) throw new Error('useConsultationAuthority needs a ConsultationAuthorityProvider above it');
    return authorityType;
}
