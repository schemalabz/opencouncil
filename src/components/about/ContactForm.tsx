'use client'

import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react'
import { motion } from 'framer-motion'
import { Briefcase, Building2, CalendarClock, CheckCircle2, Mail, Phone, User, type LucideIcon } from 'lucide-react'
import { useTranslations } from 'next-intl'
import type { Realm } from '@prisma/client'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { PhoneField } from '@/components/ui/phone-field'
import { Link } from '@/i18n/routing'
import { submitContactForm } from '@/lib/actions/contact'
import { getRealmDomain } from '@/lib/realm'
import { PillButton, recordFont } from './primitives'
import type { ChosenMunicipality } from './PriceFinder'
import { useEuro } from './useEuro'

interface ContactFormProps {
    /** The municipality from the price finder: it fills its field, and its yearly estimate goes with the request. */
    chosen: ChosenMunicipality | null
    /** The realm names the petition page a resident should use instead of this form. */
    realm: Realm
}

type Status = 'form' | 'sending' | 'sent' | 'failed'

const EMPTY = { name: '', position: '', email: '', municipality: '', phone: '' }

// 16px on a phone: iOS zooms the page when a focused field is smaller.
const inputClass =
    'h-11 rounded-xl border-border bg-card px-3.5 text-base md:text-[15px] placeholder:text-muted-foreground/60 focus-visible:ring-2 focus-visible:ring-foreground/20 focus-visible:ring-offset-0'

function FieldLabel({ htmlFor, icon: Icon, children }: { htmlFor: string; icon: LucideIcon; children: React.ReactNode }) {
    return (
        <Label htmlFor={htmlFor} className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
            <Icon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
            {children}
        </Label>
    )
}

function Field({
    id,
    label,
    icon,
    ...input
}: { id: string; label: string; icon: LucideIcon } & React.ComponentProps<typeof Input>) {
    return (
        <div className="flex flex-col gap-1.5">
            <FieldLabel htmlFor={id} icon={icon}>
                {label}
            </FieldLabel>
            <Input id={id} className={inputClass} required {...input} />
        </div>
    )
}

/** The one form on the page: who you are, where, and how to reach you. Residents are sent to the petition instead. */
export default function ContactForm({ chosen, realm }: ContactFormProps) {
    const t = useTranslations('about.contactForm')
    const formatEuro = useEuro()
    const [status, setStatus] = useState<Status>('form')
    const [form, setForm] = useState(EMPTY)
    const [phoneValid, setPhoneValid] = useState(true)

    useEffect(() => {
        if (chosen) setForm((current) => ({ ...current, municipality: chosen.fullName }))
    }, [chosen])

    // A visitor who then types another municipality must not send the price of the first one.
    const estimate = chosen && form.municipality === chosen.fullName ? chosen.yearlyCost : null

    const update = (key: keyof typeof EMPTY) => (e: ChangeEvent<HTMLInputElement>) =>
        setForm((current) => ({ ...current, [key]: e.target.value }))

    const submit = async (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault()
        setStatus('sending')
        const result = await submitContactForm({
            contactName: form.name,
            contactPosition: form.position,
            contactEmail: form.email,
            contactMunicipality: form.municipality,
            contactPhone: form.phone,
            calculatedPrice: estimate,
        })
        setStatus(result.success ? 'sent' : 'failed')
    }

    if (status === 'sent') {
        return (
            <div role="status" className="flex flex-col items-center gap-3 rounded-2xl bg-card p-8 text-center text-foreground sm:p-10">
                <motion.span
                    initial={{ scale: 0 }}
                    animate={{ scale: 1 }}
                    transition={{ delay: 0.15, type: 'spring', stiffness: 220, damping: 16 }}
                    className="mb-1 flex h-14 w-14 items-center justify-center rounded-full bg-orange-wash text-orange-deep"
                >
                    <CheckCircle2 className="h-7 w-7" strokeWidth={1.8} aria-hidden />
                </motion.span>
                <h3 className="text-[22px] font-normal leading-tight tracking-[-0.01em] text-foreground">{t('thankYou')}</h3>
                <p className="max-w-[340px] text-sm leading-relaxed text-muted-foreground">
                    {t.rich('thankYouMessage', {
                        email: form.email,
                        strong: (chunks) => <span className="font-medium text-foreground">{chunks}</span>,
                    })}
                </p>
            </div>
        )
    }

    // `text-foreground` is necessary: the fields inherit their colour, and the section around the card has white text.
    return (
        <div className="rounded-2xl bg-card p-6 text-foreground md:p-8">
            {estimate != null && (
                <div className="mb-5 flex items-baseline justify-between gap-4 rounded-xl bg-orange-wash px-4 py-3">
                    <span className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-orange-deep">{t('estimatedCost')}</span>
                    <span className="whitespace-nowrap">
                        <span className="text-[20px] font-semibold tabular-nums text-foreground" style={recordFont}>{formatEuro(estimate)}</span>{' '}
                        <span className="text-sm text-muted-foreground">{t('vatSuffix')}</span>
                    </span>
                </div>
            )}

            <form onSubmit={submit} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field id="contact-municipality" label={t('municipality')} icon={Building2} value={form.municipality} onChange={update('municipality')} placeholder={t('municipalityPlaceholder')} autoComplete="organization" autoCapitalize="words" />
                <Field id="contact-position" label={t('position')} icon={Briefcase} value={form.position} onChange={update('position')} placeholder={t('positionPlaceholder')} autoComplete="organization-title" />
                <Field id="contact-name" label={t('name')} icon={User} value={form.name} onChange={update('name')} placeholder={t('namePlaceholder')} autoComplete="name" autoCapitalize="words" />
                <Field id="contact-email" label="Email" icon={Mail} type="email" value={form.email} onChange={update('email')} placeholder="email@example.com" autoComplete="email" />
                <div className="flex flex-col gap-1.5 sm:col-span-2">
                    <FieldLabel htmlFor="contact-phone" icon={Phone}>
                        {t('phone')}
                        <span className="font-normal text-muted-foreground">· {t('optional')}</span>
                    </FieldLabel>
                    <PhoneField
                        id="contact-phone"
                        mobileOnly={false}
                        value={form.phone}
                        onChange={(phone) => setForm((current) => ({ ...current, phone }))}
                        onValidityChange={({ isEmpty, isValid }) => setPhoneValid(isEmpty || isValid)}
                        placeholder={t('phonePlaceholder')}
                        invalidMessage={t('phoneInvalid')}
                    />
                </div>
                {status === 'failed' && (
                    <p role="alert" className="text-sm leading-relaxed text-destructive sm:col-span-2">
                        {t('errorTitle')}.{' '}
                        {t.rich('errorMessage', {
                            email: (chunks) => <a href="mailto:sales@touvlo.co" className="font-medium underline underline-offset-4">{chunks}</a>,
                        })}
                    </p>
                )}
                <PillButton type="submit" icon={CalendarClock} className="mt-1 w-full sm:col-span-2" disabled={status === 'sending' || !phoneValid}>
                    {t('submit')}
                </PillButton>
            </form>

            <p className="mt-4 text-center text-[12.5px] leading-relaxed text-muted-foreground">
                {t.rich('citizenNote', {
                    domain: getRealmDomain(realm),
                    link: (chunks) => (
                        <Link href="/petition" className="font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground">
                            {chunks}
                        </Link>
                    ),
                })}
            </p>
        </div>
    )
}
