import { GRANT_TYPE_ICON } from "@/components/admin/users/administers"
import type { AdminEntityType } from "@/lib/db/adminEntities"
import { cn } from "@/lib/utils"

/** What a grant is on (a realm, a city, a party…), as a line icon beside its name. */
export function GrantTypeIcon({ type, className }: { type: AdminEntityType; className?: string }) {
    const Icon = GRANT_TYPE_ICON[type]
    return <Icon aria-hidden="true" className={cn("inline-block size-3.5 shrink-0 align-[-0.125em] text-muted-foreground", className)} />
}
