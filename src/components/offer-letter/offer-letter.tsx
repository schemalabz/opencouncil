"use client";
import { useState } from "react";
import Image from "next/image";
import {
    Building2,
    FileText,
    Code,
    Mail,
    Phone,
    Copy,
    Check,
    Database,
    Eraser,
    Rocket,
    Package,
    Clock,
    Receipt,
} from "lucide-react";

import { formatCurrency, formatDate } from "@/lib/utils";
import { calculateOfferTotals } from "@/lib/pricing";
import { getOfferState, type OfferInZone, type OfferState } from "@/lib/offers/state";
import {
    offerGrammar,
    offerHasEquipment,
    offerHasPhysicalPresence,
    offerHasPresenceMinimumCharge,
    PRESENCE_MINIMUM_CHARGE_TERM,
    getOfferCostBreakdown,
} from "@/lib/offers/display";
import type { Offer } from "@prisma/client";
import { Button } from "@/components/ui/button";
import { DownloadPdfButton } from "./download-pdf-button";
import { DocumentsDropdown } from "./documents-dropdown";

function OfferStatePill({ offer }: { offer: OfferInZone }) {
    const state = getOfferState(offer);
    const config: Record<OfferState, { label: string; cls: string }> = {
        active: { label: "Σε ισχύ", cls: "bg-emerald-100 text-emerald-800" },
        upcoming: {
            label: `Ξεκινά ${formatDate(offer.startDate, offer.timeZone)}`,
            cls: "bg-sky-100 text-sky-800",
        },
        expired: { label: "Έχει λήξει", cls: "bg-gray-200 text-gray-700" },
        pending: { label: "Εκκρεμεί αποδοχή", cls: "bg-amber-100 text-amber-800" },
    };
    const { label, cls } = config[state];
    return (
        <span className={`px-2.5 py-0.5 text-xs font-medium rounded-full ${cls}`}>
            {label}
        </span>
    );
}

export default function OfferLetter({ offer }: { offer: OfferInZone }) {
    const G = offerGrammar(offer);

    const hasEquipment = offerHasEquipment(offer);
    const hasPresence = offerHasPhysicalPresence(offer);

    return (
        <div className="min-h-screen bg-neutral-50">
            {/* Sticky action bar */}
            <ActionBar offer={offer} />

            <div className="max-w-4xl mx-auto px-4 sm:px-8 pt-10 pb-16 space-y-10">
                {/* Header */}
                <header className="space-y-3">
                    <p className="text-sm text-neutral-600">
                        Ενημέρωση για οικονομική προσφορά για {G.articleAcc}
                    </p>
                    <h1 className="text-4xl sm:text-5xl sm:leading-none tracking-tight text-orange leading-tight">
                        {G.recipientAcc}
                    </h1>
                    <div className="flex items-center gap-3">
                        <p className="text-xs text-neutral-500 uppercase tracking-wider">
                            {formatDate(offer.createdAt)}
                        </p>
                        <OfferStatePill offer={offer} />
                    </div>
                    <p className="text-lg text-neutral-600 max-w-2xl pt-2">
                        Για την πλατφόρμα OpenCouncil και τη ψηφιοποίηση των δημόσιων
                        συνεδριάσεων των συλλογικών οργάνων {G.possessive}.
                    </p>
                </header>

                {/* Hero summary */}
                <HeroSummary offer={offer} />

                {/* Cost table */}
                <Section title="Κόστος">
                    <CostTable offer={offer} />
                </Section>

                {/* Payment plan */}
                <Section title="Πλάνο πληρωμών">
                    <PaymentPlan offer={offer} />
                </Section>

                {/* What's included */}
                <Section
                    title="Τι περιλαμβάνει"
                    intro={
                        <>
                            Δύο βασικές υπηρεσίες: η <strong>ψηφιοποίηση δημόσιων συνεδριάσεων</strong> και η
                            ελεύθερη χρήση της <strong>πλατφόρμας</strong> OpenCouncil από {G.def} και τους {G.demonym}{" "}
                            {G.possessive}.
                        </>
                    }
                >
                    <div className="grid md:grid-cols-2 gap-6">
                        <FeatureCard
                            icon={<FileText className="w-5 h-5" />}
                            title="Ψηφιοποίηση συνεδριάσεων"
                            restriction={`Έως ${offer.hoursToIngest} ώρες δημόσιων συνεδριάσεων, οποιουδήποτε συλλογικού οργάνου`}
                            items={[
                                "Απομαγνητοφώνηση και αναγνώριση ομιλητών",
                                "Συνόψεις κάθε τοποθέτησης",
                                "Αναγνώριση θεμάτων και σύνδεση με την ημερήσια διάταξη",
                                "Μετατροπή σε MP4, MP3 και adaptive bitrate streaming",
                                offer.correctnessGuarantee
                                    ? "Ανθρώπινος έλεγχος εντός 48 ωρών"
                                    : "Αυτόματη διαδικασία· διορθώσεις κατόπιν αιτήματος",
                                "Ολοκλήρωση εντός 12 ωρών από τη διαθεσιμότητα του βίντεο",
                            ]}
                        />
                        <FeatureCard
                            icon={<Building2 className="w-5 h-5" />}
                            title="Πλατφόρμα OpenCouncil"
                            restriction="Απεριόριστη χρήση για όλους"
                            items={[
                                <>
                                    Σελίδα {G.possessive} στο{" "}
                                    <a href={`/${offer.cityId}`} className="underline decoration-neutral-300 underline-offset-2">
                                        opencouncil.gr/{offer.cityId}
                                    </a>
                                </>,
                                "Πρόσβαση σε απομαγνητοφωνήσεις, θέματα και συνόψεις",
                                "Στατιστικά παρατάξεων, ομιλητών και θεμάτων",
                                <>Ενημερώσεις {G.demonym} μέσω SMS, WhatsApp και Email</>,
                                "Διαβουλεύσεις κανονιστικών πράξεων με δημόσια σχόλια",
                                "Εξαγωγή βίντεο για τα social media",
                                "Εξαγωγή απομαγνητοφωνήσεων σε PDF",
                                "Σελίδες παρατάξεων και ομιλητών",
                                "Αναζήτηση σε θέματα και απομαγνητοφωνήσεις",
                                "Ανοιχτά δεδομένα μέσω API",
                            ]}
                        />
                    </div>
                </Section>

                {/* Extras */}
                {(hasEquipment || hasPresence) && (
                    <Section title="Επιπλέον υπηρεσίες">
                        <div className="grid gap-4">
                            {hasEquipment && (
                                <ExtraCard
                                    icon={<Package className="w-5 h-5" />}
                                    title={offer.equipmentRentalName || "Παροχή εξοπλισμού συνεδριάσεων"}
                                    description={
                                        offer.equipmentRentalDescription ||
                                        "Παροχή εξοπλισμού για τη καταγραφή συνεδριάσεων"
                                    }
                                />
                            )}
                            {hasPresence && (
                                <ExtraCard
                                    icon={<Clock className="w-5 h-5" />}
                                    title="Φυσική παρουσία σε συνεδριάσεις"
                                    description="Εξειδικευμένο προσωπικό για τεχνική υποστήριξη του εξοπλισμού καταγραφής κατά τις συνεδριάσεις."
                                    term={offerHasPresenceMinimumCharge(offer) ? PRESENCE_MINIMUM_CHARGE_TERM : undefined}
                                />
                            )}
                        </div>
                    </Section>
                )}

                {/* Bonus benefits */}
                <Section title="Δωρεάν προνόμια">
                    <div className="grid sm:grid-cols-2 gap-x-8 gap-y-3 text-neutral-700">
                        <Perk icon={<Phone className="w-4 h-4" />}>
                            Άμεση τηλεφωνική υποστήριξη
                        </Perk>
                        <Perk icon={<Mail className="w-4 h-4" />}>
                            Τεχνική υποστήριξη μέσω email
                        </Perk>
                        <Perk icon={<Database className="w-4 h-4" />}>
                            Ανοιχτά δεδομένα μέσω <a href="/docs" className="underline decoration-neutral-300 underline-offset-2">API</a>
                        </Perk>
                        <Perk icon={<Code className="w-4 h-4" />}>
                            Ανοιχτός κώδικας υπό AGPL v3
                        </Perk>
                        <Perk icon={<Eraser className="w-4 h-4" />}>
                            <a href="/corrections" className="underline decoration-neutral-300 underline-offset-2">Πολιτική διορθώσεων</a>
                        </Perk>
                        <Perk icon={<Rocket className="w-4 h-4" />}>
                            Συνεχής ανάπτυξη και βελτίωση
                        </Perk>
                        <Perk icon={<Package className="w-4 h-4" />}>
                            Μηδενικό κόστος ενσωμάτωσης
                        </Perk>
                        <Perk icon={<Clock className="w-4 h-4" />}>
                            Δωρεάν δοκιμαστική περίοδος
                        </Perk>
                    </div>
                </Section>

                {/* Tech specs (collapsed by default) */}
                <details className="group">
                    <summary className="cursor-pointer text-sm font-medium text-neutral-700 hover:text-neutral-900 select-none">
                        Τεχνικές προδιαγραφές
                        <span className="ml-2 text-neutral-400 group-open:hidden">+</span>
                        <span className="ml-2 text-neutral-400 hidden group-open:inline">−</span>
                    </summary>
                    <ul className="mt-4 space-y-2 text-sm text-neutral-700">
                        <li>• Cloud στη Digital Ocean (servers στην ΕΕ)</li>
                        <li>• Scribe (ElevenLabs) + PyAnnote για απομαγνητοφώνηση</li>
                        <li>• Claude (Anthropic) για συνόψεις και εξαγωγή θεμάτων</li>
                        <li>• Adaptive bitrate streaming μέσω mux.com έως 720p</li>
                        <li>• Διαθέσιμη σε όλους τους σύγχρονους περιηγητές</li>
                        <li>
                            • <a href="/privacy" className="underline decoration-neutral-300 underline-offset-2">Πολιτική απορρήτου</a> ·{" "}
                            <a href="/terms" className="underline decoration-neutral-300 underline-offset-2">Όροι χρήσης</a>
                        </li>
                    </ul>
                </details>

                {/* CTA */}
                <CTABox offer={offer} />

                {/* About link */}
                <p className="text-center text-sm text-neutral-600">
                    <a
                        href="/about"
                        className="underline decoration-neutral-300 underline-offset-2 hover:text-neutral-900"
                    >
                        Μάθετε περισσότερα για το OpenCouncil
                    </a>
                </p>

                {/* Signature + company */}
                <footer className="pt-8 border-t border-neutral-200 grid sm:grid-cols-2 gap-8 text-sm">
                    <div className="text-neutral-600 space-y-1">
                        <p className="font-medium text-neutral-900">OpenCouncil Μονοπρόσωπη Ι.Κ.Ε.</p>
                        <p>Λαλέχου 1, Νέο Ψυχικό 15451</p>
                        <p>ΑΦΜ 802666391 · ΓΕΜΗ 180529301000</p>
                        <p className="pt-2">
                            Ανήκει στην{" "}
                            <a href="https://schemalabs.gr" className="underline decoration-neutral-300 underline-offset-2">
                                Schema Labs ΑΜΚΕ
                            </a>
                            .
                        </p>
                    </div>
                    <div className="sm:text-right text-neutral-600">
                        <p>Με εκτίμηση,</p>
                        <p className="font-medium text-neutral-900 mt-2">{offer.respondToName}</p>
                        <p>{offer.respondToEmail}</p>
                        <p>{offer.respondToPhone}</p>
                    </div>
                </footer>
            </div>
        </div>
    );
}

// ─── Sub-components ─────────────────────────────────────────────────────────

function ActionBar({ offer }: { offer: OfferInZone }) {
    return (
        <div className="sticky top-0 z-10 bg-white/80 backdrop-blur-sm border-b border-neutral-200">
            <div className="max-w-4xl mx-auto px-4 sm:px-8 py-3 flex items-center justify-between gap-2">
                <a href="/" className="flex items-center gap-2 text-neutral-900">
                    <Image src="/logo.png" alt="OpenCouncil" width={28} height={28} />
                    <span className="tracking-tight">OpenCouncil</span>
                </a>
                <div className="flex items-center gap-2">
                    <CopyLinkButton offer={offer} />
                    <DocumentsDropdown offer={offer} />
                    <DownloadPdfButton offer={offer} />
                </div>
            </div>
        </div>
    );
}

function HeroSummary({ offer }: { offer: OfferInZone }) {
    const totals = calculateOfferTotals(offer);
    return (
        <div className="rounded-xl border border-neutral-200 bg-white">
            <div className="grid sm:grid-cols-2 siblings:border-t siblings:border-b-0 sm:siblings:border-t-0 sm:siblings:border-b-0 sm:siblings:border-l sm:siblings:border-r-0 siblings:border-neutral-200">
                <div className="p-6">
                    <p className="text-xs uppercase tracking-wider text-muted-foreground mb-2">
                        Συνολικό κόστος
                    </p>
                    <p className="text-3xl font-bold tracking-tight text-neutral-900">
                        {formatCurrency(totals.total)}
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">πλέον ΦΠΑ 24%</p>
                </div>
                <div className="p-6">
                    <p className="text-xs uppercase tracking-wider text-muted-foreground mb-2">
                        Διάρκεια
                    </p>
                    <p className="text-3xl font-bold tracking-tight text-neutral-900">
                        {totals.months} μήνες
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">
                        {formatDate(offer.startDate, offer.timeZone)} — {formatDate(offer.endDate, offer.timeZone)}
                    </p>
                </div>
            </div>
        </div>
    );
}

function Section({
    title,
    intro,
    children,
}: {
    title: string;
    intro?: React.ReactNode;
    children: React.ReactNode;
}) {
    return (
        <section className="space-y-4">
            <div>
                <h2
                    className="text-2xl font-semibold tracking-tight text-neutral-900"
                    style={{ textAlign: "left" }}
                >
                    {title}
                </h2>
                {intro && (
                    <p className="mt-2 text-neutral-600 max-w-2xl">{intro}</p>
                )}
            </div>
            {children}
        </section>
    );
}

function CostTable({ offer }: { offer: OfferInZone }) {
    // All line items, labels and amounts come from the shared breakdown —
    // the PDF renders the exact same data.
    const b = getOfferCostBreakdown(offer);

    return (
        <div className="rounded-xl border border-neutral-200 bg-white overflow-hidden">
            <table className="w-full text-sm">
                <thead>
                    <tr className="text-xs uppercase tracking-wider text-muted-foreground">
                        <th className="text-left font-medium px-5 py-3">Υπηρεσία</th>
                        <th className="text-right font-medium px-3 py-3 hidden sm:table-cell">Μονάδα</th>
                        <th className="text-right font-medium px-3 py-3 hidden sm:table-cell">Τιμή</th>
                        <th className="text-right font-medium px-5 py-3">Σύνολο</th>
                    </tr>
                </thead>
                <tbody>
                    {b.lines.map((line) => (
                        <CostRow
                            key={line.key}
                            label={line.label}
                            qty={line.qty}
                            rate={line.rate}
                            amount={line.amount}
                        />
                    ))}
                </tbody>
                <tfoot>
                    <SummaryRow variant="subtotal" label="Μερικό σύνολο" amount={b.subtotal} />
                    {b.discountAmount && (
                        <SummaryRow
                            variant="discount"
                            label={b.discountLabel!}
                            amount={`−${b.discountAmount}`}
                        />
                    )}
                    <SummaryRow variant="total" label="Σύνολο" amount={b.total} />
                </tfoot>
            </table>
            <p className="px-5 py-3 text-xs text-muted-foreground italic border-t border-neutral-200 text-right">
                Οι τιμές δεν περιλαμβάνουν ΦΠΑ.
            </p>
        </div>
    );
}

function CostRow({
    label,
    qty,
    rate,
    amount,
    muted,
}: {
    label: string;
    qty: string;
    rate: string;
    amount: string;
    muted?: boolean;
}) {
    const txt = muted ? "text-neutral-400" : "text-neutral-700";
    return (
        <tr className="border-t border-neutral-100">
            {/* The service name is the only column allowed to wrap — numeric
                columns stay on one line so amounts read cleanly. */}
            <td className={`px-5 py-3 w-full ${muted ? "text-neutral-500" : "text-neutral-900"}`}>
                {label}
                <div className="sm:hidden text-xs text-muted-foreground mt-0.5">
                    {qty} · {rate}
                </div>
            </td>
            <td className={`px-3 py-3 text-right hidden sm:table-cell whitespace-nowrap ${txt}`}>{qty}</td>
            <td className={`px-3 py-3 text-right hidden sm:table-cell whitespace-nowrap ${txt}`}>{rate}</td>
            <td className={`px-5 py-3 text-right font-medium whitespace-nowrap ${muted ? "text-neutral-500" : "text-neutral-900"}`}>
                {amount}
            </td>
        </tr>
    );
}

function SummaryRow({
    variant,
    label,
    amount,
}: {
    variant: "subtotal" | "discount" | "total";
    label: string;
    amount: string;
}) {
    const config: Record<typeof variant, { row?: string; cell: string; label: string; amount: string }> = {
        subtotal: {
            row: "border-t border-neutral-200",
            cell: "py-3",
            label: "text-neutral-600",
            amount: "font-medium",
        },
        discount: {
            cell: "py-3",
            label: "text-orange",
            amount: "font-medium text-orange",
        },
        total: {
            row: "border-t-2 border-neutral-900 bg-neutral-50",
            cell: "py-4",
            label: "font-semibold text-neutral-900",
            amount: "text-xl font-bold text-neutral-900",
        },
    };
    const s = config[variant];
    const labelCell = `px-5 ${s.cell} text-right ${s.label}`;
    // The label cell spans the numeric columns on desktop, but those columns
    // don't exist on mobile — a colSpan there would force phantom columns and
    // push the amount off-screen, so we render a separate mobile label cell.
    return (
        <tr className={s.row}>
            <td className={`${labelCell} hidden sm:table-cell`} colSpan={3}>
                {label}
            </td>
            <td className={`${labelCell} sm:hidden`}>
                {label}
            </td>
            <td className={`px-5 ${s.cell} text-right whitespace-nowrap ${s.amount}`}>
                {amount}
            </td>
        </tr>
    );
}

function PaymentPlan({ offer }: { offer: OfferInZone }) {
    const t = calculateOfferTotals(offer);
    return (
        <div className="rounded-xl border border-neutral-200 bg-white overflow-hidden">
            <table className="w-full text-sm">
                <thead>
                    <tr className="text-xs uppercase tracking-wider text-muted-foreground">
                        <th className="text-left font-medium px-5 py-3">Ημερομηνία</th>
                        <th className="text-right font-medium px-5 py-3">Ποσό</th>
                    </tr>
                </thead>
                <tbody>
                    {t.paymentPlan.map((p, i) => (
                        <tr key={i} className="border-t border-neutral-100">
                            <td className="px-5 py-3 inline-flex items-center gap-2">
                                <Receipt className="w-4 h-4 text-neutral-400" />
                                {formatDate(p.dueDate, offer.timeZone)}
                            </td>
                            <td className="px-5 py-3 text-right font-medium">
                                {formatCurrency(p.amount)}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function FeatureCard({
    icon,
    title,
    restriction,
    items,
}: {
    icon: React.ReactNode;
    title: string;
    restriction: string;
    items: React.ReactNode[];
}) {
    return (
        <div className="rounded-xl border border-neutral-200 bg-white p-6 flex flex-col">
            <div className="flex items-start gap-3">
                <span className="text-orange shrink-0 [&>svg]:w-8 [&>svg]:h-8">
                    {icon}
                </span>
                <div className="min-w-0 pt-0.5">
                    <h3 className="text-base font-semibold text-neutral-900 leading-tight">
                        {title}
                    </h3>
                    <p className="text-xs text-muted-foreground mt-1">{restriction}</p>
                </div>
            </div>
            <ul className="mt-4 space-y-2 text-sm text-neutral-700">
                {items.map((it, i) => (
                    <li key={i} className="flex gap-2">
                        <span className="text-neutral-400 mt-1.5 leading-none">·</span>
                        <span>{it}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
}

function ExtraCard({
    icon,
    title,
    description,
    term,
}: {
    icon: React.ReactNode;
    title: string;
    description: string;
    /** A billing term of the service, shown under the description. */
    term?: string;
}) {
    return (
        <div className="rounded-xl border border-neutral-200 bg-white p-5 flex gap-4">
            <span className="text-orange mt-0.5">{icon}</span>
            <div>
                <h4 className="font-semibold text-neutral-900">{title}</h4>
                <p className="text-sm text-neutral-600 mt-1">{description}</p>
                {term && <p className="text-sm text-neutral-900 mt-2">{term}</p>}
            </div>
        </div>
    );
}


function Perk({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
    return (
        <div className="flex items-center gap-2 text-sm">
            <span className="text-neutral-400">{icon}</span>
            <span>{children}</span>
        </div>
    );
}

function CTABox({ offer }: { offer: Offer }) {
    return (
        <div className="rounded-xl bg-orange-50 border border-orange-100 p-6 sm:p-8 text-center space-y-3">
            <h3 className="text-lg font-semibold text-neutral-900">
                Για να απαντήσετε σε αυτή τη προσφορά
            </h3>
            <p className="text-neutral-700">
                Στείλτε email στο{" "}
                <a href={`mailto:${offer.respondToEmail}`} className="font-medium underline decoration-neutral-300 underline-offset-2">
                    {offer.respondToEmail}
                </a>{" "}
                ή καλέστε στο{" "}
                <a href={`tel:${offer.respondToPhone}`} className="font-medium underline decoration-neutral-300 underline-offset-2">
                    {offer.respondToPhone}
                </a>
                .
            </p>
        </div>
    );
}

function CopyLinkButton({ offer }: { offer: Offer }) {
    const [copied, setCopied] = useState(false);
    const handleClick = async () => {
        const url = `${window.location.origin}/offer-letter/${offer.id}`;
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
    };
    return (
        <Button variant="outline" onClick={handleClick}>
            {copied ? <Check className="w-4 h-4 sm:mr-2" /> : <Copy className="w-4 h-4 sm:mr-2" />}
            <span className="hidden sm:inline">
                {copied ? "Αντιγράφηκε" : "Αντιγραφή link"}
            </span>
        </Button>
    );
}

