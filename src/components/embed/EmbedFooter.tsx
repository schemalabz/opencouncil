import { embedLink, type EmbedSurface } from '@/lib/utils/embedParams';

interface EmbedFooterProps {
    /** The widget that shows the footer. */
    surface: EmbedSurface;
    baseUrl: string;
    /** The page that the footer opens. `city` falls back to the home page when no city exists. */
    linkTo: 'city' | 'home';
    /** The city of the widget, which the link names in its tag for both targets. Undefined only when no city exists. */
    cityId: string | undefined;
}

export function EmbedFooter({ surface, baseUrl, linkTo, cityId }: EmbedFooterProps) {
    return (
        <div className="embed-footer">
            <a
                href={embedLink(linkTo === 'city' && cityId ? `${baseUrl}/${cityId}` : baseUrl, { surface, cityId })}
                target="_blank"
                rel="noopener noreferrer"
                className="embed-footer-link"
            >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                    src={`${baseUrl}/logo.png`}
                    alt="OpenCouncil"
                    width={24}
                    height={24}
                    className="embed-footer-logo"
                />
                <span>OpenCouncil</span>
            </a>
        </div>
    );
}
