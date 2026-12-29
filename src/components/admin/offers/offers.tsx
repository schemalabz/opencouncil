"use client";
import { useState, useMemo } from "react";
import { useTranslations } from "next-intl";
import {
    ChevronRight,
    ChevronDown,
    Pencil,
    RefreshCw,
    CalendarPlus,
    AlertTriangle,
    CheckCircle2,
} from "lucide-react";
import {
    Card,
    CardContent,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
    Sheet,
    SheetContent,
    SheetHeader,
    SheetTitle,
    SheetTrigger,
} from "@/components/ui/sheet";
import OfferForm from "./offer-form";
import { getOffers, updateOffer } from "@/lib/db/offers";
import { ADAM_REGEX, ADAM_FORMAT_MESSAGE } from "@/lib/zod-schemas/offer";
import { pickedOfferDate } from "@/lib/offers/offerWrite";
import { shiftDay } from "@/lib/dates/dayBounds";
import { calculateOfferTotals, formatCurrency } from "@/lib/utils";
import { formatDate, localCalendarDate } from "@/lib/formatters/time";
import {
    categorizeCities,
    calculateARR,
    calculateTotalValue,
    getOfferState,
    getDisplayState,
    getLivePendingOffers,
    isSigned,
    type CityGroup as CityGroupType,
    type OfferDisplayState,
    type OfferInZone,
} from "@/lib/offers/state";
import { AdminPage, AdminPageHeader, AdminSection, StatusDot, type StatusTone } from "@/components/admin/AdminPage";
import { StatsCard } from "@/components/ui/stats-card";

// ---------------------------------------------------------------------------
// Small UI atoms
// ---------------------------------------------------------------------------

function DiscountBadge({ discount }: { discount: number }) {
    if (discount === 0) return null;
    return (
        <span className="px-2 py-0.5 text-xs rounded-full bg-secondary text-muted-foreground">
            {discount}% off
        </span>
    );
}

function StateBadge({ state }: { state: OfferDisplayState }) {
    const config: Record<OfferDisplayState, { label: string; tone: StatusTone }> = {
        active: { label: "Active", tone: "good" },
        upcoming: { label: "Upcoming", tone: "neutral" },
        expired: { label: "Expired", tone: "off" },
        pending: { label: "Pending", tone: "waiting" },
        superseded: { label: "Superseded", tone: "off" },
    };
    const { label, tone } = config[state];
    return <StatusDot tone={tone} className="text-xs">{label}</StatusDot>;
}

function MissingAdamBadge() {
    return (
        <span
            className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium rounded-full bg-orange/10 text-amber-800"
            title="Agreed but no ΑΔΑΜ filed"
        >
            <AlertTriangle className="h-3 w-3" />
            no ΑΔΑΜ
        </span>
    );
}

function SignedBadge() {
    return (
        <span
            className="inline-flex items-center gap-1 px-1 py-0.5 text-xs text-muted-foreground"
            title="Signed (ΑΔΑΜ filed)"
        >
            <CheckCircle2 className="h-3 w-3" />
            signed
        </span>
    );
}

// ---------------------------------------------------------------------------
// ExtendPopover — record a contract extension on a signed offer
// ---------------------------------------------------------------------------

function ExtendPopover({ offer, onChanged }: { offer: OfferInZone; onChanged: () => void }) {
    const [open, setOpen] = useState(false);
    const [day, setDay] = useState("");
    const [adam, setAdam] = useState("");
    const [saving, setSaving] = useState(false);
    const [failed, setFailed] = useState(false);
    const adamValid = !adam || ADAM_REGEX.test(adam);

    // Each open starts from the stored values: the edit form can change them,
    // and a cancelled edit here must not stay.
    const onOpenChange = (next: boolean) => {
        if (next) {
            setDay(offer.extendedUntil ? localCalendarDate(offer.extendedUntil, offer.timeZone) : "");
            setAdam(offer.extensionAdam ?? "");
            setFailed(false);
        }
        setOpen(next);
    };

    const save = async (event: React.FormEvent) => {
        event.preventDefault();
        setSaving(true);
        try {
            await updateOffer(offer.id, {
                extendedUntil: pickedOfferDate(day, offer.timeZone, { date: offer.extendedUntil, timeZone: offer.timeZone }),
                extensionAdam: adam || null,
            });
            setOpen(false);
            onChanged();
        } catch {
            setFailed(true);
        } finally {
            setSaving(false);
        }
    };

    return (
        <Popover open={open} onOpenChange={onOpenChange}>
            <PopoverTrigger asChild>
                <Button variant="outline" size="sm">
                    <CalendarPlus className="h-4 w-4 mr-1" />
                    Extend until
                </Button>
            </PopoverTrigger>
            <PopoverContent align="end">
                <form onSubmit={save} className="space-y-3">
                    <div className="space-y-1">
                        <Label htmlFor={`extend-day-${offer.id}`}>Extend until</Label>
                        <Input
                            id={`extend-day-${offer.id}`}
                            type="date"
                            required
                            min={shiftDay(localCalendarDate(offer.endDate, offer.timeZone), 1)}
                            value={day}
                            onChange={(e) => setDay(e.target.value)}
                        />
                    </div>
                    <div className="space-y-1">
                        <Label htmlFor={`extend-adam-${offer.id}`}>Extension ΑΔΑΜ (optional)</Label>
                        <Input
                            id={`extend-adam-${offer.id}`}
                            value={adam}
                            onChange={(e) => setAdam(e.target.value.trim())}
                            placeholder="26SYMV019872451"
                        />
                        {!adamValid && (
                            <p className="text-xs text-destructive">{ADAM_FORMAT_MESSAGE}</p>
                        )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                        Prices and totals do not change.
                    </p>
                    {failed && (
                        <p className="text-xs text-destructive">The extension was not saved.</p>
                    )}
                    <Button type="submit" size="sm" disabled={saving || !day || !adamValid}>
                        Save
                    </Button>
                </form>
            </PopoverContent>
        </Popover>
    );
}

// ---------------------------------------------------------------------------
// OfferLine — single offer row, with optional edit Sheet
// ---------------------------------------------------------------------------

function OfferLine({
    offer,
    cityOffers,
    editable,
    onChanged,
    actions,
}: {
    offer: OfferInZone;
    /** All offers of the same city — used to detect superseded pendings. */
    cityOffers?: OfferInZone[];
    editable: boolean;
    onChanged: () => void;
    /** Extra row-level actions (e.g. Renew on the current offer). */
    actions?: React.ReactNode;
}) {
    const [editOpen, setEditOpen] = useState(false);
    const totals = calculateOfferTotals(offer);
    const state = getDisplayState(offer, cityOffers ?? []);
    const showMissingAdamWarning =
        (state === "active" || state === "upcoming") && offer.agreed && !offer.adam;

    return (
        <div
            className={`flex justify-between items-center py-2 px-4 gap-3 hover:bg-muted/60 ${
                state === "superseded" ? "opacity-60" : ""
            }`}
        >
            <div className="flex items-center gap-3 flex-wrap">
                <a
                    href={`/offer-letter/${offer.id}`}
                    className="hover:underline font-medium"
                >
                    {offer.recipientName}
                </a>
                <StateBadge state={state} />
                {offer.adam && <SignedBadge />}
                {showMissingAdamWarning && <MissingAdamBadge />}
                <DiscountBadge discount={offer.discountPercentage} />
                <span className="text-xs text-muted-foreground">
                    {formatDate(offer.startDate, offer.timeZone)} →{" "}
                    {formatDate(offer.endDate, offer.timeZone)}
                    {offer.extendedUntil && offer.extendedUntil > offer.endDate &&
                        ` (extended to ${formatDate(offer.extendedUntil, offer.timeZone)})`}
                </span>
            </div>
            <div className="flex items-center gap-3">
                <span className="font-medium">{formatCurrency(totals.total)}</span>
                {actions}
                {editable && isSigned(offer) && (
                    <ExtendPopover offer={offer} onChanged={onChanged} />
                )}
                {editable && (
                    <Sheet open={editOpen} onOpenChange={setEditOpen}>
                        <SheetTrigger asChild>
                            <Button variant="ghost" size="icon" className="h-8 w-8">
                                <Pencil className="h-4 w-4" />
                            </Button>
                        </SheetTrigger>
                        <SheetContent className="h-full overflow-y-auto">
                            <SheetHeader>
                                <SheetTitle>Edit offer</SheetTitle>
                            </SheetHeader>
                            <OfferForm
                                offer={offer}
                                onSuccess={() => {
                                    setEditOpen(false);
                                    onChanged();
                                }}
                            />
                        </SheetContent>
                    </Sheet>
                )}
            </div>
        </div>
    );
}

// ---------------------------------------------------------------------------
// CityCard — one card per city in a section
// ---------------------------------------------------------------------------

function RenewSheet({
    group,
    onChanged,
}: {
    group: CityGroupType;
    onChanged: () => void;
}) {
    const [open, setOpen] = useState(false);
    return (
        <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild>
                <Button variant="outline" size="sm">
                    <RefreshCw className="h-4 w-4 mr-1" />
                    Renew
                </Button>
            </SheetTrigger>
            <SheetContent className="h-full overflow-y-auto">
                <SheetHeader>
                    <SheetTitle>Renew Offer · {group.cityId}</SheetTitle>
                </SheetHeader>
                <OfferForm
                    renewFrom={group.primaryOffer}
                    onSuccess={() => {
                        setOpen(false);
                        onChanged();
                    }}
                />
            </SheetContent>
        </Sheet>
    );
}

function CityCard({
    group,
    showRenew,
    onChanged,
}: {
    group: CityGroupType;
    showRenew: boolean;
    onChanged: () => void;
}) {
    const [expanded, setExpanded] = useState(false);
    const primary = group.primaryOffer;
    const primaryState = getOfferState(primary);
    const primaryTotals = calculateOfferTotals(primary);

    const showMissingAdam =
        (primaryState === "active" || primaryState === "upcoming") &&
        primary.agreed &&
        !primary.adam;

    return (
        <div>
            <div
                className="cursor-pointer px-4 py-3 hover:bg-muted/60"
                onClick={() => setExpanded(!expanded)}
            >
                <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="flex items-center gap-2 flex-wrap">
                        {expanded ? (
                            <ChevronDown className="w-4 h-4 text-muted-foreground" />
                        ) : (
                            <ChevronRight className="w-4 h-4 text-muted-foreground" />
                        )}
                        <h3>{group.cityId}</h3>
                        <span className="text-sm text-muted-foreground">
                            {group.offers.length} offer
                            {group.offers.length === 1 ? "" : "s"}
                        </span>
                        {primary.adam && <SignedBadge />}
                        {showMissingAdam && <MissingAdamBadge />}
                        {group.pendingRenewals.length > 0 && (
                            <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-orange/10 text-amber-800">
                                {group.pendingRenewals.length} renewal
                                {group.pendingRenewals.length === 1 ? "" : "s"} pending
                            </span>
                        )}
                        <DiscountBadge discount={primary.discountPercentage} />
                    </div>
                    <span>
                        {formatCurrency(primaryTotals.total)}
                    </span>
                </div>
            </div>
            {expanded && (
                <div className="border-t bg-muted/40 py-2 sm:pl-6">
                    {group.offers.map((offer) => (
                        <OfferLine
                            key={offer.id}
                            offer={offer}
                            cityOffers={group.offers}
                            editable
                            onChanged={onChanged}
                            actions={
                                showRenew && offer.id === primary.id ? (
                                    <RenewSheet group={group} onChanged={onChanged} />
                                ) : undefined
                            }
                        />
                    ))}
                </div>
            )}
        </div>
    );
}

// ---------------------------------------------------------------------------
// Section — header + list of city cards
// ---------------------------------------------------------------------------

function Section({
    title,
    description,
    groups,
    showRenew,
    onChanged,
}: {
    title: string;
    description?: string;
    groups: CityGroupType[];
    showRenew: boolean;
    onChanged: () => void;
}) {
    if (groups.length === 0) return null;
    return (
        <AdminSection
            title={title}
            description={description}
            aside={
                <span className="whitespace-nowrap text-sm text-muted-foreground">
                    {groups.length} {groups.length === 1 ? "city" : "cities"}
                </span>
            }
        >
            <div className="divide-y overflow-hidden rounded-xl border">
                {groups.map((group) => (
                    <CityCard
                        key={group.cityId}
                        group={group}
                        showRenew={showRenew}
                        onChanged={onChanged}
                    />
                ))}
            </div>
        </AdminSection>
    );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export default function Offers({ initialOffers }: { initialOffers: OfferInZone[] }) {
    const [offers, setOffers] = useState<OfferInZone[]>(initialOffers);
    const [createOpen, setCreateOpen] = useState(false);

    const refresh = async () => {
        const fresh = await getOffers();
        setOffers(fresh);
    };

    const categorized = useMemo(() => categorizeCities(offers), [offers]);

    // Stats
    const activeOffers = categorized.active.map((g) => g.primaryOffer);
    // Pipeline counts live pending proposals only: not superseded by a signed
    // offer for the same period, and touched in the last 3 months (stale
    // proposals are effectively dead and shouldn't inflate it).
    const pipelineCutoff = new Date();
    pipelineCutoff.setMonth(pipelineCutoff.getMonth() - 3);
    const pendingOffers = getLivePendingOffers(offers).filter(
        (o) => o.createdAt > pipelineCutoff || o.updatedAt > pipelineCutoff
    );

    const arr = calculateARR(activeOffers);
    const pendingPipeline = calculateTotalValue(pendingOffers);

    return (
        <AdminPage width="medium">
            <AdminPageHeader title="Offers" actions={
                <Sheet open={createOpen} onOpenChange={setCreateOpen}>
                    <SheetTrigger asChild>
                        <Button>Add offer</Button>
                    </SheetTrigger>
                    <SheetContent className="h-full overflow-y-auto">
                        <SheetHeader className="mb-4">
                            <SheetTitle>Add new offer</SheetTitle>
                        </SheetHeader>
                        <OfferForm
                            onSuccess={() => {
                                setCreateOpen(false);
                                refresh();
                            }}
                        />
                    </SheetContent>
                </Sheet>
            } />

            <StatsCard
                columns={2}
                items={[
                    { title: "ARR", value: formatCurrency(arr) },
                    {
                        title: "Pending pipeline",
                        value: formatCurrency(pendingPipeline),
                        description: "Offers created or updated in the last 3 months",
                    },
                ]}
            />

            <Section
                title="Active"
                description="Cities with a signed contract currently in effect, sorted by soonest expiring."
                groups={categorized.active}
                showRenew
                onChanged={refresh}
            />

            <Section
                title="Upcoming"
                description="Signed contracts that haven't started yet, sorted by soonest starting."
                groups={categorized.upcoming}
                showRenew={false}
                onChanged={refresh}
            />

            <Section
                title="Expired"
                description="Cities whose signed contracts have all ended."
                groups={categorized.expired}
                showRenew
                onChanged={refresh}
            />

            <Section
                title="Prospects"
                description="Cities with only pending offers (never agreed)."
                groups={categorized.prospects}
                showRenew={false}
                onChanged={refresh}
            />

            {categorized.noCity.length > 0 && (
                <AdminSection title="Offers without a city">
                    <Card>
                        <CardContent className="p-0 py-2">
                            {categorized.noCity.map((offer) => (
                                <OfferLine
                                    key={offer.id}
                                    offer={offer}
                                    editable
                                    onChanged={refresh}
                                />
                            ))}
                        </CardContent>
                    </Card>
                </AdminSection>
            )}
        </AdminPage>
    );
}
