/**
 * Οικονομική Προσφορά — .docx generator.
 *
 * The formal financial offer submitted to a municipality's procurement file:
 * company letterhead on every page, project/CPV/μελέτη/πρωτόκολλο intro
 * block, the total in Greek words + figures (πλέον and συμπεριλαμβανομένου
 * ΦΠΑ), the cost table, and the legal-representative signature.
 *
 * Project parameters (όνομα έργου, αριθμός μελέτης, αριθμός πρωτοκόλλου,
 * CPV) come from the user via the documents dialog.
 */
import { PageBreak, Packer, Paragraph, TextRun } from "docx";
import type { Document } from "docx";
import type { OfferInZone } from "@/lib/offers/state";
import { downloadBlob } from "@/lib/utils/download";
import {
    getOfferProcurementLines,
    offerHasPresenceMinimumCharge,
    PRESENCE_MINIMUM_CHARGE_TERM,
    type ProcurementLine,
} from "@/lib/offers/display";
import { calculateOfferTotals } from "@/lib/pricing";
import { euroAmountInWords } from "@/lib/formatters/currencyWords";
import {
    buildBudgetTable,
    buildDocTitle,
    buildProcurementIntro,
    buildSignature,
    eur,
    getLogoData,
    procurementDocument,
    SIZE,
    STYLE,
    type ProcurementDocParams,
} from "./shared";

const FINANCIAL_LABELS: Record<ProcurementLine["key"], string> = {
    presence: "Μαγνητοσκόπηση και ζωντανή μετάδοση συνεδριάσεων",
    equipment: "Παροχή εξοπλισμού μαγνητοσκόπησης / ζωντανής μετάδοσης συνεδριάσεων Δ.Σ.",
    ingestion: "Ψηφιοποίηση συνεδριάσεων Δ.Ε. & Δ.Σ.",
    platform: "Καταχώρηση σε διαδικτυακή πλατφόρμα ταξινομημένων δεδομένων συνεδριάσεων",
    correctness: "Έλεγχος απομαγνητοφωνήσεων από άνθρωπο",
};

export async function buildFinancialOfferDoc(
    offer: OfferInZone,
    params: ProcurementDocParams
): Promise<Document> {
    const logo = await getLogoData();
    const lines = getOfferProcurementLines(offer);
    // Binding totals come from calculateOfferTotals so the stated contract
    // price matches the offer letter to the cent; lines are presentational.
    const { table, subtotal, totalWithVat } = buildBudgetTable(lines, FINANCIAL_LABELS, {
        includeBundledRow: false,
        subtotal: calculateOfferTotals(offer).total,
    });

    const totalSentence = new Paragraph({
        style: STYLE.NORMAL,
        spacing: { before: 240, after: 240 },
        children: [
            new TextRun({
                text: "Το συνολικό τίμημα για την εκτέλεση της ως άνω υπηρεσίας ανέρχεται σε ",
                size: SIZE.BODY,
            }),
            new TextRun({
                text: `${euroAmountInWords(subtotal)} (${eur(subtotal)}) πλέον ΦΠΑ`,
                size: SIZE.BODY,
                bold: true,
            }),
            new TextRun({ text: ", ήτοι ", size: SIZE.BODY }),
            new TextRun({
                text: `${euroAmountInWords(totalWithVat)} (${eur(totalWithVat)}) συμπεριλαμβανομένου ΦΠΑ`,
                size: SIZE.BODY,
                bold: true,
            }),
            new TextRun({ text: ". Αυτή η τιμή προκύπτει ως εξής:", size: SIZE.BODY }),
        ],
    });

    return procurementDocument({
        title: `Οικονομική Προσφορά — ${offer.recipientName}`,
        letterhead: true,
        children: [
            ...buildDocTitle(logo, "ΟΙΚΟΝΟΜΙΚΗ ΠΡΟΣΦΟΡΑ"),
            ...buildProcurementIntro(offer, params, "οικονομική"),
            totalSentence,
            new Paragraph({ style: STYLE.NORMAL, children: [new PageBreak()] }),
            table,
            ...(offerHasPresenceMinimumCharge(offer)
                ? [
                      new Paragraph({
                          style: STYLE.NORMAL,
                          spacing: { before: 240 },
                          children: [
                              new TextRun({
                                  text: `${FINANCIAL_LABELS.presence}: ${PRESENCE_MINIMUM_CHARGE_TERM}`,
                                  size: SIZE.BODY,
                              }),
                          ],
                      }),
                  ]
                : []),
            ...buildSignature(),
        ],
    });
}

/** Generate the document and trigger a browser download. */
export async function downloadFinancialOffer(
    offer: OfferInZone,
    params: ProcurementDocParams
): Promise<void> {
    const doc = await buildFinancialOfferDoc(offer, params);
    const blob = await Packer.toBlob(doc);
    downloadBlob(blob, `Οικονομική Προσφορά - ${offer.recipientName}.docx`);
}
