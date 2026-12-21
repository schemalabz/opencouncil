import { Link } from '@/i18n/routing'
import points from './municipalityPoints.json'

export interface HeroMapCity {
    id: string
    logoImage: string
    name: string
    href: string
}

/** The units of public/about/greece.svg and of the points. */
const WIDTH = 8900
const HEIGHT = 8700
/** The distance between two crests that touch. */
const CREST_SIZE = 740

const POINTS: Record<string, number[] | undefined> = points

/** Moves crests that overlap apart, a little at a time: a third of the municipalities are in Attica. */
export function spreadCrests(places: Array<{ x: number; y: number }>): Array<{ x: number; y: number }> {
    const spread = places.map((place) => ({ ...place }))
    for (let round = 0; round < 80; round++) {
        for (let i = 0; i < spread.length; i++) {
            for (let j = i + 1; j < spread.length; j++) {
                const [a, b] = [spread[i], spread[j]]
                const distance = Math.hypot(b.x - a.x, b.y - a.y)
                if (distance >= CREST_SIZE) continue
                // Two crests on the same point have no direction: take one from the index.
                const angle = distance > 0 ? Math.atan2(b.y - a.y, b.x - a.x) : j
                const push = (CREST_SIZE - distance) / 2
                a.x -= Math.cos(angle) * push
                a.y -= Math.sin(angle) * push
                b.x += Math.cos(angle) * push
                b.y += Math.sin(angle) * push
            }
        }
    }
    return spread
}

/** Greece with the crest of each municipality that uses OpenCouncil, beside the headline of a wide and high screen. */
export default function HeroMap({ cities, className }: { cities: HeroMapCity[]; className?: string }) {
    const onMap = cities.flatMap((city) => {
        const point = POINTS[city.id]
        return point ? [{ ...city, x: point[0], y: point[1] }] : []
    })
    const places = spreadCrests(onMap)

    return (
        <div className={className}>
            <div className="relative h-full" style={{ aspectRatio: `${WIDTH} / ${HEIGHT}` }}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a static outline, nothing to optimize */}
                <img src="/about/greece.svg" alt="" className="absolute inset-0 h-full w-full" />
                {onMap.map((city, index) => (
                    <Link
                        key={city.id}
                        href={city.href}
                        title={city.name}
                        aria-label={city.name}
                        prefetch={false}
                        className="absolute flex aspect-square w-[7.8%] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-[1.5px] border-orange bg-white transition-transform duration-200 hover:z-10 hover:scale-125"
                        style={{ left: `${(places[index].x / WIDTH) * 100}%`, top: `${(places[index].y / HEIGHT) * 100}%` }}
                    >
                        {/* eslint-disable-next-line @next/next/no-img-element -- crests live on the CDN, at their own sizes */}
                        <img src={city.logoImage} alt="" className="h-[68%] w-[68%] object-contain" />
                    </Link>
                ))}
            </div>
        </div>
    )
}
