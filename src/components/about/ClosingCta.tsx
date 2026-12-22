'use client'

import { useCallback, useRef } from 'react'
import { motion } from 'framer-motion'
import { PhoneCall } from 'lucide-react'
import { useTranslations } from 'next-intl'
import type { Realm } from '@prisma/client'
import { getRealmContactPhone, telHref, type RealmStage } from '@/lib/realm'
import ContactForm from './ContactForm'
import type { ChosenMunicipality } from './PriceFinder'
import { Container, PillButton, reveal, revealDelayed } from './primitives'

interface ClosingCtaProps {
    realm: Realm
    stage: RealmStage
    /** The municipality that the visitor chose in the price finder. */
    chosen: ChosenMunicipality | null
}

/** The dark band at the end: the one ask, with its form, on a grid that warms under the pointer. */
export default function ClosingCta({ realm, stage, chosen }: ClosingCtaProps) {
    const t = useTranslations('about.cta')
    const contactPhone = getRealmContactPhone(realm)
    const glowRef = useRef<HTMLDivElement>(null)

    const handleMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
        if (!glowRef.current) return
        const rect = e.currentTarget.getBoundingClientRect()
        glowRef.current.style.setProperty('--mouse-x', `${e.clientX - rect.left}px`)
        glowRef.current.style.setProperty('--mouse-y', `${e.clientY - rect.top}px`)
        glowRef.current.style.opacity = '1'
    }, [])

    const handleMouseLeave = useCallback(() => {
        if (glowRef.current) glowRef.current.style.opacity = '0'
    }, [])

    return (
        <section id="contact" className="relative scroll-mt-14 overflow-hidden bg-[#0a0a0a] text-white md:scroll-mt-20" onMouseMove={handleMouseMove} onMouseLeave={handleMouseLeave}>
            {/* Base grid, faint and always there */}
            <div
                aria-hidden
                className="absolute inset-0"
                style={{
                    backgroundImage:
                        'linear-gradient(rgba(255,255,255,0.04) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.04) 1px, transparent 1px)',
                    backgroundSize: '48px 48px',
                }}
            />
            {/* The same grid in orange, masked to a disc that follows the pointer: only the lines glow. */}
            <div
                ref={glowRef}
                aria-hidden
                className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-500"
                style={{
                    backgroundImage:
                        'linear-gradient(rgba(255,160,60,0.4) 1px, transparent 1px), linear-gradient(90deg, rgba(255,160,60,0.4) 1px, transparent 1px)',
                    backgroundSize: '48px 48px',
                    maskImage: 'radial-gradient(circle 250px at var(--mouse-x, 50%) var(--mouse-y, 50%), black 0%, transparent 100%)',
                    WebkitMaskImage: 'radial-gradient(circle 250px at var(--mouse-x, 50%) var(--mouse-y, 50%), black 0%, transparent 100%)',
                }}
            />

            <Container className="relative grid grid-cols-1 items-center gap-9 py-16 md:py-24 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-16">
                <motion.div {...reveal} className="flex flex-col items-start gap-4 md:gap-5">
                    <h2 className="text-[28px]! font-normal! leading-[1.12]! tracking-[-0.02em] text-left! text-white text-balance md:text-[40px]!">
                        {stage === 'pending' ? t('titlePending') : chosen ? t('titleFor', { name: chosen.name }) : t('title')}
                    </h2>
                    <p className="max-w-[520px] text-base leading-relaxed text-white/60 text-pretty md:text-lg md:leading-7">{t('subtitle')}</p>
                    <PillButton icon={PhoneCall} dark variant="outline" href={telHref(contactPhone)}>{contactPhone}</PillButton>
                </motion.div>
                <motion.div {...revealDelayed(0.1)}>
                    <ContactForm chosen={chosen} realm={realm} />
                </motion.div>
            </Container>
        </section>
    )
}
