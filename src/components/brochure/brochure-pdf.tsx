/**
 * Trifold A4 brochure for municipal councilors — client-side PDF via
 * @react-pdf/renderer, sharing the offer PDF's brand primitives.
 *
 * Two landscape A4 pages, each split in three 99mm panels (roll fold):
 *   Page 1 (outside): [flap that folds in | back cover | front cover]
 *   Page 2 (inside):  [Ανοιχτότητα | Αποδοτικότητα | Πώς δουλεύει]
 * Tiny fold ticks sit in the top/bottom margins as folding guides for
 * office-printed copies.
 *
 * Content mirrors the /about and /explain pages; live platform stats are
 * injected by the caller.
 */
import { Document, Page, View, Text, Image } from "@react-pdf/renderer";
import type { AdministrativeBodyType } from "@prisma/client";
import { ASSET_BASE, BrandLockup, C, greekUpper, LucideIcon, QRCode } from "@/components/pdf/shared";
import type { ICON_PATHS } from "@/components/pdf/shared";
import { bodyTypesPhrase, BROCHURE_TEAM } from "@/lib/brochure";
import { officialNameForms } from "@/lib/utils/authority";

export interface BrochureCity {
    id: string;
    /** Nominative municipality name, e.g. "Δήμος Αργιθέας". */
    nameMunicipality: string;
    /** ΑΔΑΜ of the currently in-effect contract, if the city has one. */
    adam?: string;
    /**
     * Administrative body types with at least one released meeting (from the
     * /explain coverage data). Narrows the cover subtitle to what we actually
     * cover in this municipality; empty/undefined falls back to the generic
     * phrase.
     */
    coveredBodyTypes?: AdministrativeBodyType[];
}

export interface BrochureData {
    stats: {
        municipalityCount: number;
        subjectCount: number;
        meetingHours: number;
    };
    /** Origin for QR links, e.g. https://opencouncil.gr */
    baseUrl: string;
    contactEmail: string;
    contactPhone: string;
    /**
     * City variant: handed to councilors during a presentation at that
     * municipality. Names the city on the cover, points the QR codes to the
     * city's page, and swaps the sales framing for a feedback invitation.
     */
    city?: BrochureCity;
    /** Partner municipalities — PNG/JPEG logo URLs with names (no SVG). */
    partners: Array<{ name: string; logo: string }>;
}

// "Δήμος Αργιθέας" → "στον Δήμο Αργιθέας", "Περιφέρεια Κρήτης" → "στην Περιφέρεια Κρήτης".
// The brochure addresses municipalities, so a name with no word of its kind reads as one.
function atAuthority(nameMunicipality: string): string {
    const { accusative, feminine } = officialNameForms(nameMunicipality, "municipality");
    return `${feminine ? "στην" : "στον"} ${accusative}`;
}

/**
 * Cover subtitle. The city variant names only the administrative body types
 * we actually cover there (per the /explain coverage data), with matching
 * Greek agreement; the generic variant lists all three.
 */
function coverSubtitle(data: BrochureData): string {
    const types = data.city?.coveredBodyTypes;
    if (types && types.length > 0) {
        const { subject, feminine } = bodyTypesPhrase(types);
        return feminine
            ? `${subject} — πιο ανοιχτές για τους δημότες, πιο αποδοτικές για τις υπηρεσίες.`
            : `${subject} — πιο ανοιχτά για τους δημότες, πιο αποδοτικά για τις υπηρεσίες.`;
    }
    return "Δημοτικά συμβούλια, επιτροπές και κοινότητες — πιο ανοιχτά για τους δημότες, πιο αποδοτικά για τις υπηρεσίες.";
}

// A4 landscape: 841.89 × 595.28pt → three equal panels.
const PAGE_W = 841.89;
const PAGE_H = 595.28;
const PANEL_W = PAGE_W / 3;
const PANEL_PAD = 26;

// Round down to the nearest `step` and present as "1.900+".
function approx(n: number, step: number): string {
    const floored = Math.floor(n / step) * step;
    if (floored <= 0) return String(n);
    return `${floored.toLocaleString("el-GR")}+`;
}

// ─── Building blocks ────────────────────────────────────────────────────────

function FoldTicks() {
    // 6pt ticks at both fold lines, top and bottom — inside the margin, so
    // they never collide with content.
    return (
        <>
            {[PANEL_W, PANEL_W * 2].map(x => (
                <View key={x}>
                    <View
                        style={{
                            position: "absolute",
                            left: x,
                            top: 0,
                            width: 0.5,
                            height: 6,
                            backgroundColor: C.light,
                        }}
                    />
                    <View
                        style={{
                            position: "absolute",
                            left: x,
                            top: PAGE_H - 6,
                            width: 0.5,
                            height: 6,
                            backgroundColor: C.light,
                        }}
                    />
                </View>
            ))}
        </>
    );
}

function Panel({
    children,
    style,
}: {
    children: React.ReactNode;
    style?: object;
}) {
    return (
        <View
            style={{
                width: PANEL_W,
                height: PAGE_H,
                padding: PANEL_PAD,
                display: "flex",
                flexDirection: "column",
                ...style,
            }}
        >
            {children}
        </View>
    );
}

function PanelTitle({ kicker, title }: { kicker: string; title: string }) {
    return (
        <View style={{ marginBottom: 14 }}>
            <Text style={{ fontSize: 8.5, color: C.accent, letterSpacing: 1, marginBottom: 5 }}>
                {greekUpper(kicker)}
            </Text>
            <Text style={{ fontSize: 16, fontWeight: 600, color: C.ink, lineHeight: 1.25 }}>
                {title}
            </Text>
        </View>
    );
}

function Feature({
    icon,
    title,
    text,
    badge,
}: {
    icon: keyof typeof ICON_PATHS;
    title: string;
    text: string;
    badge?: string;
}) {
    return (
        <View style={{ flexDirection: "row", gap: 10, marginBottom: 10 }}>
            <View
                style={{
                    width: 27,
                    height: 27,
                    borderRadius: 7,
                    backgroundColor: C.accentSoft,
                    alignItems: "center",
                    justifyContent: "center",
                    marginTop: 1,
                }}
            >
                <LucideIcon name={icon} size={15} />
            </View>
            <View style={{ flex: 1 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                    <Text style={{ fontSize: 11, fontWeight: 600, color: C.ink }}>{title}</Text>
                    {badge && (
                        <Text
                            style={{
                                fontSize: 6.5,
                                color: C.accent,
                                borderWidth: 0.5,
                                borderColor: C.accent,
                                borderRadius: 3,
                                paddingHorizontal: 3,
                                paddingVertical: 1,
                            }}
                        >
                            {greekUpper(badge)}
                        </Text>
                    )}
                </View>
                <Text style={{ fontSize: 9, color: C.body, lineHeight: 1.5, marginTop: 3 }}>
                    {text}
                </Text>
            </View>
        </View>
    );
}

/**
 * Screenshot presented inside a minimal browser-window mockup: hairline
 * border, rounded corners, a chrome bar with traffic-light dots and the URL.
 * `aspect` is the screenshot's width/height ratio (both shipped assets are
 * 1600×1000).
 */
function BrowserFrame({
    src,
    url,
    width,
    aspect = 1.6,
}: {
    src: string;
    url: string;
    width: number;
    aspect?: number;
}) {
    const BAR_H = 13;
    return (
        <View
            style={{
                width,
                flexShrink: 0,
                borderWidth: 0.75,
                borderColor: C.line,
                borderRadius: 6,
                overflow: "hidden",
                backgroundColor: "#ffffff",
            }}
        >
            <View
                style={{
                    height: BAR_H,
                    backgroundColor: C.surface,
                    borderBottomWidth: 0.5,
                    borderBottomColor: C.line,
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: 6,
                }}
            >
                <View style={{ flexDirection: "row", gap: 2.5 }}>
                    {["#fc5753", "#fdbc40", "#33c748"].map(dot => (
                        <View
                            key={dot}
                            style={{
                                width: 3.5,
                                height: 3.5,
                                borderRadius: 1.75,
                                backgroundColor: dot,
                            }}
                        />
                    ))}
                </View>
                <View
                    style={{
                        flex: 1,
                        marginHorizontal: 8,
                        backgroundColor: "#ffffff",
                        borderRadius: 3,
                        borderWidth: 0.5,
                        borderColor: C.line,
                        paddingVertical: 1.5,
                        alignItems: "center",
                    }}
                >
                    <Text style={{ fontSize: 4.5, color: C.mid }}>{url}</Text>
                </View>
                <View style={{ width: 12 }} />
            </View>
            {/* eslint-disable-next-line jsx-a11y/alt-text -- react-pdf Image */}
            <Image src={src} style={{ width: "100%", height: width / aspect, flexShrink: 0, objectFit: "cover" }} />
        </View>
    );
}

// ─── Outside: flap ──────────────────────────────────────────────────────────

// The quote and the call to action below the partners have a fixed height, so
// the partners must fit in what is left: 6 rows of crests, or 10 lines of names.
const CREST_COLUMNS = 3;
const CREST_ROWS_MAX = 6;
const CREST_SIZE = 15;
const CREST_GAP = 4;
const CREST_NAME_W = (PANEL_W - PANEL_PAD * 2) / CREST_COLUMNS - CREST_SIZE - CREST_GAP - 1;
const NAME_LINES_MAX = 10;

/**
 * The type size of a name next to its crest. react-pdf does not break a word,
 * so a word wider than the column runs into the next crest. Only the longest
 * names ("Αλεξανδρούπολης") get a smaller size. 0.59 em is the width of one
 * Greek letter in the brand font, on average in a long word.
 */
function crestNameSize(name: string): number {
    const longestWord = Math.max(...name.split(/\s/).map(word => word.length));
    return Math.min(7.5, CREST_NAME_W / (longestWord * 0.59));
}

/**
 * The partner municipalities. A crest with each name while the rows fit on the
 * flap, then the names alone as running text. The text stops at its last line
 * with an ellipsis, because the heading already gives the total.
 */
function PartnerList({ partners }: { partners: BrochureData["partners"] }) {
    if (partners.length > CREST_COLUMNS * CREST_ROWS_MAX) {
        return (
            <Text
                style={{
                    fontSize: 8.5,
                    color: C.body,
                    lineHeight: 1.5,
                    maxLines: NAME_LINES_MAX,
                    textOverflow: "ellipsis",
                }}
            >
                {partners.map(partner => partner.name).join("\u00A0· ")}
            </Text>
        );
    }
    return (
        <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: 6 }}>
            {partners.map(partner => (
                <View
                    key={partner.name}
                    style={{
                        width: `${100 / CREST_COLUMNS}%`,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: CREST_GAP,
                    }}
                >
                    <View
                        style={{
                            width: CREST_SIZE,
                            height: CREST_SIZE,
                            alignItems: "center",
                            justifyContent: "center",
                        }}
                    >
                        {/* eslint-disable-next-line jsx-a11y/alt-text -- react-pdf Image */}
                        <Image
                            src={partner.logo}
                            style={{
                                maxWidth: CREST_SIZE,
                                maxHeight: CREST_SIZE,
                                objectFit: "contain",
                            }}
                        />
                    </View>
                    <Text
                        style={{
                            width: CREST_NAME_W,
                            fontSize: crestNameSize(partner.name),
                            color: C.body,
                            lineHeight: 1.15,
                        }}
                    >
                        {partner.name}
                    </Text>
                </View>
            ))}
        </View>
    );
}

function FlapPanel({ data }: { data: BrochureData }) {
    return (
        <Panel style={{ backgroundColor: C.surface }}>
            {data.partners.length > 0 && (
                <View style={{ marginBottom: 10 }}>
                    <Text
                        style={{ fontSize: 8.5, color: C.accent, letterSpacing: 1, marginBottom: 9 }}
                    >
                        {greekUpper(`Σε ${data.stats.municipalityCount} δήμους στην Ελλάδα`)}
                    </Text>
                    <PartnerList partners={data.partners} />
                </View>
            )}

            <View style={{ flex: 1, justifyContent: "center", paddingBottom: 10 }}>
                <Text style={{ fontSize: 30, color: C.accent, lineHeight: 0.8 }}>“</Text>
                <Text style={{ fontSize: 14.5, color: C.ink, lineHeight: 1.45, fontWeight: 500 }}>
                    Μέσα στα πρώτα πέντε λεπτά κατάλαβα πως ήταν κάτι το διαφορετικό.
                </Text>
                <Text style={{ fontSize: 8.5, color: C.body, marginTop: 9, lineHeight: 1.4 }}>
                    Προϊσταμένη Δ/νσης Προγραμματισμού, Οργάνωσης και Πληροφορικής
                </Text>
                <Text style={{ fontSize: 8.5, color: C.body, marginTop: 1.5 }}>Δήμος Χανίων</Text>
            </View>

            <View
                style={{
                    borderTopWidth: 0.5,
                    borderTopColor: C.line,
                    paddingTop: 14,
                }}
            >
                {data.city ? (
                    <>
                        <Text
                            style={{ fontSize: 12, fontWeight: 600, color: C.ink, lineHeight: 1.35 }}
                        >
                            Η γνώμη σας μετράει.
                        </Text>
                        <Text style={{ fontSize: 9, color: C.body, lineHeight: 1.5, marginTop: 7 }}>
                            Το OpenCouncil διαμορφώνεται μαζί με τους ανθρώπους της
                            αυτοδιοίκησης. Πείτε μας τι λείπει, τι δεν δουλεύει και τι θα
                            θέλατε να δείτε — κάθε παρατήρηση φτάνει κατευθείαν στην ομάδα
                            που το φτιάχνει.
                        </Text>
                    </>
                ) : (
                    <>
                        <Text
                            style={{ fontSize: 12, fontWeight: 600, color: C.ink, lineHeight: 1.35 }}
                        >
                            Ξεκινά στον δήμο σας σε ημέρες — όχι μήνες.
                        </Text>
                        <View style={{ marginTop: 9, gap: 6 }}>
                            <View style={{ flexDirection: "row", gap: 6 }}>
                                <Text style={{ fontSize: 9, color: C.accent }}>·</Text>
                                <Text style={{ flex: 1, fontSize: 9, color: C.body, lineHeight: 1.45 }}>
                                    Δωρεάν δοκιμαστική περίοδος, για όσο χρόνο χρειάζεστε.
                                </Text>
                            </View>
                            <View style={{ flexDirection: "row", gap: 6 }}>
                                <Text style={{ fontSize: 9, color: C.accent }}>·</Text>
                                <Text style={{ flex: 1, fontSize: 9, color: C.body, lineHeight: 1.45 }}>
                                    Κόστος συγκρίσιμο με τον σημερινό σας πάροχο
                                    απομαγνητοφώνησης — με δεκαπλάσια λειτουργικότητα.
                                </Text>
                            </View>
                            <View style={{ flexDirection: "row", gap: 6 }}>
                                <Text style={{ fontSize: 9, color: C.accent }}>·</Text>
                                <Text style={{ flex: 1, fontSize: 9, color: C.body, lineHeight: 1.45 }}>
                                    Χωρίς κόστος ενσωμάτωσης — αρκεί ένα βίντεο ή ηχητικό
                                    αρχείο.
                                </Text>
                            </View>
                        </View>
                    </>
                )}
                <View
                    style={{
                        marginTop: 13,
                        backgroundColor: C.ink,
                        borderRadius: 6,
                        paddingVertical: 10,
                        paddingHorizontal: 12,
                    }}
                >
                    <Text style={{ fontSize: 9.5, fontWeight: 600, color: "#ffffff" }}>
                        {data.city ? "Καλέστε μας ή γράψτε μας" : "Κλείστε μία παρουσίαση"}
                    </Text>
                    <Text style={{ fontSize: 8.5, color: "#d4d4d4", marginTop: 2.5 }}>
                        {data.contactEmail} · {data.contactPhone}
                    </Text>
                </View>
            </View>
        </Panel>
    );
}

// ─── Outside: back cover ────────────────────────────────────────────────────

function BackPanel({ data }: { data: BrochureData }) {
    // The city variant adds the ΑΔΑΜ paragraph, which leaves less room for
    // the collage. Each variant gets a collage pre-composed at its exact
    // display aspect (1600×1000 and 1600×696), so nothing is ever cropped.
    const hasAdam = Boolean(data.city?.adam);
    const officeSrc = hasAdam ? "office-city.jpg" : "office.jpg";
    const photoHeight = (PANEL_W - PANEL_PAD * 2) * (hasAdam ? 696 / 1600 : 1000 / 1600);
    return (
        <Panel>
            <PanelTitle kicker="Η ομάδα" title="Οι άνθρωποι πίσω από το OpenCouncil" />

            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
                {BROCHURE_TEAM.map(member => (
                    <View key={member.name} style={{ width: 60, alignItems: "center" }}>
                        {/* eslint-disable-next-line jsx-a11y/alt-text -- react-pdf Image */}
                        <Image
                            src={`${ASSET_BASE}${member.image}`}
                            style={{
                                width: 40,
                                height: 40,
                                borderRadius: 20,
                                objectFit: "cover",
                            }}
                        />
                        <Text
                            style={{
                                fontSize: 7.5,
                                color: C.body,
                                textAlign: "center",
                                marginTop: 3,
                                lineHeight: 1.3,
                            }}
                        >
                            {member.name}
                        </Text>
                    </View>
                ))}
            </View>

            <View style={{ flex: 1 }} />

            {/* Office collage: storefront backdrop, the team inset — pre-composed
                so the brochure and /about share the exact same artwork. */}
            {/* eslint-disable-next-line jsx-a11y/alt-text -- react-pdf Image */}
            <Image
                src={`${ASSET_BASE}/brochure/${officeSrc}`}
                style={{
                    width: PANEL_W - PANEL_PAD * 2,
                    height: photoHeight,
                    borderRadius: 6,
                    objectFit: "cover",
                    marginBottom: 5,
                }}
            />
            <Text style={{ fontSize: 8, color: C.body, lineHeight: 1.4, marginBottom: 12 }}>
                Τα γραφεία μας είναι ανοιχτά και μπορείτε να μας επισκεφτείτε —
                Σμολένσκι 22, Εξάρχεια.
            </Text>

            <Text style={{ fontSize: 8, color: C.body, lineHeight: 1.5, marginBottom: 10 }}>
                Η OpenCouncil Μονοπρόσωπη Ι.Κ.Ε. ανήκει εξ ολοκλήρου στη Schema Labs,
                μη-κερδοσκοπική εταιρεία. Ο κώδικάς μας είναι ανοιχτός, με άδεια AGPL v3 —
                κάθε γραμμή είναι δημόσια.
            </Text>

            {data.city?.adam && (
                <Text style={{ fontSize: 8, color: C.body, lineHeight: 1.5, marginBottom: 10 }}>
                    Το OpenCouncil λειτουργεί{" "}
                    {atAuthority(data.city.nameMunicipality)} με σύμβαση με ΑΔΑΜ{" "}
                    {data.city.adam}. Ο τρόπος τιμολόγησης είναι δημόσια διαθέσιμος στο
                    opencouncil.gr/about.
                </Text>
            )}

            <View
                style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 12,
                    borderTopWidth: 0.5,
                    borderTopColor: C.line,
                    paddingTop: 14,
                }}
            >
                <View style={{ alignItems: "center", gap: 3 }}>
                    <QRCode
                        value={data.city ? `${data.baseUrl}/${data.city.id}` : `${data.baseUrl}/about`}
                        size={54}
                    />
                    {data.city && (
                        <Text style={{ fontSize: 6, color: C.mid }}>
                            opencouncil.gr/{data.city.id}
                        </Text>
                    )}
                </View>
                <View style={{ flex: 1, gap: 5 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                        <LucideIcon name="mail" size={9.5} color={C.mid} />
                        <Text style={{ fontSize: 9, color: C.body }}>{data.contactEmail}</Text>
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                        <LucideIcon name="phone" size={9.5} color={C.mid} />
                        <Text style={{ fontSize: 9, color: C.body }}>{data.contactPhone}</Text>
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                        <LucideIcon name="globe" size={9.5} color={C.mid} />
                        <Text style={{ fontSize: 9, color: C.body }}>opencouncil.gr</Text>
                    </View>
                </View>
            </View>
        </Panel>
    );
}

// ─── Outside: front cover ───────────────────────────────────────────────────

function FrontPanel({ data }: { data: BrochureData }) {
    const stats = [
        { value: String(data.stats.municipalityCount), label: "δήμοι" },
        { value: approx(data.stats.subjectCount, 100), label: "θέματα" },
        { value: approx(data.stats.meetingHours, 100), label: "ώρες συνεδριάσεων" },
    ];

    return (
        <Panel>
            {/* A word of about 18 pt, its size before the brand book fix. */}
            <BrandLockup markWidth={35.4} />

            <View style={{ flex: 1, justifyContent: "center" }}>
                {data.city ? (
                    <>
                        <Text style={{ fontSize: 22, fontWeight: 700, color: C.ink, lineHeight: 1.2 }}>
                            Το OpenCouncil
                        </Text>
                        <Text style={{ fontSize: 22, fontWeight: 700, color: C.accent, lineHeight: 1.2 }}>
                            {atAuthority(data.city.nameMunicipality)}
                        </Text>
                    </>
                ) : (
                    <>
                        <Text style={{ fontSize: 22, fontWeight: 700, color: C.ink, lineHeight: 1.2 }}>
                            Το λειτουργικό σύστημα
                        </Text>
                        <Text style={{ fontSize: 22, fontWeight: 700, color: C.accent, lineHeight: 1.2 }}>
                            των συλλογικών οργάνων
                        </Text>
                    </>
                )}
                <Text style={{ fontSize: 10.5, color: C.body, lineHeight: 1.55, marginTop: 12 }}>
                    {coverSubtitle(data)}
                </Text>
                <View style={{ marginTop: 16 }}>
                    <BrowserFrame
                        src={`${ASSET_BASE}/brochure/homepage.jpg`}
                        url="opencouncil.gr"
                        width={PANEL_W - PANEL_PAD * 2}
                    />
                </View>
            </View>

            <View
                style={{
                    flexDirection: "row",
                    backgroundColor: C.accentSoft,
                    borderRadius: 8,
                    paddingVertical: 13,
                    paddingHorizontal: 4,
                    marginBottom: 12,
                }}
            >
                {stats.map((stat, i) => (
                    <View
                        key={stat.label}
                        // Grow from the width of the content: equal columns are
                        // too narrow for a five-digit figure.
                        style={{
                            flexGrow: 1,
                            alignItems: "center",
                            paddingHorizontal: 6,
                            borderLeftWidth: i === 0 ? 0 : 0.5,
                            borderLeftColor: C.line,
                        }}
                    >
                        <Text style={{ fontSize: 20, fontWeight: 700, color: C.accent }}>
                            {stat.value}
                        </Text>
                        <Text style={{ fontSize: 7, color: C.body, marginTop: 3 }}>
                            {stat.label}
                        </Text>
                    </View>
                ))}
            </View>

            <Text style={{ fontSize: 8.5, color: C.body, lineHeight: 1.4 }}>
                Από τον Δήμο Σαμοθράκης μέχρι τον Δήμο Αθηναίων ·{" "}
                {data.city ? `opencouncil.gr/${data.city.id}` : "opencouncil.gr"}
            </Text>
        </Panel>
    );
}

// ─── Inside panels ──────────────────────────────────────────────────────────

function CitizensPanel() {
    return (
        <Panel>
            <PanelTitle kicker="Για δημότες και αιρετούς" title="Κάθε συνεδρίαση, ανοιχτή σε όλους" />
            <Text style={{ fontSize: 9.5, color: C.body, lineHeight: 1.55, marginBottom: 13 }}>
                Το OpenCouncil μετατρέπει πολύωρες συνεδριάσεις σε κατανοητό, αναζητήσιμο
                και προσβάσιμο περιεχόμενο — αυτόματα.
            </Text>

            <Feature
                icon="fileText"
                title="Θέματα & Περιλήψεις"
                text="Κάθε συνεδρίαση χωρίζεται αυτόματα σε θέματα. Για κάθε θέμα, σύνοψη τοποθέτησης ανά ομιλητή, με βίντεο, κείμενο και ψηφοφορία."
            />
            <Feature
                icon="search"
                title="Αναζήτηση"
                text="Αναζήτηση σε όλα όσα έχουν ειπωθεί σε κάθε συνεδρίαση, σε κάθε δήμο."
            />
            <Feature
                icon="bell"
                title="Ενημερώσεις"
                text="Οι δημότες λαμβάνουν σύντομα μηνύματα σε SMS, WhatsApp και email, όποτε το ΔΣ συζητάει κάτι για τον δρόμο ή τη γειτονιά τους."
            />
            <Feature
                icon="mapPin"
                title="Χάρτης θεμάτων"
                text="Ζουμ σε κάθε περιοχή, γειτονιά και δρόμο: τα θέματα που συζητάει το ΔΣ και οι κοινότητες, σε χάρτη."
            />

            <View style={{ flex: 1 }} />
            <View style={{ alignItems: "center", flexShrink: 0 }}>
                <BrowserFrame
                    src={`${ASSET_BASE}/brochure/subject.png`}
                    url="opencouncil.gr/chania"
                    width={PANEL_W - PANEL_PAD * 2}
                />
                <Text
                    style={{
                        fontSize: 8,
                        color: C.body,
                        lineHeight: 1.4,
                        marginTop: 6,
                        textAlign: "center",
                    }}
                >
                    Η διαφάνεια ως υποδομή: όλα δημόσια, με ανοιχτά δεδομένα μέσω API.
                </Text>
            </View>
        </Panel>
    );
}

function ServicesPanel({ data }: { data: BrochureData }) {
    return (
        <Panel>
            <PanelTitle
                kicker="Για τις υπηρεσίες του δήμου"
                title="Ό,τι γινόταν σε μέρες, τώρα γίνεται σε ώρες"
            />
            <Text style={{ fontSize: 9.5, color: C.body, lineHeight: 1.55, marginBottom: 13 }}>
                Απομαγνητοφωνήσεις, πρακτικά, αποφάσεις — αυτόματα ή με ελάχιστη ανθρώπινη
                παρέμβαση.
            </Text>

            <View style={{ flex: 1, justifyContent: "space-between" }}>
                <Feature
                    icon="mic"
                    title="Απομαγνητοφωνήσεις σε 48 ώρες"
                    text="Ακριβείς, ελεγμένες από άνθρωπο απομαγνητοφωνήσεις κάθε συνεδρίασης, με αυτόματη αναγνώριση ομιλητή."
                />
                <Feature
                    icon="fileCheck"
                    title="Αυτόματη παραγωγή πρακτικών"
                    text="Αυτόματα πρακτικά της συνεδρίασης, έτοιμα για έλεγχο και υπογραφή. Εξοικονόμηση ημερών εργασίας."
                />
                <Feature
                    icon="landmark"
                    title="Αποφάσεις για τη Διαύγεια"
                    text="Αυτόματη δημιουργία εγγράφων αποφάσεων, έτοιμων για ανάρτηση στη Διαύγεια."
                    badge="Σύντομα"
                />
                <Feature
                    icon="printer"
                    title="Έντυπο αρχείο"
                    text="Παράδοση αρχείου απομαγνητοφωνήσεων σε έντυπη μορφή, σύμφωνα με τις προδιαγραφές του κάθε δήμου."
                />
            </View>

            <View
                style={{
                    backgroundColor: C.accentSoft,
                    borderRadius: 6,
                    padding: 12,
                }}
            >
                {data.city ? (
                    <>
                        <Text style={{ fontSize: 9, fontWeight: 600, color: C.ink }}>
                            Θέλουμε τη γνώμη σας.
                        </Text>
                        <Text style={{ fontSize: 8.5, color: C.body, lineHeight: 1.5, marginTop: 3 }}>
                            Καλέστε μας στο {data.contactPhone} ή γράψτε μας στο{" "}
                            {data.contactEmail} — κάθε παρατήρηση διαμορφώνει το OpenCouncil.
                        </Text>
                    </>
                ) : (
                    <Text style={{ fontSize: 8.5, color: C.body, lineHeight: 1.5 }}>
                        Το OpenCouncil μπορεί να αντικαταστήσει τον πάροχο των πρακτικών σας
                        για παρόμοιο κόστος — με δεκαπλάσια λειτουργικότητα και ταχύτητα.
                    </Text>
                )}
            </View>
        </Panel>
    );
}

function Step({
    number,
    icon,
    title,
    text,
    last = false,
}: {
    number: string;
    icon: keyof typeof ICON_PATHS;
    title: string;
    text: string;
    last?: boolean;
}) {
    return (
        <View style={{ flexDirection: "row", gap: 9, flex: 1 }}>
            <View style={{ alignItems: "center" }}>
                <View
                    style={{
                        width: 23,
                        height: 23,
                        borderRadius: 11.5,
                        backgroundColor: C.accent,
                        alignItems: "center",
                        justifyContent: "center",
                    }}
                >
                    <Text style={{ fontSize: 10, fontWeight: 700, color: "#ffffff" }}>
                        {number}
                    </Text>
                </View>
                {!last && (
                    <View style={{ width: 0.5, flex: 1, backgroundColor: C.line, marginTop: 3 }} />
                )}
            </View>
            <View style={{ flex: 1, paddingBottom: last ? 0 : 22 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                    <LucideIcon name={icon} size={10.5} />
                    <Text style={{ fontSize: 11, fontWeight: 600, color: C.ink }}>{title}</Text>
                </View>
                <Text style={{ fontSize: 9, color: C.body, lineHeight: 1.5, marginTop: 3 }}>
                    {text}
                </Text>
            </View>
        </View>
    );
}

function HowItWorksPanel() {
    return (
        <Panel>
            <PanelTitle kicker="Πώς δουλεύει" title="Από τη συνεδρίαση στον δημότη — αυτόματα" />

            <Step
                number="1"
                icon="video"
                title="Μαγνητοσκόπηση"
                text="Η συνεδρίαση καταγράφεται ή ανεβαίνει από YouTube — αρκεί ένα βίντεο ή ηχητικό αρχείο, μαζί με την ημερήσια διάταξη."
            />
            <Step
                number="2"
                icon="sparkles"
                title="AI + ανθρώπινος έλεγχος"
                text="Απομαγνητοφώνηση με αναγνώριση ομιλητών, θέματα, περιλήψεις και αποφάσεις — ελεγμένα από άνθρωπο σε 48 ώρες."
            />
            <Step
                number="3"
                icon="bell"
                title="Σε δημότες, υπηρεσίες και αιρετούς"
                text="Ενημερώσεις στους δημότες, ανοιχτή πλατφόρμα για όλους, πρακτικά και απομαγνητοφωνήσεις έτοιμα για χρήση."
                last
            />

            <View style={{ borderTopWidth: 0.5, borderTopColor: C.line, paddingTop: 12 }}>
                <Text style={{ fontSize: 8.5, color: C.accent, letterSpacing: 1, marginBottom: 8 }}>
                    {greekUpper("Διακρίσεις & Αναφορές")}
                </Text>
                {[
                    ["Βραβείο Υπ. Ψηφιακής Διακυβέρνησης", "Καλύτερη Εφαρμοσμένη Ιδέα — Τοπική Αυτοδιοίκηση"],
                    ["ΟΟΣΑ", "Αναφορά σε έκθεση για AI & Civic Engagement"],
                    ["Innovation in Politics Awards 2026", "Φιναλίστ"],
                    ["EPSA 2025-26", "Πιστοποιητικό Καλής Πρακτικής"],
                ].map(([title, subtitle]) => (
                    <View
                        key={title}
                        style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 6 }}
                    >
                        <LucideIcon name="award" size={10} />
                        <Text style={{ flex: 1, fontSize: 8.5, color: C.body, lineHeight: 1.35 }}>
                            <Text style={{ fontWeight: 600, color: C.ink }}>{title}</Text>
                            {" — "}
                            {subtitle}
                        </Text>
                    </View>
                ))}
            </View>
        </Panel>
    );
}

// ─── Document ───────────────────────────────────────────────────────────────

export function BrochurePdf({ data }: { data: BrochureData }) {
    return (
        <Document
            title="OpenCouncil — Ενημερωτικό τρίπτυχο"
            author="OpenCouncil"
            language="el"
        >
            {/* Outside: flap | back | front */}
            <Page
                size="A4"
                orientation="landscape"
                style={{ fontFamily: "Relative", flexDirection: "row", backgroundColor: "#ffffff" }}
            >
                <FoldTicks />
                <FlapPanel data={data} />
                <BackPanel data={data} />
                <FrontPanel data={data} />
            </Page>

            {/* Inside: three-panel spread */}
            <Page
                size="A4"
                orientation="landscape"
                style={{ fontFamily: "Relative", flexDirection: "row", backgroundColor: "#ffffff" }}
            >
                <FoldTicks />
                <CitizensPanel />
                <ServicesPanel data={data} />
                <HowItWorksPanel />
            </Page>
        </Document>
    );
}
