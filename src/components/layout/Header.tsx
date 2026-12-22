"use client"
import { cn } from "@/lib/utils"
import { Link } from '@/i18n/routing'
import { useTranslations } from 'next-intl'
import Image from 'next/image'
import UserDropdown from "./user-dropdown"
import { motion, AnimatePresence } from 'framer-motion'
import { SidebarTrigger } from '../ui/sidebar'
import { AuthorityType, City } from '@prisma/client'
import { Input } from "@/components/ui/input"
import { Search, Plug, Bell, Building2, ChevronLeft, ChevronRight, HelpCircle, type LucideIcon } from "lucide-react"
import { useRouter, useSelectedLayoutSegment } from "next/navigation"
import { useState, useRef, useEffect } from "react"
import { createPortal } from "react-dom"
import { useSubjectHeaderOptional, type HeaderNeighbour, SubjectHeaderInfo } from "@/contexts/SubjectHeaderContext"
import { AutoScrollText } from "@/components/ui/auto-scroll-text"
import { getMeetingPageSegments } from "@/lib/utils/meetingPages"
import { TopicIcon } from '@/components/TopicIcon';
import { headerControlClass } from './headerControl';
import { TrackedLink } from '@/components/analytics/TrackedLink';
import { notificationsSignupHref } from '@/lib/utils/notificationsSignupHref';
import { authorityKey } from '@/lib/utils/authority';

export interface PathElement {
    name: string
    link: string
    description?: string
    city?: City
    /** Rendered beside the name when this element titles the header: a meeting's stage chip. */
    addon?: React.ReactNode
}

/** The meetings either side of the one the header names. */
export interface HeaderNeighbours {
    previous: HeaderNeighbour | null;
    next: HeaderNeighbour | null;
}

/**
 * One step of a previous/next pair, in the header's own control style: a bare
 * glyph that gains a soft disc only on hover, like search and MCP beside it.
 * A ring made it a button; this is a way through the list. A missing
 * neighbour keeps its place as a faded glyph, so the name never shifts when a
 * reader reaches an end.
 */
function NeighbourLink({ neighbour, direction }: { neighbour: HeaderNeighbour | null | undefined; direction: 'previous' | 'next' }) {
    const Icon = direction === 'previous' ? ChevronLeft : ChevronRight;
    // The glyph is a third of its box, so the box overlaps the gap on the name's side to
    // sit next to the name rather than a box-width away. The previous arrow also hangs
    // 9px out on the left — the glyph's tip is that far into the box — so the tip, not
    // the box, lines up with the crumb above it. On a phone, where the row has about
    // 160px for the name, the next arrow gives up part of its outer side as well.
    const classes = cn(
        'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors',
        direction === 'previous' ? 'ml-[-9px] -mr-2' : '-mr-1 -ml-2 sm:mr-0',
    );
    if (!neighbour) {
        return (
            <span aria-hidden className={cn(classes, 'opacity-30')}>
                <Icon className="h-4 w-4" />
            </span>
        );
    }
    return (
        <Link
            href={neighbour.href}
            prefetch={false}
            title={neighbour.label}
            aria-label={neighbour.label}
            className={cn(classes, 'hover:bg-foreground/6 hover:text-foreground hover:no-underline')}
        >
            <Icon className="h-4 w-4" />
        </Link>
    );
}

interface HeaderProps {
    path: PathElement[]
    /** Previous/next around the element that titles the header; the meeting's neighbours. */
    neighbours?: HeaderNeighbours
    showSidebarTrigger?: boolean
    /** The city the page belongs to. Its kind of authority names the petition crumb. */
    currentEntity?: { cityId: string; authorityType: AuthorityType }
    /**
     * What this page can do — rendered in the action bar below the header, not
     * beside the search box. See {@link Header}.
     */
    children?: React.ReactNode
    noContainer?: boolean
    className?: string
    /**
     * A persistent nav owns the left column of this page, so its edge is the
     * page's one vertical rule. The header sits beside it: no mark, no rule of
     * its own, and the path starts on that edge. Below `md` the nav is an
     * overlay with no edge, so the mark and the toggle come back to the header.
     */
    inset?: boolean
    /** One low row with the path on a single line: for a tool, where the header is not the title. */
    compact?: boolean
    /**
     * Whether to offer the /explain guide. Resolved by the server parent with
     * `hasExplainPage(await getRealm())` — the page 404s outside the Greek realm,
     * and this component is a client one, so it cannot read the realm itself.
     */
    showExplain?: boolean
}

/**
 * The app header: where you are, search, you — and nothing else, on every screen.
 *
 * The bar used to carry three unrelated classes of thing at identical weight:
 * orientation (two marks and a breadcrumb), app-wide utilities (search, MCP, the
 * guide, the script switch) and whatever the current page could do (edit,
 * highlight, present, share). On a meeting page that was eight controls and two
 * marks in one 390px row. Only the third class varies by page, so only it moves:
 * page actions arrive as `children` and render in the action bar below, and the
 * rarely-wanted utilities moved inside the account menu, which can name them.
 *
 * On a phone the action bar is not a new row — it is the second row the meeting
 * page already rendered (`sm:hidden`, sidebar toggle + page title), now shown at
 * every width and carrying the actions on its right.
 */
const Header = ({ path, neighbours, showSidebarTrigger = false, currentEntity, children, noContainer = false, className, showExplain = false, inset = false, compact = false }: HeaderProps) => {
    const t = useTranslations("Header");
    const tCommon = useTranslations("Common");
    const meetingPageSegments = getMeetingPageSegments(useTranslations("CouncilMeeting"));
    const [isScrolled, setIsScrolled] = useState(false);
    const [isContentScrolled, setIsContentScrolled] = useState(false);
    const router = useRouter();
    const segment = useSelectedLayoutSegment();
    const [searchQuery, setSearchQuery] = useState("");
    const [isSearchOpen, setIsSearchOpen] = useState(false);
    const searchOverlayRef = useRef<HTMLDivElement>(null);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const searchButtonRef = useRef<HTMLButtonElement>(null);

    const subjectContext = useSubjectHeaderOptional();
    const subjectHeader = subjectContext?.subjectHeader ?? null;

    // The search modal is portaled to <body>: the header's containers set
    // their own position/z-index (e.g. the (other) layout downgrades it to
    // z-10), so a fixed overlay rendered inside would be trapped in that
    // stacking context and page content could paint above the backdrop.
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);

    const dynamicPath = [...path];
    // These breadcrumbs target the city-scoped signup pages, but the same
    // segment names also match routes without a city context (/notifications/[id],
    // /petition, /admin/notifications), where the link would be /undefined/...
    if (currentEntity?.cityId) {
        if (segment === 'notifications') {
            dynamicPath.push({
                name: t("notificationsBreadcrumb"),
                link: `/${currentEntity.cityId}/notifications`
            });
        } else if (segment === 'petition') {
            dynamicPath.push({
                name: t(authorityKey('petitionBreadcrumb', currentEntity)),
                link: `/${currentEntity.cityId}/petition`
            });
        }
    }

    // Which meeting page this is — resolved once, for the crumb and the icon
    // alike, so the two cannot drift apart.
    //
    // `/{cityId}/{meetingId}` is the overview and renders with no child segment,
    // so fall back to it: without the fallback nothing is pushed, and the action
    // bar ends up holding the meeting name while the header holds the
    // administrative body. Only inside a meeting, hence `path[0]?.city`: the
    // admin shell also sets `showSidebarTrigger`, and `/admin/decisions` shares a
    // segment with a meeting page, so without that test the admin page took a
    // meeting's title and icon and demoted its own crumb to the trail.
    const meetingPage = showSidebarTrigger && !subjectHeader && path[0]?.city
        ? meetingPageSegments[segment ?? 'overview']
        : undefined;

    if (showSidebarTrigger) {
        if (subjectHeader) {
            dynamicPath.push({ name: subjectHeader.name, link: '' });
        } else if (meetingPage) {
            dynamicPath.push({ name: meetingPage.title, link: '' });
        }
    }

    const isMeetingContext = showSidebarTrigger && dynamicPath.length >= 2 && Boolean(path[0]?.city);
    const cityElement: PathElement | undefined = dynamicPath[0];
    const isCurrentSubject = subjectHeader !== null;
    const PageIcon = meetingPage?.icon ?? null;

    // In a meeting the last crumb is the page (or the subject) and belongs to the
    // action bar; the meeting itself titles the header. Everywhere else the last
    // crumb titles the header and there is nothing below it.
    const titleElement = isMeetingContext
        ? dynamicPath[dynamicPath.length - 2]
        : dynamicPath[dynamicPath.length - 1];
    const trailElements = isMeetingContext
        ? dynamicPath.slice(0, -2)
        : dynamicPath.slice(0, -1);
    const pageElement = isMeetingContext ? dynamicPath[dynamicPath.length - 1] : null;

    // The bar exists when the page has something to say about itself: a meeting
    // page always does, and any caller passing actions does by definition.
    const hasActionBar = isMeetingContext || Boolean(children);

    // On a phone row one folds away below, and it holds the only sidebar toggle:
    // the meeting nav is a Sheet there, and its own trigger lives inside the
    // sheet, so a folded row one left the nav unreachable until the reader
    // scrolled back to the top. While it is folded the toggle rides in the
    // action bar instead. Both are in the tree and exactly one is ever shown —
    // the fold is a media query, so only CSS can pick between them.
    const triggerInActionBar = showSidebarTrigger && hasActionBar && isContentScrolled;

    const handleSearch = (e: React.FormEvent) => {
        e.preventDefault();
        if (searchQuery.trim()) {
            const searchUrl = currentEntity?.cityId
                ? `/search?query=${encodeURIComponent(searchQuery.trim())}&cityId=${currentEntity.cityId}`
                : `/search?query=${encodeURIComponent(searchQuery.trim())}`;
            router.push(searchUrl);
            setSearchQuery("");
            setIsSearchOpen(false);
        }
    };

    // Lightweight scroll tracking — replaces framer-motion useScroll/useTransform
    // to avoid keeping the framer-motion frame loop alive on every page
    useEffect(() => {
        const onScroll = () => {
            const scrolled = window.scrollY > 50;
            setIsScrolled(prev => prev === scrolled ? prev : scrolled);
        };
        window.addEventListener('scroll', onScroll, { passive: true });
        onScroll();
        return () => window.removeEventListener('scroll', onScroll);
    }, []);

    useEffect(() => {
        if (!hasActionBar) return;
        // `data-scroll-container`, set by the meeting layout on its scroll pane.
        // This listener used to look for `data-meeting-scroll`, which nothing in
        // the app has ever set, so the collapse below never once fired.
        const scrollContainer = document.querySelector('[data-scroll-container]');
        if (!scrollContainer) return;

        const handleScroll = () => setIsContentScrolled(scrollContainer.scrollTop > 20);
        handleScroll();
        scrollContainer.addEventListener('scroll', handleScroll, { passive: true });
        return () => scrollContainer.removeEventListener('scroll', handleScroll);
    }, [hasActionBar]);

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (searchOverlayRef.current && !searchOverlayRef.current.contains(event.target as Node)) {
                setIsSearchOpen(false);
            }
        };

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.isComposing) return;
            // While the search is open, Escape belongs to it. Stop the event here, on
            // document, so the window-level shortcuts (KeyboardShortcutsContext) do
            // not also clear an editor selection with the same key press.
            event.stopPropagation();
            setIsSearchOpen(false);
            // The focus was inside the modal, which unmounts: give it back to the
            // control that opened it instead of dropping it to <body>.
            searchButtonRef.current?.focus();
        };

        if (isSearchOpen) {
            document.addEventListener('mousedown', handleClickOutside);
            document.addEventListener('keydown', handleKeyDown);
            searchInputRef.current?.focus();
        }

        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [isSearchOpen]);

    // A meeting always carries its city on the first crumb. Without that test
    // `/admin/settings/...` qualified too: `settings` is both an admin segment and
    // a key in getMeetingPageSegments, so the segment crumb pushed the path to
    // length 2 and the admin shell inherited a meeting's header.
    const renderMarks = () => (
        <div className={cn('flex items-center gap-2 sm:gap-3', inset && 'md:hidden')}>
            {showSidebarTrigger && (
                <SidebarTrigger className={cn(
                    'h-5 w-5 shrink-0 text-muted-foreground/60',
                    // Dropped rather than left to the fold's `opacity-0`, which
                    // still answers a tap and still takes focus.
                    triggerInActionBar && 'hidden sm:inline-flex',
                )} />
            )}
            <Link href="/" className="flex shrink-0 items-center gap-2 hover:no-underline">
                <Image
                    src='/logo.png'
                    alt='OpenCouncil'
                    width={120}
                    height={120}
                    className="h-9 w-auto object-contain sm:h-10 md:h-11"
                />
                {dynamicPath.length === 0 && (
                    <span className="text-base sm:text-lg md:text-xl">OpenCouncil</span>
                )}
            </Link>
            {inset && renderSeal()}
            {titleElement && !inset && (
                <span className="h-7 w-px shrink-0 bg-border sm:h-9" aria-hidden />
            )}
        </div>
    );

    /** Row 1, column 2: where you are, down to the meeting. */
    const renderPath = () => (
        titleElement ? (
            <div className="flex min-w-0 items-center gap-2 sm:gap-3">
                {!inset && renderSeal()}
                <div className={cn('flex min-w-0 flex-1', compact ? 'items-center gap-1.5' : 'flex-col justify-center')}>
                        {trailElements.length > 0 && (
                            <div className="flex min-w-0 items-center gap-1">
                                {/* In a meeting a phone has room for one crumb: the city. The body
                                    crumb truncated the city to a few letters and repeated the meeting's
                                    own name a line above it. Other trails keep every crumb — the
                                    consultation page has no other way back to its list. */}
                                {trailElements.map((element, index) => (
                                    <div key={element.link || `trail-${index}`} className={cn('flex min-w-0 items-center gap-1', isMeetingContext && index > 0 && 'hidden sm:flex')}>
                                        {index > 0 && (
                                            <ChevronRight className="h-2.5 w-2.5 shrink-0 text-muted-foreground/60" aria-hidden />
                                        )}
                                        <Link
                                            href={element.link}
                                            className={cn(
                                                'truncate text-muted-foreground transition-colors hover:text-foreground',
                                                compact ? 'text-sm' : 'text-[11px] sm:text-xs',
                                            )}
                                        >
                                            {element.name}
                                        </Link>
                                    </div>
                                ))}
                                {compact && <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground/60" aria-hidden />}
                            </div>
                        )}
                <div className="flex min-w-0 items-center gap-1 sm:gap-1.5">
                    {/* The pair flanks the name it steps through; the stage follows outside it. */}
                    {neighbours && <NeighbourLink neighbour={neighbours.previous} direction="previous" />}
                    {/* Scrolls when it does not fit, in step with the subject name below —
                        see AutoScrollText. */}
                    {titleElement.link ? (
                        <Link href={titleElement.link} className={cn('min-w-0 text-sm font-medium hover:no-underline', !compact && 'sm:text-base')}>
                            <AutoScrollText>{titleElement.name}</AutoScrollText>
                        </Link>
                    ) : (
                        <span className="min-w-0 text-sm font-medium sm:text-base">
                            <AutoScrollText>{titleElement.name}</AutoScrollText>
                        </span>
                    )}
                    {neighbours && <NeighbourLink neighbour={neighbours.next} direction="next" />}
                    {titleElement.addon}
                </div>
                </div>
            </div>
        ) : null
    );

    /**
     * The municipality's seal, which sits with whatever else names the city.
     *
     * Beside a nav that is the nav's head, left of the rule with the app's mark —
     * from `md`, since below that the nav is an overlay with no head to sit in.
     * With no nav there is no head, so it goes right of the rule with the city's
     * name: the rule then separates OpenCouncil from the municipality rather than
     * cutting between the municipality's seal and its name.
     *
     * It is a lockup, not a mark — the Athens one is 492×200,
     * so at a height a phone bar can spare its wordmark cannot be read and it
     * still costs ~70px of width. Below `sm` the municipality is written instead.
     */
    const renderSeal = () => (
        cityElement?.city ? (
            <Link href={cityElement.link} className="hidden shrink-0 items-center sm:flex" aria-hidden tabIndex={-1}>
                {cityElement.city.logoImage ? (
                    <Image
                        src={cityElement.city.logoImage}
                        alt=""
                        width={120}
                        height={120}
                        className="h-8 w-auto max-w-[84px] object-contain md:h-10 md:max-w-[112px]"
                        priority
                    />
                ) : (
                    <Building2 className="h-8 w-8 text-muted-foreground/50 md:h-10 md:w-10" />
                )}
            </Link>
        ) : null
    );

    const renderControls = () => (
        <div className="ml-auto flex shrink-0 items-center gap-1">
            <button
                ref={searchButtonRef}
                onClick={() => setIsSearchOpen(true)}
                className={cn(headerControlClass, 'w-9 sm:w-auto sm:px-3')}
                aria-label={t('search')}
                title={t('search')}
            >
                <Search className="h-4 w-4 shrink-0" />
                <span className="hidden lg:inline text-sm">{t('search')}</span>
            </button>
            {/* From `lg` the bar has room to name these, so they come back out of
                the account menu — which hides them at the same width. Below it
                they would be more unlabelled glyphs, which is what the
                redesign moved them out of. */}
            {/* Only the bell until `xl`: at 1024px its name took the room a
                meeting's title needs, and the title began to scroll. */}
            <TrackedLink
                href={notificationsSignupHref(cityElement?.city)}
                event="notifications_nav_clicked"
                eventProps={{ surface: 'header' }}
                className={cn(headerControlClass, 'hidden w-9 lg:flex xl:w-auto xl:px-3')}
                aria-label={t('notifications')}
                title={t('notifications')}
            >
                <Bell className="h-4 w-4 shrink-0" />
                <span className="hidden text-sm xl:inline">{t('notifications')}</span>
            </TrackedLink>
            <Link
                href="/mcp"
                className={cn(headerControlClass, 'hidden px-3 lg:flex')}
                title={t('mcp')}
            >
                <Plug className="h-4 w-4 shrink-0" />
                <span className="text-sm">{t('mcpShort')}</span>
            </Link>
            {showExplain && (
                <Link
                    href="/explain"
                    className={cn(headerControlClass, 'hidden px-3 text-foreground ring-1 ring-border lg:flex')}
                    title={t('explain')}
                >
                    <HelpCircle className="h-4 w-4 shrink-0 text-orange" />
                    <span className="text-sm">{t('explainShort')}</span>
                </Link>
            )}
            <UserDropdown
                currentEntity={currentEntity}
                city={cityElement?.city}
                showExplain={showExplain}
            />
        </div>
    );

    /**
     * Row 2, column 1: the meeting's own controls, and which page you are on.
     *
     * The page badge sits here rather than beside its label so the label itself
     * starts on the column rule, directly under the meeting name it belongs to.
     */
    /**
     * The page's icon, set with its name rather than alone in a column.
     *
     * A filled badge in a column of its own read as a stray control with a gap
     * after it. At this size the glyph is a piece of the label's typography, so
     * it takes the label's weight and sits on its line.
     */
    const renderPageIcon = () => (
        isCurrentSubject && subjectHeader ? (
            <TopicIcon
                color={subjectHeader.topicColor}
                icon={subjectHeader.topicIcon}
                size="sm"
                className="h-[18px] w-[18px] shrink-0 p-0"
            />
        ) : PageIcon ? (
            <PageIcon className="h-[17px] w-[17px] shrink-0 text-muted-foreground/70" />
        ) : null
    );

    /* Scrolls when it does not fit rather than ending in an ellipsis: page and
       subject names are long in Greek, and the bar holds the actions at a fixed
       width, so the title is what gives. Same treatment for both — a truncated
       page name is no more readable than a truncated subject. */
    const renderPageLabel = () => (
        pageElement ? (
            <div className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-foreground/80 sm:gap-2 sm:text-sm">
                {/* A subject steps through its meeting's subjects, in the sidebar's order. */}
                {isCurrentSubject && subjectHeader?.previous !== undefined && (
                    <NeighbourLink neighbour={subjectHeader.previous} direction="previous" />
                )}
                {renderPageIcon()}
                <div className="min-w-0 flex-1">
                    {isCurrentSubject ? (
                        <AutoScrollText>
                            <span className="leading-tight">{pageElement.name}</span>
                        </AutoScrollText>
                    ) : (
                        <span className="block truncate">{pageElement.name}</span>
                    )}
                </div>
                {isCurrentSubject && subjectHeader?.next !== undefined && (
                    <NeighbourLink neighbour={subjectHeader.next} direction="next" />
                )}
            </div>
        ) : null
    );

    /**
     * What this page can do — one toolbar, one owner.
     *
     * The four meeting buttons arrive as `children` and are always rendered:
     * ShareDropdown is a controlled surface the transcript opens through
     * ShareContext, so hiding it behind a condition would break "copy link at
     * this timestamp" rather than just hide a button.
     */
    const renderPageActions = () => (
        <div className="flex shrink-0 items-center gap-1">{children}</div>
    );

    // One grid, two rows, three columns: who we are / where you are / what you
    // can do. The columns are shared, so the page label starts at exactly the x
    // of the meeting name above it — the second row is the last step of the same
    // path, and read as an unrelated bar while the two were laid out separately.
    // The rule between column one and two runs the full height of both rows: one
    // line, not a hairline in each, which is what makes the rows read as one
    // block. Cells carry it rather than a wrapper so it disappears with the
    // identity row when that folds away on a phone.
    // Beside a persistent nav the page already has its one vertical rule — the
    // nav's edge — so the header draws none of its own and its path starts on
    // it. With no nav a hairline sits in the marks column instead: there it
    // separates the app from the municipality rather than edging a column, so
    // it is centred and short rather than running the header's full height.
    const pad = titleElement ? (inset ? 'pl-2.5 md:pl-0' : 'pl-2.5 sm:pl-4') : '';
    const rowOne = cn(
        // Folds away once the meeting's own pane scrolls, leaving the action
        // bar: deep in a transcript the useful row is the one holding the page
        // and its tools, not the one holding the logo. Phones only — a desktop
        // has the room, and hiding the account there is worse.
        hasActionBar && isContentScrolled
            ? 'h-0 overflow-hidden opacity-0 sm:h-20 sm:overflow-visible sm:opacity-100'
            : cn('h-14 opacity-100', !compact && 'sm:h-20'),
        'transition-all duration-300 ease-in-out',
    );
    const rowTwo = 'row-start-2 h-11 items-center sm:h-[54px]';

    // The gutter belongs to whoever is the outermost box. Inside the container
    // below, the container carries it and matches the page's own; the shells
    // that opt out of the container (meeting, admin) have no other source, so
    // there the grid keeps its own.
    const renderGrid = (gutter: string) => (
        <div className={cn(
            'grid grid-cols-[auto_minmax(0,1fr)_auto]',
            gutter,
            // Collapsed explicitly rather than left to `auto`: the mark's cell is
            // display:none from `md` when a nav owns the column, but an auto track
            // still reserved 28px, which pushed the path off the nav's edge.
            inset && 'md:grid-cols-[0px_minmax(0,1fr)_auto]',
        )}>
            <div className={cn('col-start-1 row-start-1 flex items-center', rowOne)}>{renderMarks()}</div>
            <div className={cn('col-start-2 row-start-1 flex min-w-0', rowOne, pad)}>{renderPath()}</div>
            <div className={cn('col-start-3 row-start-1 ml-auto flex items-center', rowOne)}>{renderControls()}</div>

            {hasActionBar && (
                <>
                    {/* The band is its own item spanning every column, pulled out
                        past the grid's padding: carried on the cells it stopped
                        16px short of the nav's edge, so a white gap ran down
                        between the rule and the row it belongs to. The cells above
                        keep the padding, so only the fill bleeds. */}
                    <div className="col-start-1 col-span-3 row-start-2 -mx-2 border-t border-border/60 bg-muted/40 sm:-mx-4" />
                    {/* From column one: below `md` the marks column holds the mark
                        and the toggle, and indenting the page behind them left it
                        floating in the middle of a row it owns. From `md` that
                        column is zero wide, so this lands on the crumb's x anyway.
                        The actions ride in this same item rather than in column
                        three. That column is `auto`, so it used to size to
                        whichever row wanted more, and the action bar always wants
                        more than a search button and an avatar: on a phone it held
                        column three at 124px for a row one that needed 76, and the
                        48px it kept went to `ml-auto`, not to the title. An item
                        that spans the `1fr` column adds nothing to the intrinsic
                        size of the two beside it, so spanning all three hands that
                        width back to the name. */}
                    <div className={cn('col-start-1 col-span-3 flex min-w-0 items-center gap-2', rowTwo)}>
                        {triggerInActionBar && (
                            <SidebarTrigger className="h-5 w-5 shrink-0 text-muted-foreground/60 sm:hidden" />
                        )}
                        {renderPageLabel()}
                        <div className="ml-auto flex shrink-0 items-center">{renderPageActions()}</div>
                    </div>
                </>
            )}
        </div>
    );

    return (
        <motion.header
            className={cn(
                // `relative` last would delete `sticky`: cn is twMerge, and both
                // are position utilities. That is why the header was never
                // actually sticky. Callers that want it in flow (the meeting and
                // admin shells, which pin it with their own h-screen layout) still
                // win, because their className is merged after this one.
                "sticky top-0 z-50 w-full",
                className
            )}
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
        >
            <div
                className={cn(
                    "absolute inset-0 backdrop-blur-sm bg-background/50 transition-opacity duration-200",
                    isScrolled ? "opacity-100" : "opacity-0"
                )}
            />
            <div className="relative">
                {/* The same gutter rule the city page uses, so the mark lines up
                    with the page title under it. `container` alone padded the
                    header 2rem at every width, which put it 24px inside the
                    content on a phone and 16px inside it on a desktop. */}
                {noContainer
                    ? renderGrid(compact ? 'px-2 sm:px-8' : 'px-2 sm:px-4')
                    : <div className="md:container md:mx-auto px-4 md:px-8">{renderGrid('')}</div>}
            </div>

            {/* Search Modal */}
            {mounted && createPortal(<AnimatePresence>
                {isSearchOpen && (
                    <div className="fixed inset-0 z-50" role="dialog" aria-label={t('search')}>
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="absolute inset-0 bg-background/80 backdrop-blur-xs"
                        />
                        <div className="absolute inset-0 flex items-center justify-center p-4">
                            <motion.div
                                ref={searchOverlayRef}
                                initial={{ opacity: 0, scale: 0.95 }}
                                animate={{ opacity: 1, scale: 1 }}
                                exit={{ opacity: 0, scale: 0.95 }}
                                className="relative w-full max-w-2xl bg-background rounded-lg shadow-lg border"
                            >
                                <form onSubmit={handleSearch} className="relative p-3 sm:p-4">
                                    <Search className="absolute left-6 sm:left-7 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                                    <Input
                                        ref={searchInputRef}
                                        type="text"
                                        placeholder={tCommon('searchPlaceholder')}
                                        value={searchQuery}
                                        onChange={(e) => setSearchQuery(e.target.value)}
                                        // 16px at every width, never `text-sm`. This field
                                        // takes focus on open, and iOS Safari zooms the page
                                        // when a focused field is under 16px — which leaves
                                        // the page zoomed after the modal closes, laying the
                                        // fixed header and dock out against the layout
                                        // viewport, off the visible area.
                                        className="w-full pl-8 sm:pl-9 h-10 sm:h-12 text-base"
                                        aria-label={t('search')}
                                        autoFocus
                                    />
                                </form>
                            </motion.div>
                        </div>
                    </div>
                )}
            </AnimatePresence>, document.body)}
        </motion.header>
    )
}

export default Header
