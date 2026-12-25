/**
 * Πρότυπο τεχνικής περιγραφής — .docx generator.
 *
 * Produces the technical-description document that a municipality or a region
 * needs for its procurement file, filled from an Offer. Conditional sections toggle on
 * offer flags and the budget table shows VAT-inclusive totals.
 *
 * The descriptive sections (buildTechnicalSectionChildren) are shared with
 * the Τεχνική Προσφορά document.
 *
 * Flag derivations:
 *   includesLivestreaming   = physical presence hours > 0
 *   includesEquipmentRental = equipment name/description present
 *   includesCorrectness     = correctness guarantee with hours > 0
 *
 * Discount note: procurement documents show no discount line — unit prices
 * are post-discount (see getOfferProcurementLines), so line totals and the
 * final total match the contracted amount.
 */
import { Document, PageBreak, Packer, Paragraph, TextRun } from "docx";
import type { AuthorityType, Offer } from "@prisma/client";
import { downloadBlob } from "@/lib/utils/download";
import { calculateOfferTotals, getPaymentSchedule } from "@/lib/pricing";
import {
    deriveOfferCpv,
    getOfferProcurementLines,
    offerGrammar,
    offerHasEquipment,
    offerHasPhysicalPresence,
    offerHasPresenceMinimumCharge,
    PRESENCE_MINIMUM_CHARGE_TERM,
    type ProcurementLine,
} from "@/lib/offers/display";
import { formatDate } from "@/lib/utils";
import { authorityNounEl } from "@/lib/utils/authority";
import {
    body,
    buildBudgetTable,
    bullet,
    eur,
    h1,
    h2,
    procurementDocument,
    SIZE,
    STYLE,
} from "./shared";

/**
 * The phrases of the description that the kind of the recipient changes and
 * that the shared Greek forms (AUTHORITY_FORMS_EL) do not hold: the bodies,
 * the adjectives, and two more forms of the word for the residents.
 */
const KIND_PHRASES: Record<AuthorityType, {
    bodies: string;
    staffGenitive: string;
    agendaGenitive: string;
    residentsGenitive: string;
    eachResident: string;
}> = {
    municipality: {
        bodies: "Δημοτικό Συμβούλιο, Δημοτική Επιτροπή, Συμβούλια Δημοτικών Κοινοτήτων και κάθε άλλο συλλογικό όργανο",
        staffGenitive: "δημοτικών υπαλλήλων",
        agendaGenitive: "της δημοτικής ατζέντας",
        residentsGenitive: "δημοτών",
        eachResident: "τον κάθε δημότη",
    },
    region: {
        bodies: "Περιφερειακό Συμβούλιο, Περιφερειακή Επιτροπή και κάθε άλλο συλλογικό όργανο",
        staffGenitive: "υπαλλήλων της περιφέρειας",
        agendaGenitive: "της περιφερειακής ατζέντας",
        residentsGenitive: "πολιτών",
        eachResident: "τον κάθε πολίτη",
    },
};

const BUDGET_LABELS: Record<ProcurementLine["key"], string> = {
    presence: "Μαγνητοσκόπηση και ζωντανή μετάδοση",
    equipment: "Ενοικίαση εξοπλισμού",
    ingestion: "Ψηφιοποίηση συνεδριάσεων",
    platform: "Παροχή διαδικτυακής πλατφόρμας",
    correctness: "Έλεγχος απομαγνητοφωνήσεων από άνθρωπο",
};

// ─── Descriptive sections (shared with Τεχνική Προσφορά) ────────────────────

export function buildTechnicalSectionChildren(offer: Offer): Paragraph[] {
    const totals = calculateOfferTotals(offer);
    const includesLivestreaming = offerHasPhysicalPresence(offer);
    const includesEquipmentRental = offerHasEquipment(offer);
    const includesCorrectness = offer.correctnessGuarantee && totals.hoursToGuarantee > 0;
    const startInFuture = offer.startDate > new Date();

    const G = offerGrammar(offer);
    const P = KIND_PHRASES[G.authorityType];
    // The description writes "στο δήμο" and "με το δήμο", the older spelling of the article.
    const accusative = `${G.accusative} ${authorityNounEl(G.authorityType, "accusative", { article: false })}`;
    // A contract once named one body only, and the meetings of the other bodies
    // stayed unpaid. The hours are a pool for every body of the authority.
    const anyBodyTerm = `Οι ώρες μπορούν να χρησιμοποιηθούν για συνεδριάσεις οποιουδήποτε συλλογικού οργάνου ${G.possessive}.`;

    return [
        // ── Intro ──
        h1("Τεχνική Περιγραφή"),
        body(
            `Αυτή η τεχνική περιγραφή αφορά την χρήση καινοτόμου διαδικτυακού πληροφοριακού συστήματος Ψηφιοποίησης Συνεδριάσεων Συλλογικών Οργάνων ${G.possessive} (${P.bodies}), με σκοπό την καλύτερη και ευκολότερη ενημέρωση των ${P.residentsGenitive} για τις συζητήσεις των συλλογικών οργάνων, καθώς και τη διευκόλυνση των αιρετών και ${P.staffGenitive} στο έργο τους.`
        ),
        body("Το πληροφοριακό σύστημα περιλαμβάνει:"),
        ...(includesLivestreaming
            ? [bullet("Τη μαγνητοσκόπηση και ζωντανή μετάδοση των συνεδριάσεων στο διαδίκτυο.")]
            : []),
        ...(includesEquipmentRental
            ? [bullet("Την ενοικίαση εξοπλισμού (κάμερες, μικρόφωνα και λοιπός εξοπλισμός συνεδριάσεων).")]
            : []),
        bullet("Την ψηφιοποίηση συνεδριάσεων."),
        bullet("Την παροχή διαδικτυακής πλατφόρμας."),
        bullet(`Τις προσωποποιημένες ενημερώσεις ${P.residentsGenitive} για θέματα ${P.agendaGenitive}.`),
        ...(includesCorrectness
            ? [bullet("Τον έλεγχο των απομαγνητοφωνήσεων από άνθρωπο.")]
            : []),
        bullet("Τις διαβουλεύσεις κανονιστικών πράξεων."),
        bullet("Επιπλέον προδιαγραφές και υπηρεσίες."),

        // ── Livestreaming ──
        ...(includesLivestreaming
            ? [
                  h2("Μαγνητοσκόπηση και ζωντανή μετάδοση"),
                  body(
                      `Η μαγνητοσκόπηση και ζωντανή μετάδοση θα καλύπτει έως ${offer.physicalPresenceHours} ώρες συνεδριάσεων κατά τη διάρκεια της σύμβασης. ${anyBodyTerm}`
                  ),
                  ...(offerHasPresenceMinimumCharge(offer) ? [body(PRESENCE_MINIMUM_CHARGE_TERM)] : []),
                  bullet("Ήχος + βίντεο, καλύπτοντας όλη τη διάρκεια της συνεδρίασης."),
                  bullet(`Αρχείο mp4 διαθέσιμο σ${accusative} μέσω της πλατφόρμας ή κατόπιν αιτήματος μέσω email.`),
                  bullet(
                      `Ζωντανή μετάδοση σε διαδικτυακή πλατφόρμα (π.χ. YouTube, Facebook), σε κανάλι ${G.possessive}, με ελεύθερη πρόσβαση.`
                  ),
                  bullet("Ποιότητα τουλάχιστον 720p και 30 FPS (εφόσον το επιτρέπει η σύνδεση)."),
                  bullet("Κάλυψη όλων των θέσεων ομιλίας με κοντινά πλάνα στους ομιλούντες."),
                  ...(!includesEquipmentRental
                      ? [
                            bullet(
                                "Ευθύνη του αναδόχου για την επιλογή, εγκατάσταση, λειτουργία, συντήρηση και τεχνική υποστήριξη του εξοπλισμού (κάμερες, καλώδια, σύνδεση με το σύστημα μικροφώνων), καθώς και ευθύνη για τυχόν βλάβες ή κλοπές."
                            ),
                            bullet(
                                `Συντήρηση μικροφώνων από ${G.def}: ${G.nominative} οφείλει να συντηρεί το σύστημα μικροφώνων που υπάρχει στην αίθουσα και την ασύρματη σύνδεση στο διαδίκτυο.`
                            ),
                        ]
                      : [
                            bullet(
                                `Σύνδεση στο διαδίκτυο: ${G.nominative} οφείλει να παρέχει σταθερή σύνδεση στο διαδίκτυο (Wi-Fi) στην αίθουσα συνεδριάσεων.`
                            ),
                        ]),
                  bullet(
                      "Δια ζώσης παρουσία αναδόχου τουλάχιστον 30 λεπτά πριν την έναρξη κάθε συνεδρίασης, παραμένοντας μέχρι το πέρας της."
                  ),
                  bullet("Κάλυψη διαδικτυακών και υβριδικών συνεδριάσεων."),
                  bullet(
                      "Προβολή διαφανειών ή άλλου οπτικοακουστικού υλικού κατά τη διάρκεια της συνεδρίασης, μετά από ενημέρωση."
                  ),
                  bullet("Κρυπτογραφημένη μετάδοση, ασφαλής αποθήκευση, backups."),
                  bullet(
                      `GDPR: ο ανάδοχος λειτουργεί ως Εκτελών την Επεξεργασία (Data Processor) και ${G.nominative} ως Υπεύθυνος Επεξεργασίας (Data Controller). Λεπτομέρειες στην ενότητα GDPR.`
                  ),
              ]
            : []),

        // ── Equipment rental ──
        ...(includesEquipmentRental
            ? [
                  h2("Ενοικίαση εξοπλισμού"),
                  ...(offer.equipmentRentalName ? [body(offer.equipmentRentalName, { bold: true })] : []),
                  ...(offer.equipmentRentalDescription ? [body(offer.equipmentRentalDescription)] : []),
                  body(`Η ενοικίαση καλύπτει τη διάρκεια της σύμβασης (${totals.months} μήνες).`),
                  bullet("Εγκατάσταση, συντήρηση και τεχνική υποστήριξη του εξοπλισμού από τον ανάδοχο."),
                  bullet(
                      "Σε περίπτωση βλάβης, ο ανάδοχος αναλαμβάνει την επισκευή ή αντικατάσταση εντός εύλογου χρονικού διαστήματος."
                  ),
                  bullet(
                      "Κυριότητα: ο εξοπλισμός παραμένει ιδιοκτησία του αναδόχου και επιστρέφεται στο τέλος της σύμβασης."
                  ),
              ]
            : []),

        // ── Digitization ──
        h2("Ψηφιοποίηση συνεδριάσεων"),
        body(
            `Η ψηφιοποίηση καλύπτει έως ${offer.hoursToIngest} ώρες συνεδριάσεων κατά τη διάρκεια της σύμβασης. ${anyBodyTerm}`
        ),
        bullet("Αυτόματη απομαγνητοφώνηση και αναγνώριση ομιλητών από το βίντεο και τον ήχο."),
        bullet("Παραγωγή συνόψεων από τις τοποθετήσεις των συμμετεχόντων."),
        bullet("Αναγνώριση θεμάτων και σύνδεση με την ημερήσια διάταξη."),
        bullet("Εξαγωγή τοποθεσίας για τα θέματα που αφορούν συγκεκριμένη περιοχή."),
        bullet("Μετατροπή υλικού σε MP4, MP3 και adaptive bitrate streaming."),
        bullet("Αυτόματη μεταφόρτωση στη διαδικτυακή πλατφόρμα."),
        bullet("Ολοκλήρωση εώς και 12 ώρες αφότου το αρχικό υλικό γίνει διαθέσιμο."),

        // ── Platform ──
        h2("Παροχή διαδικτυακής πλατφόρμας"),
        bullet("Διαθεσιμότητα από όλες τις σύγχρονες συσκευές και κινητά."),
        bullet("Ανοιχτό API για όλα τα δημόσια δεδομένα."),
        bullet("Πρόσβαση στις ψηφιοποιημένες συνεδριάσεις (απομαγνητοφώνηση, θέματα, συνόψεις)."),
        bullet("Διαδραστικός χάρτης θεμάτων με δυνατότητα pan και zoom."),
        bullet("Στατιστικά χρόνων ομιλίας και θεματολογίας."),
        bullet("Εξαγωγή απομαγνητοφώνησης σε PDF ή DOCX."),
        bullet("Σελίδες παρατάξεων και ομιλητών με στατιστικά και πρόσφατες τοποθετήσεις."),
        bullet("Αναζήτηση θεμάτων."),
        bullet("Adaptive bitrate streaming για όλο το οπτικοακουστικό υλικό."),
        bullet(
            "Αυτόματη παραγωγή υλικού για social media μετά από κάθε συνεδρίαση (σύντομα βίντεο και κείμενα με τα σημαντικότερα σημεία κάθε θέματος, έτοιμα για δημοσίευση)."
        ),
        bullet("Hosting σε cloud servers στην ΕΕ."),

        // ── Notifications ──
        h2(`Προσωποποιημένες ενημερώσεις ${P.residentsGenitive}`),
        body(
            `Η πλατφόρμα παρέχει σύστημα προσωποποιημένων ενημερώσεων προς τους ${G.demonym}, για τα θέματα ${P.agendaGenitive} που τους αφορούν.`
        ),
        bullet(
            `Δυνατότητα εγγραφής ${P.residentsGenitive} δίνοντας στοιχεία επικοινωνίας (τηλέφωνο ή email) και λίστα περιοχών/θεματικών που τους αφορούν.`
        ),
        bullet(
            `Εξαγωγή θεμάτων που αφορούν ${P.eachResident} ξεχωριστά, από την ημερήσια διάταξη και την απομαγνητοφώνηση.`
        ),
        bullet(
            "Αποστολή προσωποποιημένων μηνυμάτων μέσω email, SMS ή WhatsApp, πριν και μετά από κάθε συνεδρίαση."
        ),
        bullet(`Σελίδα διαχείρισης ενημερώσεων για τους ${G.demonym} (επεξεργασία προτιμήσεων, απεγγραφή).`),

        // ── Consultations ──
        h2("Διαβουλεύσεις κανονιστικών πράξεων"),
        body(`Η πλατφόρμα παρέχει λειτουργία δημόσιας διαβούλευσης για τις κανονιστικές πράξεις ${G.possessive}.`),
        bullet(
            `Λειτουργία διαβούλευσης για κανονιστικές πράξεις ${G.possessive}, με δημόσια σχόλια ανά άρθρο και κεφάλαιο.`
        ),
        bullet("Αυτόματες συνόψεις ανά κεφάλαιο και άρθρο."),
        bullet("Διαδραστικός χάρτης για τοποθεσίες της κανονιστικής, με δυνατότητα σχολίων ανά τοποθεσία."),
        bullet(`Δημοσίευση σχολίων στην πλατφόρμα και αποστολή σε email ${G.possessive}.`),

        // ── Correctness ──
        ...(includesCorrectness
            ? [
                  h2("Έλεγχος απομαγνητοφωνήσεων από άνθρωπο"),
                  body(
                      `Η αυτόματη απομαγνητοφώνηση που πραγματοποιείται κατά τη ψηφιοποίηση συνεδριάσεων ελέγχεται και διορθώνεται από εξειδικευμένο προσωπικό του αναδόχου, με σκοπό το να είναι κατάλληλη για τα πρακτικά ${G.possessive}.`
                  ),
                  bullet("Διόρθωση εντός 48 ωρών μετά τη διαθεσιμότητα του υλικού."),
                  bullet("Όλες οι διορθώσεις ορατές στη διαδικτυακή πλατφόρμα."),
                  bullet(`Καλύπτονται έως ${totals.hoursToGuarantee} ώρες κατά τη διάρκεια της σύμβασης.`),
              ]
            : []),

        // ── Extra provisions ──
        h2("Επιπλέον προδιαγραφές και υπηρεσίες"),
        bullet(
            "Μέρος αυτής της τεχνικής περιγραφής βασίζεται στο λογισμικό ανοιχτού κώδικα OpenCouncil (github.com/schemalabz/opencouncil), το οποίο μπορεί να εγκατασταθεί και να χρησιμοποιηθεί, και εμπορικά, από οποιονδήποτε, άρα και από άλλον οικονομικό φορέα, για την παροχή των ίδιων υπηρεσιών (άδεια GNU AGPL v3)."
        ),
        bullet("Ανοιχτά δεδομένα για όλα τα δημόσια δεδομένα της πλατφόρμας, σε κοινά αποδεκτή μορφή."),
        includesCorrectness
            ? bullet(
                  `Αποστολή της τελικής διορθωμένης απομαγνητοφώνησης σε email που υποδείξει ${G.nominative}, μετά από κάθε συνεδρίαση, σε μορφή .docx.`
              )
            : bullet(
                  `Αποστολή της απομαγνητοφώνησης κάθε συνεδρίασης σε email που υποδείξει ${G.nominative}, σε μορφή .docx.`
              ),
        bullet(`Τεχνική υποστήριξη για αιρετούς, υπαλλήλους και ${G.demonym}, μέσω τηλεφώνου ή email.`),
        bullet("Απομαγνητοφωνήσεις σε έντυπη μορφή ή USB/CD, έως 2 φορές το χρόνο, μετά από αίτημα."),

        // ── GDPR ──
        h2("Συμμόρφωση με το Γενικό Κανονισμό Προστασίας Δεδομένων"),
        ...(!includesLivestreaming
            ? [
                  body(
                      "Η ανάδοχος εταιρεία θα λειτουργεί ως Υπεύθυνος Επεξεργασίας (Data Controller), τόσο για την επεξεργασία των συνεδριάσεων, όσο και για την εγγραφή των χρηστών στη διαδικτυακή πλατφόρμα. Θα τηρεί όλες τις υποχρεώσεις του GDPR, και θα είναι υπεύθυνη για τη διαχείριση των υποκειμένων δεδομένων."
                  ),
              ]
            : [
                  body("Ο ανάδοχος έχει διπλό ρόλο υπό το Γενικό Κανονισμό Προστασίας Δεδομένων (GDPR):"),
                  body("1. Για το τμήμα της μαγνητοσκόπησης και ζωντανής μετάδοσης:", { bold: true }),
                  body(
                      `Η ανάδοχος εταιρεία λειτουργεί ως Εκτελών την Επεξεργασία (Data Processor), και ${G.nominative} ως Υπεύθυνος Επεξεργασίας (Data Controller). Ο ανάδοχος θα:`
                  ),
                  bullet(`Υπογράψει με ${accusative} Σύμβαση Επεξεργασίας Προσωπικών Δεδομένων (άρθρο 28 GDPR).`),
                  bullet("Εφαρμόσει τα απαιτούμενα τεχνικά και οργανωτικά μέτρα ασφαλείας."),
                  bullet(
                      `Συνεργαστεί με ${accusative} για την Εκτίμηση Αντικτύπου Προστασίας Δεδομένων, αν αυτή κριθεί απαραίτητη.`
                  ),
                  body("2. Για το τμήμα της ψηφιοποίησης και της παροχής διαδικτυακής πλατφόρμας:", {
                      bold: true,
                  }),
                  body(
                      "Ο ανάδοχος λειτουργεί ως Υπεύθυνος Επεξεργασίας (Data Controller) με κύρια νομική βάση το έννομο συμφέρον για τη βελτίωση της διαφάνειας των δημόσιων αποφάσεων. Ο ανάδοχος θα:"
                  ),
                  bullet("Τηρήσει όλες τις υποχρεώσεις του GDPR για υπεύθυνους επεξεργασίας."),
                  bullet("Διαχειριστεί τα δικαιώματα των υποκειμένων δεδομένων."),
              ]),

        // ── Duration ──
        h2("Διάρκεια"),
        startInFuture
            ? body(
                  `Ως ημερομηνία έναρξης της σύμβασης ορίζεται η ${formatDate(offer.startDate)}, και η σύμβαση έχει διάρκεια ${totals.months} μηνών (έως ${formatDate(offer.endDate)}). Όλες οι προδιαγραφόμενες υπηρεσίες μπορούν να χρησιμοποιηθούν μέχρι τη λήξη της σύμβασης ή μέχρι εξαντλήσεως τους.`
              )
            : body(
                  `Ως ημερομηνία έναρξης της σύμβασης ορίζεται η ημέρα υπογραφής της, και η σύμβαση έχει διάρκεια ${totals.months} μηνών. Όλες οι προδιαγραφόμενες υπηρεσίες μπορούν να χρησιμοποιηθούν μέχρι τη λήξη της σύμβασης ή μέχρι εξαντλήσεως τους.`
              ),
    ];
}

/**
 * The payment sentence. It must agree with the payment plan of the offer page,
 * so both come from the schedule of the offer's version (PAYMENT_SCHEDULES).
 */
function paymentTerm(offer: Offer): string {
    if (getPaymentSchedule(offer.version || 1) === "halves") {
        return "Η πληρωμή θα γίνει σε δύο ισόποσες δόσεις.";
    }
    return calculateOfferTotals(offer).paymentPlan.length === 1
        ? "Η πληρωμή θα γίνει σε μία δόση."
        : "Η πληρωμή θα γίνεται τμηματικά, ανά τρίμηνο (τέσσερις δόσεις ανά έτος σύμβασης).";
}

// ─── Document ───────────────────────────────────────────────────────────────

export function buildTechnicalDescriptionDoc(offer: Offer): Document {
    const lines = getOfferProcurementLines(offer);
    const { table, totalWithVat } = buildBudgetTable(lines, BUDGET_LABELS, {
        subtotal: calculateOfferTotals(offer).total,
    });
    const cpv = deriveOfferCpv(offer);

    const cover: Paragraph[] = [
        new Paragraph({ style: STYLE.NORMAL, spacing: { before: 2400 }, children: [] }),
        new Paragraph({
            style: STYLE.CENTERED,
            spacing: { after: 240 },
            children: [
                new TextRun({
                    text: "Διαδικτυακό Πληροφοριακό Σύστημα Ψηφιοποίησης Συνεδριάσεων Συλλογικών Οργάνων",
                    size: SIZE.COVER_TITLE,
                    bold: true,
                }),
            ],
        }),
        new Paragraph({
            style: STYLE.CENTERED,
            spacing: { after: 240 },
            children: [new TextRun({ text: "Τεχνική Περιγραφή", size: SIZE.COVER_SUB })],
        }),
        new Paragraph({
            style: STYLE.CENTERED,
            spacing: { after: 240 },
            children: [new TextRun({ text: `CPV: ${cpv}`, size: SIZE.COVER_SUB })],
        }),
        new Paragraph({
            style: STYLE.CENTERED,
            spacing: { after: 720 },
            children: [
                new TextRun({
                    text: `Συνολικός Προϋπολογισμός ${eur(totalWithVat)} (συμπ. ΦΠΑ)`,
                    size: SIZE.COVER_SUB,
                    bold: true,
                }),
            ],
        }),
        new Paragraph({ style: STYLE.NORMAL, children: [new PageBreak()] }),
    ];

    return procurementDocument({
        title: `Τεχνική Περιγραφή — ${offer.recipientName}`,
        children: [
            ...cover,
            ...buildTechnicalSectionChildren(offer),
            h2("Προϋπολογισμός"),
            table,
            h2("Πληρωμή"),
            body(paymentTerm(offer)),
        ],
    });
}

/** Generate the document and trigger a browser download. */
export async function downloadTechnicalDescription(offer: Offer): Promise<void> {
    const doc = buildTechnicalDescriptionDoc(offer);
    const blob = await Packer.toBlob(doc);
    downloadBlob(blob, `Τεχνική Περιγραφή - ${offer.recipientName}.docx`);
}
