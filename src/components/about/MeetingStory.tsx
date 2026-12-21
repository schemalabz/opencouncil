'use client'

import { useEffect, useRef, type ReactNode } from 'react'
import Image from 'next/image'
import { Bell, CalendarClock, FileText, Landmark, MapPin, Play, Scale, Video, type LucideIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { Link } from '@/i18n/routing'
import { cn } from '@/lib/utils'
import { HERO_AUDIENCES } from './config'
import HeroMap, { type HeroMapCity } from './HeroMap'
import story from './meetingStory.json'
import { ArrowLink, Container, Kicker, PillButton, recordFont } from './primitives'

/** The subjects that get a name in the chart: the longest ones, in the order of the chart. */
export type StoryLabelId = 'roadSafety' | 'schools' | 'barracks' | 'market' | 'christmas' | 'sports';
const LABELS: StoryLabelId[] = ['roadSafety', 'schools', 'barracks', 'market', 'christmas', 'sports']

const SUBJECT_PATH = '/chania/nov25_2026/subjects/cmwz6dxzz0qal120lkjbob26k'

const NO_SUBJECT_COLOR = '#D3D3D3'

/** Without motion, or on a screen too short for the pinned stage, the scenes follow each other as normal content. */
const FLAT_QUERY = '(prefers-reduced-motion: reduce), (max-height: 559px)'

/** A phone with the bars of its browser on screen: the stage has no room for the secondary parts of a scene. */
const HIDDEN_ON_SHORT_PHONE = '[@media(max-width:1023px)_and_(max-height:739px)]:hidden'

type Rect = [x: number, y: number, width: number, height: number]

interface Block {
    start: number
    duration: number
    subject: number
    /** Seconds spoken about the same subject before this block: its place in the row of the subject. */
    offset: number
}

/** The blocks of the meeting, and its subjects from the longest to the shortest. */
function readMeeting() {
    const spoken = new Map<number, number>()
    const blocks: Block[] = story.blocks.map(([start, end, subject]) => {
        const offset = spoken.get(subject) ?? 0
        const duration = end - start
        if (subject >= 0) spoken.set(subject, offset + duration)
        return { start, duration, subject, offset }
    })
    const ranked = [...spoken].sort((a, b) => b[1] - a[1])
    return {
        blocks,
        length: story.blocks[story.blocks.length - 1][1],
        rows: new Map(ranked.map(([subject], row) => [subject, row])),
        longest: ranked[0][1],
        focusLength: spoken.get(story.focus) ?? 1,
    }
}

const meeting = readMeeting()

const clamp = (value: number) => Math.min(1, Math.max(0, value))
/** How far `progress` is through the stretch from `from` to `to`, 0 to 1. */
const during = (progress: number, from: number, to: number) => clamp((progress - from) / (to - from))
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
const mix = (from: number, to: number, t: number) => from + (to - from) * t
const mixRect = (from: Rect, to: Rect, t: number): Rect => [mix(from[0], to[0], t), mix(from[1], to[1], t), mix(from[2], to[2], t), mix(from[3], to[3], t)]

interface Layout {
    width: number
    height: number
    panel: { top: number; bottom: number; pageTop: number; pageBottom: number }
    /** Where a block is in the timeline of the meeting, in the row of its subject, and in the video of the subject page. */
    timeline: (block: Block) => Rect
    row: (block: Block) => Rect
    video: (block: Block) => Rect
}

const sceneTitle = 'text-[28px]! font-normal! leading-[1.12]! tracking-[-0.02em] text-left! text-foreground text-balance md:text-[40px]!'

function PageRow({ icon: Icon, title, className, children }: { icon: LucideIcon; title: string; className?: string; children: ReactNode }) {
    return (
        <div className={cn('py-[11px] [&+&]:border-t [&+&]:border-border lg:py-[18px]', className)}>
            <h3 className="flex items-center gap-2 text-[15px] font-semibold text-foreground">
                <Icon className="h-[18px] w-[18px] shrink-0 text-orange-deep" strokeWidth={1.8} aria-hidden />
                {title}
            </h3>
            {children}
        </div>
    )
}

function ResultCard({ icon: Icon, title, text, wide, flat, children }: { icon: LucideIcon; title: string; text: string; wide?: boolean; flat: boolean; children: ReactNode }) {
    return (
        <article className="flex flex-col overflow-hidden rounded-2xl border border-border bg-card">
            <div className={cn('relative overflow-hidden bg-muted', flat ? 'h-[230px]' : 'h-[calc((100svh-360px)/2)] lg:h-[clamp(200px,calc(100svh-440px),360px)]')}>
                <div
                    className={cn(
                        'absolute bottom-0 left-1/2 top-6 w-[86%] -translate-x-1/2 overflow-hidden rounded-t-[22px] border border-b-0 border-border bg-card shadow-[0_18px_40px_-22px_rgba(12,10,9,0.45)]',
                        wide ? 'max-w-[440px]' : 'max-w-[340px]',
                    )}
                >
                    {children}
                </div>
            </div>
            <div className="flex flex-col gap-2 px-4 py-3 lg:px-5 lg:py-5">
                <h3 className="flex items-center gap-2 text-[17px] font-semibold leading-tight text-foreground">
                    <Icon className="h-[18px] w-[18px] shrink-0 text-orange-deep" strokeWidth={1.8} aria-hidden />
                    {title}
                </h3>
                <p className={cn('text-sm leading-relaxed text-muted-foreground', !flat && 'hidden lg:block')}>{text}</p>
            </div>
        </article>
    )
}

/**
 * The hero of an active realm: one real council meeting, told by the scroll.
 * Every block on the canvas is one stretch of speech. The blocks start as the
 * timeline of the meeting, move into one row per subject, and the blocks of one
 * subject become the video on its page. The last scene is what the resident and
 * the staff receive.
 *
 * The stage is pinned while the section scrolls. A scroll event writes the
 * styles directly, with no React render.
 */
export default function MeetingStory({ cities, onContactClick, onPricesClick }: { cities: HeroMapCity[]; onContactClick: () => void; onPricesClick: () => void }) {
    const t = useTranslations('about.story')
    const tHero = useTranslations('about.hero')
    const flat = useMediaQuery(FLAT_QUERY)

    const section = useRef<HTMLElement>(null)
    const stage = useRef<HTMLDivElement>(null)
    const canvas = useRef<HTMLCanvasElement>(null)
    const intro = useRef<HTMLDivElement>(null)
    const timeline = useRef<HTMLDivElement>(null)
    const legend = useRef<HTMLParagraphElement>(null)
    const subjects = useRef<HTMLDivElement>(null)
    const panel = useRef<HTMLDivElement>(null)
    const labels = useRef<HTMLDivElement>(null)
    const pageIntro = useRef<HTMLDivElement>(null)
    const page = useRef<HTMLDivElement>(null)
    const video = useRef<HTMLDivElement>(null)
    const results = useRef<HTMLDivElement>(null)
    const signature = useRef<SVGPathElement>(null)

    useEffect(() => {
        const el = {
            section: section.current, stage: stage.current, canvas: canvas.current, intro: intro.current,
            timeline: timeline.current, legend: legend.current, subjects: subjects.current, panel: panel.current, labels: labels.current,
            pageIntro: pageIntro.current, page: page.current, video: video.current, results: results.current,
            signature: signature.current,
        }
        const context = el.canvas?.getContext('2d')
        if (
            !context || !el.section || !el.stage || !el.canvas || !el.intro || !el.timeline || !el.legend || !el.subjects || !el.panel ||
            !el.labels || !el.pageIntro || !el.page || !el.video || !el.results || !el.signature
        ) return
        const nodes = el as { [K in keyof typeof el]: NonNullable<(typeof el)[K]> }

        const styled = [nodes.intro, nodes.timeline, nodes.subjects, nodes.panel, nodes.labels, nodes.pageIntro, nodes.page, nodes.results]
        let layout: Layout | null = null

        const place = (node: HTMLElement, x: number, y: number, width: number, height?: number) => {
            node.style.left = `${x}px`
            node.style.top = `${y}px`
            node.style.width = `${width}px`
            node.style.height = height === undefined ? '' : `${height}px`
        }

        const measure = () => {
            const width = nodes.stage.clientWidth
            const height = nodes.stage.clientHeight
            const ratio = Math.min(2, window.devicePixelRatio || 1)
            nodes.canvas.width = width * ratio
            nodes.canvas.height = height * ratio
            context.setTransform(ratio, 0, 0, ratio, 0, 0)

            const compact = width < 1024
            const gap = compact ? 14 : 28

            if (!flat) {
                const padding = compact ? (width < 640 ? 20 : 24) : 32
                const inner = Math.min(width, 1200) - 2 * padding
                const left = (width - inner) / 2

                const introBottom = nodes.intro.offsetTop + nodes.intro.offsetHeight
                const timelineTop = Math.min(Math.max(introBottom + (compact ? 24 : 44), height * 0.6), height - (compact ? 150 : 190))
                place(nodes.timeline, left, timelineTop, inner, Math.min(height - timelineTop - (compact ? 64 : 36), 260))

                const panelLeft = compact ? left : left + 396
                const panelWidth = left + inner - panelLeft
                const panelTop = compact ? Math.max(height * 0.32, nodes.subjects.offsetTop + nodes.subjects.offsetHeight + 16) : 112
                place(nodes.panel, panelLeft, panelTop, panelWidth, height - (compact ? 66 : 40) - panelTop)

                const pageTop = compact ? Math.max(height * 0.4, nodes.pageIntro.offsetTop + nodes.pageIntro.offsetHeight + 12) : panelTop
                place(nodes.page, panelLeft, pageTop, panelWidth)
            }

            const origin = nodes.stage.getBoundingClientRect()
            const box = (node: HTMLElement) => {
                const rect = node.getBoundingClientRect()
                return { left: rect.left - origin.left, top: rect.top - origin.top, width: rect.width, height: rect.height }
            }
            const line = box(nodes.timeline)
            const chart = box(nodes.panel)
            const sheet = box(nodes.page)
            const film = box(nodes.video)

            const labelWidth = compact ? width * 0.47 : 270
            const rowsTop = gap * 0.8
            const rowHeight = (chart.height - gap * 1.6) / meeting.rows.size
            const barsLeft = chart.left + gap + labelWidth
            const barsWidth = chart.width - 2 * gap - labelWidth
            Array.from(nodes.labels.children).forEach((label, row) => {
                if (!(label instanceof HTMLElement)) return
                label.style.left = `${gap}px`
                label.style.top = `${rowsTop + (row + 0.5) * rowHeight}px`
                label.style.width = `${labelWidth - 12}px`
            })

            const lineTop = line.top + 56
            const lineHeight = line.height - 56 - 24 - nodes.legend.offsetHeight
            layout = {
                width,
                height,
                panel: { top: chart.top, bottom: chart.top + chart.height, pageTop: sheet.top, pageBottom: sheet.top + sheet.height },
                timeline: (block) => [
                    line.left + 16 + (block.start / meeting.length) * (line.width - 32),
                    lineTop,
                    Math.max(0.7, (block.duration / meeting.length) * (line.width - 32) - 0.4),
                    lineHeight,
                ],
                row: (block) => {
                    const scale = barsWidth / meeting.longest
                    const row = meeting.rows.get(block.subject) ?? 0
                    return [barsLeft + block.offset * scale, chart.top + rowsTop + (row + 0.22) * rowHeight, block.duration * scale, rowHeight * 0.56]
                },
                video: (block) => {
                    const scale = film.width / meeting.focusLength
                    return [film.left + block.offset * scale, film.top, block.duration * scale, film.height]
                },
            }
            draw()
        }

        const fill = (block: Block, index: number, [x, y, width, height]: Rect, alpha: number) => {
            if (alpha <= 0) return
            // Neighbours alternate in strength, so that one block ends where the next one starts.
            context.globalAlpha = alpha * (index % 2 ? 0.9 : 0.62)
            context.fillStyle = block.subject < 0 ? NO_SUBJECT_COLOR : story.colors[block.subject]
            context.fillRect(x, y, Math.max(0.7, width), height)
        }

        const show = (node: HTMLElement, opacity: number) => {
            node.style.opacity = String(opacity)
            node.style.visibility = opacity > 0.02 ? 'visible' : 'hidden'
        }

        const draw = () => {
            if (!layout) return
            const { width, height, panel: frame } = layout
            context.clearRect(0, 0, width, height)

            if (flat) {
                meeting.blocks.forEach((block, index) => {
                    fill(block, index, layout!.timeline(block), 1)
                    if (block.subject >= 0) fill(block, index, layout!.row(block), 1)
                    if (block.subject === story.focus) fill(block, index, layout!.video(block), 1)
                })
                return
            }

            const rect = nodes.section.getBoundingClientRect()
            const progress = clamp(-rect.top / (rect.height - height))

            show(nodes.intro, 1 - during(progress, 0.03, 0.1))
            nodes.intro.style.transform = `translateY(${-40 * during(progress, 0.03, 0.1)}px)`
            show(nodes.timeline, 1 - during(progress, 0.06, 0.13))
            show(nodes.subjects, during(progress, 0.14, 0.21) * (1 - during(progress, 0.42, 0.46)))
            show(nodes.labels, during(progress, 0.27, 0.33) * (1 - during(progress, 0.42, 0.46)))
            show(nodes.pageIntro, during(progress, 0.47, 0.53) * (1 - during(progress, 0.75, 0.79)))
            show(nodes.page, during(progress, 0.54, 0.6) * (1 - during(progress, 0.74, 0.78)))
            show(nodes.results, during(progress, 0.8, 0.86))
            nodes.signature.style.strokeDashoffset = String(1 - during(progress, 0.88, 0.96))

            const toPage = ease(during(progress, 0.46, 0.58))
            const top = mix(frame.top, frame.pageTop, toPage)
            show(nodes.panel, during(progress, 0.1, 0.18) * (1 - during(progress, 0.75, 0.8)))
            nodes.panel.style.top = `${top}px`
            nodes.panel.style.height = `${mix(frame.bottom, frame.pageBottom, toPage) - top}px`

            const alpha = 1 - during(progress, 0.76, 0.81)
            if (alpha <= 0) return
            meeting.blocks.forEach((block, index) => {
                const from = layout!.timeline(block)
                if (block.subject < 0) return fill(block, index, from, 1 - during(progress, 0.07, 0.12))

                const lag = (index / meeting.blocks.length) * 0.07
                const inRow = mixRect(from, layout!.row(block), ease(during(progress, 0.08 + lag, 0.22 + lag)))
                if (block.subject !== story.focus) return fill(block, index, inRow, 1 - during(progress, 0.42, 0.49))

                const delay = block.offset / 60_000
                fill(block, index, mixRect(inRow, layout!.video(block), ease(during(progress, 0.45 + delay, 0.57 + delay))), alpha)
            })
        }

        let frame = 0
        const onScroll = () => {
            if (frame) return
            frame = requestAnimationFrame(() => {
                frame = 0
                draw()
            })
        }

        // Fonts, a language switch and a rotated phone all change the size of the text the layout stands on.
        const observer = new ResizeObserver(measure)
        observer.observe(nodes.stage)
        observer.observe(nodes.intro)
        observer.observe(nodes.subjects)
        observer.observe(nodes.pageIntro)
        measure()
        window.addEventListener('scroll', onScroll, { passive: true })
        return () => {
            window.removeEventListener('scroll', onScroll)
            observer.disconnect()
            cancelAnimationFrame(frame)
            styled.forEach((node) => node.removeAttribute('style'))
            nodes.signature.removeAttribute('style')
        }
    }, [flat])

    /** A scene is a layer of the pinned stage, hidden until its turn; or a normal block when the page is flat. */
    const scene = (pinned: string, flatClass = '') => (flat ? cn('relative', flatClass) : cn('invisible absolute opacity-0', pinned))
    const side = 'left-5 right-5 top-[76px] sm:left-6 sm:right-6 md:top-[104px] lg:left-8 lg:right-auto lg:top-[124px] lg:w-[340px]'

    return (
        <section ref={section} id="process" className={flat ? 'pt-10' : 'relative -mt-14 h-[560svh] md:-mt-20'}>
            <div ref={stage} className={flat ? 'relative' : 'sticky top-0 h-svh overflow-hidden'}>
                {/* The panel and the timeline are placed from the edge of the stage, so they are outside the container. */}
                <div className={flat ? 'mx-auto flex w-full max-w-[1200px] flex-col gap-10 px-5 sm:px-6 lg:px-8' : 'contents'}>
                    <div className={flat ? 'order-1' : 'absolute inset-0'}>
                        <Container className={cn(flat ? 'px-0! sm:px-0! lg:px-0!' : 'relative h-full')}>
                            <div
                                ref={intro}
                                className={cn('flex flex-col items-start gap-[18px] md:gap-6', flat ? 'relative' : 'absolute left-5 right-5 top-20 md:top-[104px] sm:left-6 sm:right-6 lg:left-8 lg:right-8 lg:top-[clamp(88px,13vh,124px)]')}
                            >
                                <HeroMap cities={cities} className="absolute right-0 top-0 hidden h-[calc(100%+16px)] max-h-[400px] [@media(min-width:1280px)_and_(min-height:740px)]:block" />
                                <Kicker>{tHero('kicker')}</Kicker>
                                <h1 className="max-w-[760px] text-[34px] font-normal leading-[1.08] tracking-tight text-foreground text-balance sm:text-[44px] lg:text-[54px]">
                                    {tHero('title')} <em>{tHero('titleHighlight')}</em>
                                </h1>
                                <ul className={cn('m-0 flex list-none flex-col gap-2.5 p-0 text-base leading-relaxed text-muted-foreground md:gap-3 md:text-lg md:leading-7 [@media(min-width:1280px)_and_(min-height:740px)]:max-w-[700px]', !flat && HIDDEN_ON_SHORT_PHONE)}>
                                    {HERO_AUDIENCES.map(({ id, icon: Icon }) => (
                                        <li key={id} className="flex items-start gap-3">
                                            <Icon className="mt-[5px] h-[18px] w-[18px] shrink-0 text-orange-deep" strokeWidth={1.8} aria-hidden />
                                            <span className="text-pretty">
                                                <span className="font-semibold text-foreground">{tHero(`audiences.${id}.lead`)}</span> {tHero(`audiences.${id}.text`)}
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                                <div className="mt-1 flex w-full flex-col gap-2.5 sm:w-auto sm:flex-row sm:gap-3">
                                    <PillButton icon={CalendarClock} onClick={onContactClick}>{tHero('scheduleCall')}</PillButton>
                                    <PillButton variant="outline" onClick={onPricesClick}>{tHero('seePrice')}</PillButton>
                                </div>
                            </div>

                            {!flat && (
                                <>
                                    <SubjectsIntro ref={subjects} className={scene(side)} />
                                    <PageIntro ref={pageIntro} className={scene(side)} />
                                    <Results ref={results} signature={signature} flat={false} className={scene('inset-x-5 top-[76px] sm:inset-x-6 md:top-[104px] lg:inset-x-8 lg:top-[116px]')} />
                                </>
                            )}
                        </Container>
                    </div>

                    <div ref={timeline} className={cn('flex flex-col justify-between rounded-2xl border border-border bg-card py-3', flat ? 'order-2 h-[220px]' : 'invisible absolute')}>
                        <div className="flex items-center gap-3 px-4 text-[13px] text-muted-foreground">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-foreground text-background">
                                <Play className="h-3.5 w-3.5 fill-current" aria-hidden />
                            </span>
                            <span className="truncate">
                                <b className="font-semibold text-foreground">{t('meeting.body')}</b> · {t('meeting.date')}
                            </span>
                            <span className="ml-auto shrink-0" style={recordFont}>3:18:35</span>
                        </div>
                        <p ref={legend} className="px-4 text-xs text-muted-foreground lg:text-[13px]">{t('meeting.legend')}</p>
                    </div>

                    {flat && <SubjectsIntro ref={subjects} className="order-3" />}
                    <div ref={panel} className={cn('rounded-2xl border border-border bg-card', flat ? 'relative order-4 h-[520px]' : 'invisible absolute opacity-0')}>
                        <div ref={labels} className={flat ? '' : 'invisible opacity-0'}>
                            {LABELS.map((id) => (
                                <span key={id} className={cn('absolute -translate-y-1/2 truncate text-[12.5px] leading-5 text-foreground lg:text-sm', id === 'market' && 'font-semibold')}>
                                    {t(`subjects.labels.${id}`)}
                                </span>
                            ))}
                        </div>
                    </div>

                    {flat && <PageIntro ref={pageIntro} className="order-5 max-w-[520px]" />}
                    <div ref={page} className={cn('px-4 py-1 lg:px-7 lg:py-2.5', flat ? 'order-6 rounded-2xl border border-border bg-card' : 'invisible absolute opacity-0')}>
                        <PageRow icon={FileText} title={t('page.summary.title')}>
                            <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{t('page.summary.text')}</p>
                        </PageRow>
                        <PageRow icon={Video} title={t('page.video.title')}>
                            <div ref={video} className="mt-2 h-[30px] lg:mt-3 lg:h-11" />
                            <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{t('page.video.text')}</p>
                        </PageRow>
                        <PageRow icon={MapPin} title={t('page.map.title')} className={flat ? undefined : HIDDEN_ON_SHORT_PHONE}>
                            <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{t('page.map.text')}</p>
                        </PageRow>
                        <PageRow icon={Scale} title={t('page.decision.title')}>
                            <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{t('page.decision.text')}</p>
                        </PageRow>
                    </div>

                    {flat && <Results ref={results} signature={signature} flat className="order-7" />}
                </div>

                <canvas ref={canvas} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" />
            </div>
        </section>
    )
}

interface SceneProps {
    ref: React.Ref<HTMLDivElement>
    className: string
}

function SubjectsIntro({ ref, className }: SceneProps) {
    const t = useTranslations('about.story.subjects')
    return (
        <div ref={ref} className={className}>
            <div className="flex flex-col gap-2.5 lg:gap-4">
                <Kicker>{t('kicker')}</Kicker>
                <h2 className={sceneTitle}>{t('title')}</h2>
                <p className="text-[15px] leading-relaxed text-muted-foreground text-pretty lg:text-lg lg:leading-7">{t('text')}</p>
            </div>
        </div>
    )
}

function PageIntro({ ref, className }: SceneProps) {
    const t = useTranslations('about.story.page')
    return (
        <div ref={ref} className={className}>
            <div className="flex flex-col gap-2.5 lg:gap-4">
                <Kicker>{t('kicker')}</Kicker>
                <h2 className={sceneTitle}>{t('title')}</h2>
                <Link href={SUBJECT_PATH} prefetch={false} className="relative block overflow-hidden rounded-2xl no-underline hover:no-underline">
                    <Image src="/about/chania-market.jpg" alt="" width={896} height={512} sizes="(min-width: 1024px) 340px, 100vw" className="h-[120px] w-full object-cover [@media(max-width:1023px)_and_(max-height:739px)]:h-24 lg:h-[190px]" />
                    <div className="absolute inset-x-0 bottom-0 bg-linear-to-t from-black/85 to-transparent px-3.5 pb-3 pt-10 lg:px-4 lg:pb-3.5 lg:pt-14">
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-white/90 px-2.5 py-[3px] text-[11px] font-bold text-foreground">
                            <Landmark className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
                            {t('topic')}
                        </span>
                        <div className="mt-2 text-[18px] font-bold leading-tight text-white">{t('subject')}</div>
                    </div>
                </Link>
                <p className="hidden text-sm leading-relaxed text-muted-foreground lg:block">{t('text')}</p>
                <ArrowLink href={SUBJECT_PATH} className={HIDDEN_ON_SHORT_PHONE}>{t('link')}</ArrowLink>
            </div>
        </div>
    )
}

function Results({ ref, signature, flat, className }: SceneProps & { signature: React.Ref<SVGPathElement>; flat: boolean }) {
    const t = useTranslations('about.story.results')
    return (
        <div ref={ref} className={className}>
            <div className="flex flex-col gap-2.5 lg:gap-4">
                <Kicker>{t('kicker')}</Kicker>
                <h2 className={cn(sceneTitle, 'max-w-[720px]')}>{t('title')}</h2>
            </div>
            <div className="mt-4 grid grid-cols-1 gap-3 lg:mt-8 lg:grid-cols-2 lg:gap-6">
                <ResultCard icon={Bell} title={t('message.title')} text={t('message.text')} flat={flat}>
                    <div className="flex h-full flex-col bg-[#efeae2] text-[#111b21]">
                        <div className="flex items-center gap-2.5 bg-[#008069] px-3 py-2.5 text-white">
                            <Image src="/white-logo.png" alt="" width={26} height={22} className="h-[22px] w-auto" />
                            <div className="flex min-w-0 flex-col leading-tight">
                                <span className="truncate text-[13px] font-semibold">{t('message.sender')}</span>
                                <span className="text-[10.5px] opacity-80">WhatsApp Business</span>
                            </div>
                        </div>
                        <div className="mx-2.5 my-3 max-w-[88%] self-start rounded-[2px_12px_12px_12px] bg-white px-2.5 pb-1.5 pt-2 text-[12.5px] leading-[1.4] shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]">
                            <p>{t('message.body')}</p>
                            <div className="mt-1.5 flex items-start gap-1.5">
                                <MapPin className="mt-[3px] h-3 w-3 shrink-0 text-orange-deep" strokeWidth={2} aria-hidden />
                                <p>
                                    <span className="font-semibold">{t('message.subject')}</span>
                                    <br />
                                    <span className="text-[11.5px] text-[#667781]">{t('message.place')}</span>
                                </p>
                            </div>
                            <p className="mt-2 font-semibold text-[#027eb5]">{t('message.link')}</p>
                            <p className="mt-0.5 text-right text-[10px] text-[#667781]">09:41</p>
                        </div>
                    </div>
                </ResultCard>
                <ResultCard icon={FileText} title={t('minutes.title')} text={t('minutes.text')} wide flat={flat}>
                    <div className="px-4 py-3.5 lg:px-[26px] lg:py-6">
                        <div className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-muted-foreground">{t('minutes.kicker')}</div>
                        <div className="mt-1.5 text-[13.5px] font-semibold leading-snug text-foreground">{t('minutes.subject')}</div>
                        <p className="mt-2 text-xs leading-relaxed text-muted-foreground" style={recordFont}>{t('minutes.decision')}</p>
                        <div className="ml-auto mt-1 w-[110px] text-center text-xs text-muted-foreground lg:mt-3 lg:w-[150px]">
                            <svg viewBox="0 0 200 60" aria-hidden>
                                <path
                                    ref={signature}
                                    pathLength={1}
                                    strokeDasharray={1}
                                    className="fill-none stroke-orange [stroke-linecap:round] [stroke-width:2.4]"
                                    d="M8 42c16-30 28-36 27-22-1 15-16 26-13 27 6 2 20-22 28-21 5 1-6 17 1 17 9 0 14-19 21-18 6 1-5 17 3 17 10 0 18-34 30-33 8 1-14 32-3 33 12 0 21-17 32-16 10 1 1 13 12 13 14 0 22-10 38-12"
                                />
                            </svg>
                            {t('minutes.signer')}
                        </div>
                    </div>
                </ResultCard>
            </div>
        </div>
    )
}
