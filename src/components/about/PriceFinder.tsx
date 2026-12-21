'use client'

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { CalendarClock, Search } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import { getIntlLocale } from '@/lib/formatters/time'
import { estimateYearlyPricing, getCombinedProcessingPrice, getPlatformMonthlyPrice } from '@/lib/pricing'
import { cn } from '@/lib/utils'
import GreeceMap from './GreeceMap'
import { MUNICIPALITIES_URL, readMunicipalities, searchMunicipalities, type Municipality } from './municipalities'
import { PillButton, recordFont } from './primitives'
import { useEuro } from './useEuro'

/** The year that the estimate counts. The copy of the figure names both numbers. */
const MEETINGS_PER_YEAR = 20
const HOURS_PER_MEETING = 3

/** The municipality on show before the visitor chooses one. It is an example only: it does not go into the form. */
const EXAMPLE_ID = 'volos'

export interface ChosenMunicipality {
    /** The bare name, to put in a sentence. */
    name: string
    /** The full name, as in "Municipality of Volos". */
    fullName: string
    yearlyCost: number
}

interface PriceFinderProps {
    crests: Array<{ id: string; logoImage: string }>
    onChoose: (municipality: ChosenMunicipality) => void
    /** The population on show, so that the price list can mark its tier. */
    onPopulationChange: (population: number) => void
    onContactClick: () => void
}

function Figure({ value, label }: { value: string; label: string }) {
    return (
        <div>
            <div className="whitespace-nowrap text-[22px] font-semibold leading-tight tracking-[-0.02em] text-foreground lg:text-[26px]" style={recordFont}>{value}</div>
            <div className="text-[12.5px] leading-snug text-muted-foreground">{label}</div>
        </div>
    )
}

/** What the visitor's own municipality pays: a name to type, or a place to press on the map. */
export default function PriceFinder({ crests, onChoose, onPopulationChange, onContactClick }: PriceFinderProps) {
    const t = useTranslations('about.pricing.finder')
    const tHero = useTranslations('about.hero')
    const tPricing = useTranslations('about.pricing')
    const locale = useLocale()
    const listId = useId()
    const root = useRef<HTMLDivElement>(null)
    const list = useRef<HTMLUListElement>(null)
    const [municipalities, setMunicipalities] = useState<Municipality[]>([])
    const [failed, setFailed] = useState(false)
    const [selected, setSelected] = useState<Municipality | null>(null)
    /** What the visitor types; null while the field shows the selected municipality. */
    const [query, setQuery] = useState<string | null>(null)
    const [highlighted, setHighlighted] = useState(0)

    const formatEuro = useEuro()
    const formatNumber = useMemo(() => {
        const number = new Intl.NumberFormat(getIntlLocale(locale))
        return (value: number) => number.format(value)
    }, [locale])

    // The names and the outlines are about 50 KB compressed. Most visitors do not
    // reach the prices, so load them only when the card comes near the screen.
    useEffect(() => {
        if (!root.current) return
        const controller = new AbortController()
        const load = async () => {
            try {
                const response = await fetch(MUNICIPALITIES_URL, { signal: controller.signal })
                if (!response.ok) throw new Error(`HTTP ${response.status}`)
                const loaded = readMunicipalities(await response.json(), locale)
                setMunicipalities(loaded)
                setSelected((current) => loaded.find(({ id }) => id === (current?.id ?? EXAMPLE_ID)) ?? null)
            } catch (error) {
                if (controller.signal.aborted) return
                console.error('Failed to load the municipalities:', error)
                setFailed(true)
            }
        }
        const observer = new IntersectionObserver(
            ([entry]) => {
                if (!entry.isIntersecting) return
                observer.disconnect()
                void load()
            },
            { rootMargin: '1200px 0px' },
        )
        observer.observe(root.current)
        return () => {
            observer.disconnect()
            controller.abort()
        }
    }, [locale])

    useEffect(() => {
        if (selected) onPopulationChange(selected.population)
    }, [selected, onPopulationChange])

    const options = useMemo(() => (query === null ? [] : searchMunicipalities(municipalities, query)), [municipalities, query])
    const open = options.length > 0

    useEffect(() => {
        list.current?.children[highlighted]?.scrollIntoView({ block: 'nearest' })
    }, [highlighted, open])

    // The price list below holds the same prices, so a card with no data has nothing to add.
    if (failed) return null

    const yearlyCost = (population: number) => estimateYearlyPricing(population, MEETINGS_PER_YEAR, HOURS_PER_MEETING, true).totalYearlyCost

    const choose = (municipality: Municipality) => {
        setSelected(municipality)
        setQuery(null)
        const { name, population } = municipality
        onChoose({ name, fullName: t('name', { name }), yearlyCost: yearlyCost(population) })
    }

    const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            if (!open) {
                setQuery('')
                setHighlighted(0)
                return
            }
            const step = event.key === 'ArrowDown' ? 1 : -1
            setHighlighted((current) => (current + step + options.length) % options.length)
        } else if (event.key === 'Enter' && open) {
            event.preventDefault()
            choose(options[highlighted])
        } else if (event.key === 'Escape') {
            setQuery(null)
        }
    }

    const monthly = selected && getPlatformMonthlyPrice(selected.population)

    return (
        <div
            ref={root}
            className="mt-7 grid grid-cols-1 items-center gap-6 rounded-2xl border border-border bg-card px-3 pb-3 pt-5 md:mt-11 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-12 lg:py-3 lg:pl-8"
        >
            <div className="px-2 lg:px-0">
                <label htmlFor={`${listId}-input`} className="mb-2 block text-[13px] font-semibold text-foreground">{t('label')}</label>
                <div className="relative">
                    <Search className="pointer-events-none absolute left-3.5 top-[15px] h-[18px] w-[18px] text-muted-foreground" aria-hidden />
                    <input
                        id={`${listId}-input`}
                        role="combobox"
                        aria-expanded={open}
                        aria-controls={`${listId}-list`}
                        aria-autocomplete="list"
                        aria-activedescendant={open ? `${listId}-${options[highlighted]?.id}` : undefined}
                        autoComplete="off"
                        placeholder={t('placeholder')}
                        value={query ?? (selected ? t('name', { name: selected.name }) : '')}
                        onChange={(event) => {
                            setQuery(event.target.value)
                            setHighlighted(0)
                        }}
                        onFocus={(event) => event.target.select()}
                        onBlur={() => setQuery(null)}
                        onKeyDown={onKeyDown}
                        className="h-12 w-full rounded-xl border border-border bg-card pl-[42px] pr-3.5 text-[17px] text-foreground outline-hidden focus:border-orange focus:ring-[3px] focus:ring-orange/15"
                    />
                    {query?.trim() && municipalities.length > 0 && !open && (
                        <p role="status" className="absolute inset-x-0 top-[54px] z-20 rounded-xl border border-border bg-card px-4 py-3 text-[15px] text-muted-foreground shadow-[0_18px_40px_-22px_rgba(12,10,9,0.45)]">
                            {t('noMatch')}
                        </p>
                    )}
                    {open && (
                        <ul
                            ref={list}
                            id={`${listId}-list`}
                            role="listbox"
                            aria-label={t('label')}
                            className="absolute inset-x-0 top-[54px] z-20 m-0 max-h-[264px] list-none overflow-y-auto rounded-xl border border-border bg-card p-1 shadow-[0_18px_40px_-22px_rgba(12,10,9,0.45)]"
                        >
                            {options.map((municipality, index) => (
                                <li
                                    key={municipality.id}
                                    id={`${listId}-${municipality.id}`}
                                    role="option"
                                    aria-selected={index === highlighted}
                                    // Before the blur of the field, which closes the list.
                                    onMouseDown={(event) => {
                                        event.preventDefault()
                                        choose(municipality)
                                    }}
                                    className={cn('flex cursor-pointer justify-between gap-3 rounded-lg px-3 py-2.5 text-[15px] text-foreground hover:bg-muted', index === highlighted && 'bg-muted')}
                                >
                                    <span>{t('name', { name: municipality.name })}</span>
                                    <span className="text-muted-foreground" style={recordFont}>{formatNumber(municipality.population)}</span>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>

                <div aria-live="polite" className="my-[18px] grid min-h-[88px] grid-cols-[auto_auto_auto] justify-between gap-3 lg:my-7 lg:gap-4">
                    {selected && (
                        <>
                            <Figure
                                value={monthly ? formatEuro(monthly) : tPricing('free')}
                                label={t('perMonth', { population: formatNumber(selected.population) })}
                            />
                            <Figure value={formatEuro(getCombinedProcessingPrice().pricePerHour)} label={t('perHour')} />
                            <Figure
                                value={formatEuro(yearlyCost(selected.population))}
                                label={t('perYear', { meetings: MEETINGS_PER_YEAR, hours: HOURS_PER_MEETING })}
                            />
                        </>
                    )}
                </div>
                <PillButton icon={CalendarClock} onClick={onContactClick} className="w-full">{tHero('scheduleCall')}</PillButton>
            </div>

            <GreeceMap municipalities={municipalities} crests={crests} selectedId={selected?.id ?? null} onSelect={choose} />
        </div>
    )
}
