"use client";

import { useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Loader2, MailPlus, RotateCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConfirmDeleteDialog } from "@/components/ui/confirm-delete-dialog";
import { AdminPage, AdminPageHeader } from "@/components/admin/AdminPage";
import { InviteDialog } from "@/components/admin/team/InviteDialog";
import { PeopleAbove } from "@/components/admin/team/PeopleAbove";
import { TeamFilters } from "@/components/admin/team/TeamFilters";
import { countPeople, filterGrants, fullScopeText, groupByPerson, isFiltering, latestFirst, nameOf, NO_FILTER, peopleAbove, superAdminRow, type TeamFilter, type TeamRow, type TeamUser } from "@/components/admin/team/teamFilter";
import { toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { formatDate } from "@/lib/formatters/time";
import { PENDING_GRANT_DAYS, pendingUntil } from "@/lib/auth/rights";
import { namedScope, scopeOfGrant } from "@/lib/auth/grantScope";
import { authorityKey } from "@/lib/utils/authority";
import { grantErrorCodeOf, type InviteGrantRequest } from "@/lib/zod-schemas/user";
import type { AuthorityType } from "@prisma/client";
import type { GrantRow, GrantScopes, InvitedGrant } from "@/lib/db/grants";

type TeamTableProps = {
    grants: GrantRow[];
    scopes: GrantScopes;
    superadmin: boolean;
    /** The viewer's own account: the table offers no revoke of the viewer's own rows. */
    viewerId: string;
} & (AdminPageProps | TeamTabProps);

type AdminPageProps = {
    /** The people with the superadmin flag. Only a superadmin gets them, on the admin page. */
    superAdmins?: TeamUser[];
    city?: undefined;
};

type TeamTabProps = {
    /** The city of a Team tab. The admin page has none, and names the city of each scope. */
    city: { id: string; name: string; authorityType: AuthorityType };
    /** A city admin opens the Team tab, and does not get the list of superadmins. */
    superAdmins?: undefined;
};

type TeamTab = 'members' | 'invitations' | 'history';

/** What the page knows of the revoked rows. The first list carries none: the history tab asks for them when it opens. */
type HistoryState = 'notAsked' | 'loading' | 'failed' | 'loaded';

const tabOf = (row: TeamRow): TeamTab =>
    row.status === 'active' ? 'members' : row.status === 'revoked' ? 'history' : 'invitations';

/** A person with more roles than this shows the first ones, and the rest on a click. */
const ROLES_SHOWN = 4;

const jsonRequest = (method: 'POST' | 'DELETE', body: unknown): RequestInit => ({
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
});

/**
 * The team of a realm, a city or a body (#875), one person per row with the
 * roles they hold: the members, the open invitations, and the history, each on
 * a tab. The admin page and the Team tab of a city share it; the Team tab fixes
 * the city, and the API narrows the list to what the viewer administers.
 */
export function TeamTable({ grants: initial, scopes, superadmin, superAdmins = [], city, viewerId }: TeamTableProps) {
    const t = useTranslations("team");
    const locale = useLocale();
    const router = useRouter();
    const [grants, setGrants] = useState(initial);
    const [filter, setFilter] = useState<TeamFilter>(NO_FILTER);
    const [tab, setTab] = useState<TeamTab>('members');
    const [history, showHistory] = useState<HistoryState>('notAsked');
    // The same value for an action that started before the last render: it must ask for a history asked since.
    const historyNow = useRef(history);
    const setHistory = (next: HistoryState) => {
        historyNow.current = next;
        showHistory(next);
    };
    const latestReload = useRef(0);
    const searchRef = useRef<HTMLInputElement>(null);
    const tabButtons = useRef<Partial<Record<TeamTab, HTMLButtonElement | null>>>({});
    const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
    const [inviteOpen, setInviteOpen] = useState(false);
    const [revoking, setRevoking] = useState<GrantRow | null>(null);
    const [resendingId, setResendingId] = useState<string | null>(null);

    const filtering = isFiltering(filter);
    const everyRow: TeamRow[] = [...superAdmins.map(superAdminRow), ...grants];
    /** The rows of a tab, or null while the page does not know them. */
    const rowsOf = (of: TeamTab) => (of === 'history' && history !== 'loaded' ? null : everyRow.filter((row) => tabOf(row) === of));
    const matching = (rows: TeamRow[]) => filterGrants(rows, filter, where);

    // Dates arrive as strings after a reload: the list is JSON then.
    const date = (value: Date | string) => formatDate(new Date(value), undefined, locale);
    const expiry = (row: GrantRow) => date(pendingUntil(new Date(row.createdAt)));
    // On the Team tab every scope sits in the city, so its name is noise there.
    const label = (row: GrantRow) => (city ? namedScope(row).name : fullScopeText(row));
    // On the Team tab a grant on the city itself covers all of it.
    const where = (row: TeamRow) => {
        if (row.role === 'superadmin') return t('wholePlatform');
        return city && row.city ? t(authorityKey('wholeCity', city)) : label(row);
    };
    const describe = (row: GrantRow) => `${nameOf(row)} · ${t(`role.${row.role}`)} · ${label(row)}`;

    // revokeGrant refuses a claimed row, and leaves a realm or a person grant
    // to a superadmin, as canGrant does. A viewer who revokes their own row
    // can lose the page in one click, so their own rows offer no revoke.
    const revocable = (row: GrantRow) =>
        row.user.id !== viewerId && !row.claimedAt && (superadmin || (!row.realm && !row.personId));

    const listUrl = (includeRevoked: boolean) => {
        const query = new URLSearchParams();
        if (city) query.set('cityId', city.id);
        if (includeRevoked) query.set('includeRevoked', '1');
        const text = query.toString();
        return `/api/admin/grants${text ? `?${text}` : ''}`;
    };

    // A rejected fetch (the network is down) and a body that cannot be read show the same toast as a failed response.
    // Only the newest answer counts: an older one can bring back a role revoked since.
    const reload = async () => {
        const request = ++latestReload.current;
        const includeRevoked = historyNow.current !== 'notAsked';
        if (includeRevoked && historyNow.current !== 'loaded') setHistory('loading');
        const rows: GrantRow[] | null = await fetch(listUrl(includeRevoked))
            .then((response) => (response.ok ? response.json() : null))
            .catch(() => null);
        if (request !== latestReload.current) return;
        if (!rows) {
            toast({ title: t('errorGeneric'), variant: 'destructive' });
            if (historyNow.current === 'loading') setHistory('failed');
            return;
        }
        setGrants(rows);
        if (includeRevoked) setHistory('loaded');
        router.refresh();
    };

    const openTab = (next: string) => {
        const opened: TeamTab = next === 'invitations' || next === 'history' ? next : 'members';
        setTab(opened);
        if (opened === 'history' && (history === 'notAsked' || history === 'failed')) {
            setHistory('loading');
            void reload();
        }
    };

    // A button inside a panel goes away with what the click replaces: the tab takes the focus.
    const goToTab = (next: TeamTab) => {
        openTab(next);
        tabButtons.current[next]?.focus();
    };

    const refused = async (title: string, response: Response | null) => {
        const code = await grantErrorCodeOf(response);
        toast({ title, description: code ? t(`errors.${code}`) : t('errorGeneric'), variant: 'destructive' });
    };

    const revoke = async (row: GrantRow) => {
        // Literal keys: the test of the message keys reads no computed key at the root of a namespace.
        const text = row.status === 'active'
            ? { failed: t('revoke.failed'), done: t('revoke.done') }
            : { failed: t('withdraw.failed'), done: t('withdraw.done') };
        const response = await fetch('/api/admin/grants', jsonRequest('DELETE', { grantId: row.id })).catch(() => null);
        if (!response?.ok) {
            await refused(text.failed, response);
            return;
        }
        setRevoking(null);
        toast({ title: text.done });
        await reload();
    };

    // A resend is an invite of the same role on the same scope: the API
    // supersedes the open row and writes a fresh one.
    const resend = async (row: GrantRow) => {
        setResendingId(row.id);
        const body: InviteGrantRequest = { email: row.user.email, name: row.user.name, role: row.role, scope: scopeOfGrant(row) };
        const response = await fetch('/api/admin/grants', jsonRequest('POST', body)).catch(() => null);
        setResendingId(null);
        if (!response?.ok) {
            await refused(t('resend.failed'), response);
            return;
        }
        const invited: Partial<InvitedGrant> | null = await response.json().catch(() => null);
        if (invited?.inviteEmailSent === false) toast({ title: t('dialog.emailFailed'), variant: 'destructive' });
        else toast({ title: t('resend.done', { email: row.user.email }) });
        await reload();
    };

    const invited = (grant: InvitedGrant) => {
        // The dialog already warned when the email did not go out.
        if (grant.inviteEmailSent !== false) {
            toast({
                title: grant.status === 'pending'
                    ? t('invited.pending', { email: grant.user.email })
                    : t('invited.active', { who: nameOf(grant), role: t(`role.${grant.role}`), scope: label(grant) }),
            });
        }
        void reload();
    };

    const by = (person: { name: string | null; email?: string } | null) => (person ? t('by', { name: person.name ?? person.email ?? '—' }) : undefined);

    /** What stands at the end of a role: since when, or until when, and what the viewer can do about it. */
    const detail = (row: GrantRow) => {
        if (row.status === 'revoked') {
            return (
                <span className="text-xs text-muted-foreground">
                    {row.acceptedAt ? t("status.revoked") : t("inviteWithdrawn")} · {date(row.revokedAt ?? row.createdAt)}
                    {row.revokedBy && <> · {by(row.revokedBy)}</>}
                </span>
            );
        }
        if (row.status === 'active') {
            return (
                <>
                    <span className="hidden whitespace-nowrap text-xs text-muted-foreground sm:inline" title={by(row.grantedBy)}>{date(row.acceptedAt ?? row.createdAt)}</span>
                    <span className="min-w-20 text-right">
                        {revocable(row) && (
                            <Button variant="ghost" size="sm" className="-mr-2 h-7 px-2 font-normal text-muted-foreground hover:text-destructive" onClick={() => setRevoking(row)} aria-label={`${t("revoke.action")}: ${describe(row)}`}>
                                {t("revoke.action")}
                            </Button>
                        )}
                    </span>
                </>
            );
        }
        return (
            <>
                <span className={cn("whitespace-nowrap text-xs", row.status === 'expired' ? "text-destructive" : "text-muted-foreground")} title={[t("sent", { date: date(row.createdAt) }), by(row.grantedBy)].filter(Boolean).join(' ')}>
                    {row.status === 'expired' ? `${t("status.expired")} · ${expiry(row)}` : t("expires", { date: expiry(row) })}
                </span>
                <span className="flex min-w-16 justify-end">
                    {revocable(row) && (
                        <>
                            <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-foreground" disabled={resendingId !== null} onClick={() => resend(row)} aria-label={`${t("resend.action")}: ${describe(row)}`} title={t("resend.action")}>
                                {resendingId === row.id
                                    ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                    : <RotateCw className="h-4 w-4" aria-hidden="true" />}
                            </Button>
                            <Button variant="ghost" size="icon" className="-mr-1.5 h-7 w-7 text-muted-foreground hover:text-destructive" onClick={() => setRevoking(row)} aria-label={`${t("withdraw.action")}: ${describe(row)}`} title={t("withdraw.action")}>
                                <X className="h-4 w-4" aria-hidden="true" />
                            </Button>
                        </>
                    )}
                </span>
            </>
        );
    };

    const above = filter.city ? peopleAbove(everyRow, scopes.cities.find(({ id }) => id === filter.city?.id)?.realm, filter, where, locale) : [];

    const toggleFold = (userId: string) => {
        const next = new Set(unfolded);
        if (!next.delete(userId)) next.add(userId);
        setUnfolded(next);
    };

    // The button goes with the message it stands in: the search takes the focus.
    const clearFilters = () => {
        setFilter(NO_FILTER);
        searchRef.current?.focus();
    };

    // One role over the limit takes the line that the fold would take.
    const isFolded = (userId: string, held: TeamRow[]) => held.length > ROLES_SHOWN + 1 && !unfolded.has(userId);

    const EMPTY: Record<TeamTab, { title: string; hint?: string }> = {
        members: { title: t("empty"), hint: t("emptyHint") },
        invitations: { title: t("invitationsEmpty") },
        history: { title: t("historyEmpty") },
    };

    const list = (of: TeamTab) => {
        const rows = rowsOf(of);
        if (!rows) {
            if (history === 'failed') {
                return (
                    <div className="px-6 py-12 text-center text-sm text-muted-foreground">
                        <p>{t("errorGeneric")}</p>
                        <Button variant="outline" size="sm" className="mt-3" onClick={() => goToTab('history')}>{t("retry")}</Button>
                    </div>
                );
            }
            return (
                <div role="status" className="py-10 text-muted-foreground">
                    <Loader2 className="mx-auto h-5 w-5 animate-spin" aria-hidden="true" />
                    <span className="sr-only">{t("loading")}</span>
                </div>
            );
        }
        const byName = groupByPerson(matching(rows), locale);
        const people = of === 'history' ? latestFirst(byName) : byName;
        if (people.length === 0) {
            if (filtering) {
                return (
                    <div className="px-6 py-12 text-center text-sm">
                        <p>{t("filters.noMatch")}</p>
                        <Button variant="outline" size="sm" className="mt-3" onClick={clearFilters}>{t("filters.clear")}</Button>
                    </div>
                );
            }
            const invitedPeople = of === 'members' ? countPeople(rowsOf('invitations') ?? []) : 0;
            const hint = invitedPeople > 0 ? t("peopleInvited", { count: invitedPeople }) : EMPTY[of].hint;
            return (
                <div className="px-6 py-12 text-center text-sm">
                    <p>{EMPTY[of].title}</p>
                    {hint && <p className="mt-1 text-muted-foreground">{hint}</p>}
                    {invitedPeople > 0 && <Button variant="outline" size="sm" className="mt-3" onClick={() => goToTab('invitations')}>{t("viewInvitations")}</Button>}
                </div>
            );
        }
        return (
            <ul className="divide-y">
                {people.map(({ user, grants: held }) => (
                    <li key={user.id} className="grid gap-x-6 gap-y-2 py-3.5 text-sm sm:grid-cols-[minmax(0,5fr)_minmax(0,9fr)]">
                        <div className="min-w-0 sm:pt-1">
                            <div className="wrap-anywhere font-medium">{nameOf({ user })}</div>
                            {user.name && <div className="wrap-anywhere text-xs text-muted-foreground">{user.email}</div>}
                        </div>
                        <ul className="space-y-1">
                            {(isFolded(user.id, held) ? held.slice(0, ROLES_SHOWN) : held).map((row) => (
                                <li key={row.id} className="flex min-h-7 flex-wrap items-center justify-end gap-x-3">
                                    {/* A basis, not flex-1: with a basis of 0 the row never wraps, and the date covers the role. */}
                                    <span className="min-w-0 grow basis-44" title={row.role === 'superadmin' ? undefined : t(`scopeKind.${namedScope(row).kind}`)}>
                                        <span title={row.role !== 'superadmin' && row.partyId && row.role === 'admin' ? t('partyRoleHint.admin') : t(`roleHint.${row.role}`)}>{t(`role.${row.role}`)}</span>
                                        <span className="text-muted-foreground"> · {where(row)}</span>
                                    </span>
                                    {/* One item, so that a button never goes to a new line without its date. */}
                                    {row.role !== 'superadmin' && <span className="flex min-w-0 items-center gap-x-3">{detail(row)}</span>}
                                </li>
                            ))}
                            {held.length > ROLES_SHOWN + 1 && (
                                <li>
                                    <Button variant="link" size="sm" className="h-7 px-0 font-normal text-muted-foreground" aria-expanded={unfolded.has(user.id)} onClick={() => toggleFold(user.id)}>
                                        {unfolded.has(user.id) ? t("fewerRoles") : t("moreRoles", { count: held.length - ROLES_SHOWN })}
                                    </Button>
                                </li>
                            )}
                        </ul>
                    </li>
                ))}
            </ul>
        );
    };

    const tabTrigger = (value: TeamTab, name: string) => {
        const rows = rowsOf(value);
        return (
            <TabsTrigger value={value} buttonRef={(button) => { tabButtons.current[value] = button; }} className="-mb-px rounded-none border-b-2 border-transparent bg-transparent px-0 pb-2.5 pt-1 font-normal data-[state=active]:border-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none">
                {name}{" "}
                {rows && <span className="ml-1.5 tabular-nums text-muted-foreground">{countPeople(matching(rows))}</span>}
            </TabsTrigger>
        );
    };

    const inviteButton = (
        <Button onClick={() => setInviteOpen(true)}>
            <MailPlus className="mr-2 h-4 w-4" aria-hidden="true" />
            {t("invite")}
        </Button>
    );

    const content = (
        <>
            <div className="space-y-5">
                <TeamFilters rows={rowsOf(tab)} everyRow={everyRow} filter={filter} onChange={setFilter} withCity={!city} scopeText={where} searchRef={searchRef} />
                <Tabs local defaultValue="members" value={tab} onValueChange={openTab}>
                    <TabsList className="h-auto gap-6 overflow-x-visible rounded-none border-b bg-transparent p-0">
                        {tabTrigger('members', t("members"))}
                        {tabTrigger('invitations', t("invitations"))}
                        {tabTrigger('history', t("history"))}
                    </TabsList>
                    <TabsContent value="members" className="mt-0">
                        {list('members')}
                        {/* Without people it unmounts: names that a hover opened must not come back with the next search. */}
                        {above.length > 0 && <PeopleAbove people={above} scopeText={where} />}
                    </TabsContent>
                    <TabsContent value="invitations" className="mt-0">
                        {grants.some((row) => tabOf(row) === 'invitations') && <p className="pt-3 text-xs text-muted-foreground">{t("invitationsHint", { days: PENDING_GRANT_DAYS })}</p>}
                        {list('invitations')}
                    </TabsContent>
                    <TabsContent value="history" className="mt-0">{list('history')}</TabsContent>
                </Tabs>
            </div>

            <InviteDialog
                open={inviteOpen}
                onOpenChange={setInviteOpen}
                scopes={scopes}
                superadmin={superadmin}
                city={city}
                onInvited={invited}
            />

            <ConfirmDeleteDialog
                open={revoking !== null}
                onOpenChange={(open) => { if (!open) setRevoking(null); }}
                title={revoking?.status === 'active' ? t("revoke.title") : t("withdraw.title")}
                description={revoking?.status === 'active' ? t("revoke.description") : t("withdraw.description")}
                itemName={revoking ? describe(revoking) : ''}
                onConfirm={() => (revoking ? revoke(revoking) : Promise.resolve())}
            />
        </>
    );

    // The admin page sits in the shell of every admin page. The Team tab sits in the page of the city.
    if (!city) {
        return (
            <AdminPage>
                <AdminPageHeader title={t("title")} description={t("lead")} actions={inviteButton} />
                {content}
            </AdminPage>
        );
    }

    return (
        <div className="flex flex-col gap-8">
            <header className="flex flex-wrap items-start justify-between gap-4">
                <div className="max-w-2xl">
                    {/* The global stylesheet centers every h2 and resets its weight. */}
                    <h2 className="!text-left text-2xl !font-bold tracking-tight">{t("title")}</h2>
                    <p className="mt-1 text-sm text-muted-foreground">{t("leadCity", { city: city.name })}</p>
                </div>
                {inviteButton}
            </header>
            {content}
        </div>
    );
}
