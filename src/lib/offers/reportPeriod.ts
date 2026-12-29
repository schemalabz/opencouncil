import { findReportContract, type ContractDays, type ReportContractMatch } from './state';

/**
 * The contract of a progress report, or the one reason why the period has no
 * report. A report covers two days or more. The reason about the contract comes
 * first. The report form shows this reason, and POST /api/admin/reports refuses
 * with it.
 *
 * This rule is not in `findReportContract`, because the MCP tool
 * `get_contract_usage` accepts one day.
 */
export function matchReportPeriod<T extends ContractDays>(
    contracts: T[],
    period: { from: string; to: string },
): ReportContractMatch<T> | { contract?: undefined; problem: 'reportPeriodOneDay' } {
    const match = findReportContract(contracts, period);
    return match.contract && period.from === period.to ? { problem: 'reportPeriodOneDay' } : match;
}
