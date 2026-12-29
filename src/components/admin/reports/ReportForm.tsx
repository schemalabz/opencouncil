"use client";

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useValidationMessage, useZodResolver } from '@/hooks/useLocalizedValidation';
import { useForm } from 'react-hook-form';
import * as z from 'zod';
import { startOfMonth, subMonths, endOfMonth, addMonths, subDays, isSameDay, format, min, parseISO } from 'date-fns';
import { monthsBetween } from '@/lib/utils';
import { matchReportPeriod } from '@/lib/offers/reportPeriod';
import { findReportContract, type ContractDays } from '@/lib/offers/state';
import { Loader2, Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
    Form,
    FormControl,
    FormField,
    FormItem,
    FormLabel,
    FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { DateRangePicker } from '@/components/ui/date-range-picker';
import { CityCombobox } from '@/components/cities/CityCombobox';
import { useToast } from '@/hooks/use-toast';
import { vmsg } from '@/lib/zod-schemas/messages';
import { reportFormSchema, reportRequestSchema } from '@/lib/zod-schemas/report';
import { apiErrorMessage } from '@/lib/utils/validationIssues';
import { AdminPage, AdminPageHeader } from '@/components/admin/AdminPage';

/** A signed contract that a report can be about. */
export interface ReportContract extends ContractDays {
    id: string;
    adam: string | null;
}

type Period = { from: Date; to: Date };

interface ReportFormProps {
    cities: Array<{ id: string; name: string; name_municipality: string }>;
    /** Map of cityId → its signed contracts, the newest first */
    contracts: Record<string, ReportContract[]>;
}

function getEndOfLastMonth(): Date {
    return endOfMonth(subMonths(startOfMonth(new Date()), 1));
}

/** The period as the calendar days that the API takes. */
function periodDays({ from, to }: Period): { from: string; to: string } {
    return { from: format(from, 'yyyy-MM-dd'), to: format(to, 'yyyy-MM-dd') };
}

/**
 * The period that the form starts with: the newest contract that had started
 * by the end of last month, up to that day or to its own last day. A renewal
 * that has just started has nothing to report yet. When every contract starts
 * later, it is the first half-year of the earliest one.
 */
function getDefaultPeriod(contracts: ReportContract[]): Period | undefined {
    const lastDay = getEndOfLastMonth();
    const contract = contracts.find(c => parseISO(c.startDay) <= lastDay);
    if (contract) return { from: parseISO(contract.startDay), to: min([lastDay, parseISO(contract.lastDay)]) };
    return contracts.length > 0 ? getHalfYears(contracts[contracts.length - 1])[0] : undefined;
}

type HalfYear = Period & { number: number };

/**
 * The contract's period split into six-month chunks. Contracts are usually a
 * year (two halves) but not always — the last chunk is clipped to the
 * contract's last day, so a 9-month contract yields a full and a 3-month one.
 */
function getHalfYears(contract: ReportContract): HalfYear[] {
    const start = parseISO(contract.startDay);
    const end = parseISO(contract.lastDay);
    const halves: HalfYear[] = [];

    for (let i = 0; i < 20; i++) {
        const from = addMonths(start, i * 6);
        if (from > end) break;
        const nextStart = addMonths(start, (i + 1) * 6);
        const to = nextStart > end ? end : subDays(nextStart, 1);
        halves.push({ number: i + 1, from, to });
    }

    return halves;
}

export function ReportForm({ cities, contracts }: ReportFormProps) {
    const [isGenerating, setIsGenerating] = useState(false);
    const { toast } = useToast();
    const t = useTranslations('ReportForm');
    const validationMessage = useValidationMessage();

    const form = useForm({
        resolver: useZodResolver(reportFormSchema),
        defaultValues: {
            cityId: '',
            contractReference: '',
        },
    });

    const selectedCityId = form.watch('cityId');
    const selectedPeriod = form.watch('dateRange');
    const cityContracts = contracts[selectedCityId] ?? [];
    const cityHasNoContract = !!selectedCityId && cityContracts.length === 0;
    const periodProblem = selectedCityId && selectedPeriod?.from && selectedPeriod.to
        ? matchReportPeriod(cityContracts, periodDays(selectedPeriod)).problem
        : undefined;
    // A city without contracts gets no default period, so its problem must show without one.
    const reportProblem = cityHasNoContract ? 'reportCityNoContract' : periodProblem;

    // The contract whose ΑΔΑΜ the form filled in. A new period of the same
    // contract keeps the number that the person typed.
    const [filledContractId, setFilledContractId] = useState<string | null>(null);

    // setValue does not validate on its own. After a submit, each value that a
    // period fills must update the error of its field, as a typed value does.
    const afterSubmit = { shouldValidate: form.formState.isSubmitted };

    function handlePeriodChange(period: Period, periodContracts: ReportContract[], filledId: string | null = filledContractId) {
        form.setValue('dateRange', period, afterSubmit);
        const { contract } = findReportContract(periodContracts, periodDays(period));
        if (contract && contract.id !== filledId) {
            form.setValue('contractReference', contract.adam ?? '', afterSubmit);
            setFilledContractId(contract.id);
        }
    }

    function handleCityChange(cityId: string, fieldOnChange: (value: string) => void) {
        fieldOnChange(cityId);
        form.setValue('contractReference', '');
        form.clearErrors('contractReference');
        setFilledContractId(null);
        const newContracts = contracts[cityId] ?? [];
        const period = getDefaultPeriod(newContracts);
        if (period) handlePeriodChange({ from: period.from, to: period.to }, newContracts, null);
    }

    async function onSubmit(values: z.output<typeof reportFormSchema>) {
        setIsGenerating(true);
        try {
            const { from: startDate, to: endDate } = periodDays(values.dateRange);
            const response = await fetch('/api/admin/reports', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    cityId: values.cityId,
                    startDate,
                    endDate,
                    contractReference: values.contractReference,
                } satisfies z.input<typeof reportRequestSchema>),
            });

            if (!response.ok) {
                throw new Error(apiErrorMessage(await response.json(), response.status, t('failed'), validationMessage));
            }

            const blob = await response.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            const disposition = response.headers.get('Content-Disposition');
            const filenameMatch = disposition?.match(/filename="(.+)"/);
            a.download = filenameMatch?.[1] || 'report.docx';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);

            toast({ title: t('success') });
        } catch (error) {
            toast({
                title: t('error'),
                description: error instanceof Error ? error.message : t('failed'),
                variant: 'destructive',
            });
        } finally {
            setIsGenerating(false);
        }
    }

    return (
        <AdminPage width="narrow">
            <AdminPageHeader title={t('title')} />
            <Form {...form}>
                <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
                    <FormField
                        control={form.control}
                        name="cityId"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t('city')}</FormLabel>
                                <FormControl>
                                    <CityCombobox
                                        cities={cities}
                                        value={field.value || null}
                                        onChange={(cityId) => handleCityChange(cityId, field.onChange)}
                                        getLabel={city => city.name_municipality}
                                        placeholder={t('selectCity')}
                                        searchPlaceholder={t('searchCity')}
                                        emptyMessage={t('noCityFound')}
                                    />
                                </FormControl>
                                <FormMessage />
                            </FormItem>
                        )}
                    />

                    <FormField
                        control={form.control}
                        name="contractReference"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t('contractReference')}</FormLabel>
                                <FormControl>
                                    <Input placeholder={t('contractReferencePlaceholder')} {...field} />
                                </FormControl>
                                <FormMessage />
                            </FormItem>
                        )}
                    />

                    <FormField
                        control={form.control}
                        name="dateRange"
                        render={({ field }) => (
                            <FormItem className="flex flex-col">
                                <FormLabel>{t('period')}</FormLabel>
                                <FormControl>
                                    <DateRangePicker
                                        value={field.value}
                                        onChange={(range) => {
                                            if (range?.from) {
                                                handlePeriodChange({ from: range.from, to: range.to ?? range.from }, cityContracts);
                                            }
                                        }}
                                    />
                                </FormControl>
                                {cityContracts.map(contract => (
                                    <div key={contract.id} role="group" aria-labelledby={`contract-${contract.id}`} className="flex flex-wrap gap-2 pt-1">
                                        <p id={`contract-${contract.id}`} className="w-full text-xs text-muted-foreground">
                                            {contract.adam ? t('contract', { adam: contract.adam }) : t('contractWithoutAdam')}
                                        </p>
                                        {getHalfYears(contract).map(half => {
                                            const isSelected = !!field.value?.from && !!field.value?.to
                                                && isSameDay(field.value.from, half.from)
                                                && isSameDay(field.value.to, half.to);
                                            return (
                                                <Button
                                                    key={half.number}
                                                    type="button"
                                                    variant={isSelected ? 'default' : 'outline'}
                                                    size="sm"
                                                    onClick={() => handlePeriodChange({ from: half.from, to: half.to }, cityContracts)}
                                                >
                                                    {t('halfYear', { number: half.number })}
                                                    <span className="ml-2 text-xs opacity-70">
                                                        {format(half.from, 'dd/MM/yy')} – {format(half.to, 'dd/MM/yy')}
                                                    </span>
                                                </Button>
                                            );
                                        })}
                                    </div>
                                ))}
                                {field.value?.from && field.value?.to && (
                                    <p className="text-xs text-muted-foreground">
                                        {t('months', { count: monthsBetween(field.value.from, field.value.to) })}
                                    </p>
                                )}
                                {reportProblem && (
                                    <p role="alert" className="text-sm text-destructive">{validationMessage(vmsg(reportProblem))}</p>
                                )}
                                {!cityHasNoContract && <FormMessage />}
                            </FormItem>
                        )}
                    />

                    <Button type="submit" disabled={isGenerating}>
                        {isGenerating ? (
                            <>
                                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                {t('generating')}
                            </>
                        ) : (
                            <>
                                <Download className="mr-2 h-4 w-4" />
                                {t('generate')}
                            </>
                        )}
                    </Button>
                </form>
            </Form>
        </AdminPage>
    );
}
