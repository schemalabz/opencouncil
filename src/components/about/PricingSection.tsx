'use client'

import { useState } from 'react'
import { motion } from 'framer-motion'
import { Check } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { PLATFORM_PRICING_TIERS, SESSION_PROCESSING, getCombinedProcessingPrice, getPlatformPricingTier } from '@/lib/pricing'
import { cn } from '@/lib/utils'
import PriceFinder, { type ChosenMunicipality } from './PriceFinder'
import { Container, Kicker, SectionHeading, recordFont, reveal, revealDelayed } from './primitives'
import { useEuro } from './useEuro'

interface PricingSectionProps {
    crests: Array<{ id: string; logoImage: string }>
    onChoose: (municipality: ChosenMunicipality) => void
    onContactClick: () => void
}

function CheckItem({ children }: { children: string }) {
    return (
        <li className="flex items-start gap-2.5 text-sm leading-snug text-foreground">
            <Check className="mt-0.5 h-[15px] w-[15px] shrink-0 text-orange-deep" strokeWidth={2.4} aria-hidden />
            <span>{children}</span>
        </li>
    )
}

function Price({ value, unit }: { value: string; unit: string }) {
    return (
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="text-[34px] font-semibold tracking-[-0.02em] text-foreground tabular-nums md:text-[40px]" style={recordFont}>
                {value}
            </span>
            <span className="text-sm text-muted-foreground">{unit}</span>
        </div>
    )
}

/** What one municipality pays, then the full price list and what every subscription includes. Active realms only. */
export default function PricingSection({ crests, onChoose, onContactClick }: PricingSectionProps) {
    const t = useTranslations('about.pricing')
    const [population, setPopulation] = useState<number | null>(null)
    const currentTier = population === null ? null : getPlatformPricingTier(population)
    const formatCurrency = useEuro()
    const processing = getCombinedProcessingPrice()
    const tierLabels = t.raw('tiers') as string[]
    const sessionChecklist = [...(t.raw('sessionChecklist') as string[]), ...(t.raw('sessionChecklistExtra') as string[])]
    const includes = t.raw('extras.items') as string[]
    const additional = t.raw('extras.additionalItems') as string[]
    const monthly = PLATFORM_PRICING_TIERS.map((tier) => tier.monthlyPrice)
    const platformRange = `${formatCurrency(Math.min(...monthly))} – ${formatCurrency(Math.max(...monthly))}`

    const card = 'flex flex-col gap-4 rounded-2xl border border-border bg-card p-6 md:p-8'

    return (
        <section id="pricing" className="scroll-mt-20 md:scroll-mt-36 border-t border-border py-14 md:py-[88px]">
            <Container>
                <SectionHeading kicker={t('kicker')} title={t('title')} subtitle={t('subtitle')} />

                <PriceFinder crests={crests} onChoose={onChoose} onPopulationChange={setPopulation} onContactClick={onContactClick} />

                <div className="mt-4 grid grid-cols-1 gap-4 md:mt-6 md:grid-cols-2 md:gap-6">
                    <motion.div {...reveal} className={card}>
                        <Kicker>{t('sessionProcessing')}</Kicker>
                        <Price value={formatCurrency(processing.pricePerHour)} unit={t('perHourSession')} />
                        <p className="text-sm leading-relaxed text-muted-foreground">{t('sessionProcessingDesc')}</p>
                        <ul className="flex flex-col gap-2.5 pt-1">
                            {sessionChecklist.map((item) => (
                                <CheckItem key={item}>{item}</CheckItem>
                            ))}
                        </ul>
                        <p className="mt-auto border-t border-border pt-3 text-[12.5px] leading-relaxed text-muted-foreground">
                            {t('archiveNote', { price: formatCurrency(SESSION_PROCESSING.pricePerHour) })}
                        </p>
                    </motion.div>

                    <motion.div {...revealDelayed(0.1)} className={card}>
                        <Kicker>{t('platformUsage')}</Kicker>
                        <Price value={platformRange} unit={t('perMonthBy')} />
                        <p className="text-sm leading-relaxed text-muted-foreground">{t('platformSummary')}</p>
                        <dl className="flex flex-col pt-0.5">
                            {PLATFORM_PRICING_TIERS.map((tier, index) => (
                                <div
                                    key={tier.label}
                                    className={cn(
                                        '-mx-2.5 flex justify-between gap-3 border-t border-border px-2.5 py-2 text-sm',
                                        index === 0 && 'border-transparent',
                                        tier === currentTier && 'rounded-lg border-transparent bg-orange/10 font-semibold [&+div]:border-transparent',
                                    )}
                                >
                                    <dt className="text-foreground">{tierLabels[index] ?? tier.label}</dt>
                                    <dd className={cn('m-0 text-foreground tabular-nums', tier === currentTier ? 'font-semibold' : 'font-medium')} style={recordFont}>
                                        {tier.monthlyPrice === 0 ? t('free') : `${formatCurrency(tier.monthlyPrice)} ${t('perMonth')}`}
                                    </dd>
                                </div>
                            ))}
                        </dl>
                    </motion.div>
                </div>

                <motion.div {...reveal} className="mt-7 flex flex-col gap-4 md:mt-10">
                    <Kicker tone="muted">{t('extras.subtitle')}</Kicker>
                    <ul className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 md:gap-x-6 md:gap-y-3 xl:grid-cols-4">
                        {includes.map((item) => (
                            <CheckItem key={item}>{item}</CheckItem>
                        ))}
                    </ul>
                    {additional.length > 0 && (
                        <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                            {t('extras.additionalCharges')} {additional.join(' · ')}
                        </p>
                    )}
                </motion.div>

                <motion.p {...reveal} className="mt-7 max-w-[620px] text-[12.5px] leading-relaxed text-muted-foreground md:mt-10">{t('vatNote')}</motion.p>
            </Container>
        </section>
    )
}
