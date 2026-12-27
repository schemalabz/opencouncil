// Note: this file is imported from BOTH server (next/og render) and client
// (html-to-image rasterization) contexts. Keep it free of Node-only imports.
// Logo data is supplied by callers via the `logoSrc` prop — server callers pass
// data URIs (see src/lib/og/serverAssets.ts), client callers pass URL paths.

// Logo aspect ratio: 1606x1354
const LOGO_ASPECT_RATIO = 1606 / 1354;

interface OpenCouncilWatermarkProps {
    /**
     * Image source for the OpenCouncil logo. Server callers should pass a data URI
     * loaded via src/lib/og/serverAssets.ts (so satori doesn't network-fetch).
     * Client callers should pass a same-origin URL like "/logo.png" or "/white-logo.png".
     */
    logoSrc: string;
    size?: number;
    fontSize?: number;
    bottom?: number;
    right?: number;
    logoOnly?: boolean;
}

// Shared watermark component
export const OpenCouncilWatermark = ({
    logoSrc,
    size = 40,
    fontSize = 21,
    bottom = 40,
    right = 40,
    logoOnly = false,
}: OpenCouncilWatermarkProps) => {
    const logoWidth = Math.round(size * LOGO_ASPECT_RATIO);

    return (
        <div
            style={{
                position: "absolute",
                bottom: `${bottom}px`,
                right: `${right}px`,
                display: "flex",
                alignItems: "center",
                opacity: 0.7,
            }}
        >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={logoSrc} width={logoWidth} height={size} alt='OpenCouncil' style={{ marginRight: logoOnly ? "0" : "8px" }} />
            {!logoOnly && (
                <span
                    style={{
                        fontSize: `${fontSize}px`,
                        fontWeight: 500,
                        color: "#6b7280",
                    }}
                >
                    OpenCouncil
                </span>
            )}
        </div>
    );
};
