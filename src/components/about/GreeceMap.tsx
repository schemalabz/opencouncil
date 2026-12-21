'use client'

import { memo, useState, type MouseEvent } from 'react'
import { useTranslations } from 'next-intl'
import { cn } from '@/lib/utils'
import type { Municipality } from './municipalities'

/** The country in the units of the outlines, with room for the inset and the caption at the bottom. */
const COUNTRY_VIEW_BOX = '-150 -110 9100 9100'

/** Attica is too small to press at the scale of the country, and a third of the customers are there. */
const ATTICA_ID = 'athens'
const ATTICA_SIZE = 540
const CREST_RADIUS = 210

interface GreeceMapProps {
    municipalities: Municipality[]
    crests: Array<{ id: string; logoImage: string }>
    selectedId: string | null
    onSelect: (municipality: Municipality) => void
}

interface OutlinesProps {
    municipalities: Municipality[]
    customers: ReadonlySet<string>
    selectedId: string | null
    strokeWidth: number
}

const Outlines = memo(function Outlines({ municipalities, customers, selectedId, strokeWidth }: OutlinesProps) {
    return municipalities.map(({ id, path }) => (
        <path
            key={id}
            data-id={id}
            d={path}
            strokeWidth={strokeWidth}
            className={cn(
                'cursor-pointer transition-[fill] duration-150',
                id === selectedId
                    ? 'fill-orange stroke-white'
                    : customers.has(id)
                        ? 'fill-[#ffd2b3] stroke-white hover:fill-[#ffb98a]'
                        : 'fill-[#fafaf9] stroke-[#cfccc8] hover:fill-[#fff1e8]',
            )}
        />
    ))
})

/**
 * The municipalities of Greece, in the look of the landing map, with the crest
 * of each one that uses OpenCouncil. The map is a second way to choose for a
 * pointer; the field beside it does the same from the keyboard.
 */
export default function GreeceMap({ municipalities, crests, selectedId, onSelect }: GreeceMapProps) {
    const t = useTranslations('about.pricing.finder')
    const [hoveredId, setHoveredId] = useState<string | null>(null)
    const [customers] = useState(() => new Set(crests.map(({ id }) => id)))

    const attica = municipalities.find(({ id }) => id === ATTICA_ID)
    const inAttica = (municipality: Municipality, margin = 0) =>
        attica !== undefined &&
        Math.abs(municipality.x - attica.x) < ATTICA_SIZE / 2 + margin &&
        Math.abs(municipality.y - attica.y) < ATTICA_SIZE / 2 + margin

    const under = (event: MouseEvent<HTMLElement>) => (event.target instanceof SVGElement ? event.target.dataset.id : undefined)
    const hovered = municipalities.find(({ id }) => id === hoveredId)

    return (
        <figure
            className="relative m-0 aspect-square overflow-hidden rounded-xl border border-border bg-[#e7e6e4] lg:aspect-auto lg:h-[460px]"
            onMouseOver={(event) => setHoveredId(under(event) ?? null)}
            onMouseLeave={() => setHoveredId(null)}
            onClick={(event) => {
                const municipality = municipalities.find(({ id }) => id === under(event))
                if (municipality) onSelect(municipality)
            }}
        >
            <svg viewBox={COUNTRY_VIEW_BOX} role="img" aria-label={t('mapLabel')} className="absolute inset-0 h-full w-full">
                <Outlines municipalities={municipalities} customers={customers} selectedId={selectedId} strokeWidth={9} />
                {crests.map(({ id, logoImage }) => {
                    const place = municipalities.find((municipality) => municipality.id === id)
                    if (!place || inAttica(place)) return null
                    return (
                        <g key={id} className="pointer-events-none">
                            <circle cx={place.x} cy={place.y} r={CREST_RADIUS} strokeWidth={25} className="fill-white stroke-orange" />
                            <image href={logoImage} x={place.x - 140} y={place.y - 140} width={280} height={280} />
                        </g>
                    )
                })}
            </svg>
            {attica && (
                <svg
                    viewBox={`${attica.x - ATTICA_SIZE / 2} ${attica.y - ATTICA_SIZE / 2} ${ATTICA_SIZE} ${ATTICA_SIZE}`}
                    aria-hidden
                    className="absolute bottom-[58px] left-3.5 aspect-square w-[21%] rounded-xl border border-border bg-[#e7e6e4] shadow-xs"
                >
                    <Outlines municipalities={municipalities.filter((municipality) => inAttica(municipality, 430))} customers={customers} selectedId={selectedId} strokeWidth={3.5} />
                </svg>
            )}
            <figcaption className="pointer-events-none absolute bottom-3.5 left-3.5 inline-flex min-h-[34px] max-w-[calc(100%-28px)] items-center gap-2 rounded-full border border-border bg-card px-3 text-[13px] text-foreground shadow-xs">
                <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-orange" />
                {hovered
                    ? t(customers.has(hovered.id) ? 'customerOnMap' : 'name', { name: hovered.name })
                    : t('mapHint')}
            </figcaption>
        </figure>
    )
}
