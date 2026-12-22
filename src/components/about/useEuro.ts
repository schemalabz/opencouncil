import { useMemo } from 'react'
import { useLocale } from 'next-intl'
import { getIntlLocale } from '@/lib/formatters/time'

/** Whole euros, in the visitor's locale: "20 €" on the Greek site, "€20" on the English one. */
export function useEuro(): (value: number) => string {
    const locale = useLocale()
    return useMemo(() => {
        const euro = new Intl.NumberFormat(getIntlLocale(locale), { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })
        return (value) => euro.format(value)
    }, [locale])
}
