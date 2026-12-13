export {
  assertBalancedJournalLines,
  buildSalePaidJournalLines,
  type JournalLineInput,
  type LedgerEntrySide,
} from './domain/ledger';

export {
  buildSafeCsvExport,
  computeOccupancyBps,
  computeProfitabilitySummary,
  sanitizeCsvCell,
  validateReportPeriodAndZone,
  type ProfitabilityInput,
  type ProfitabilitySummary,
  type ReportEnvelopeMeta,
  type ReportStatus,
  type ReportType,
} from './domain/reports';

export {
  postJournalEntry,
  postJournalEntrySchema,
  reverseJournalEntry,
  type FinanceAuditMeta,
  type PostJournalEntryInput,
} from './application/ledger-service';

export {
  exportReportCsv,
  getOccupancyReport,
  getSalesAndProfitabilityReport,
  reportQuerySchema,
  type OccupancyReport,
  type ReportAuditMeta,
  type ReportQueryInput,
  type SalesAndProfitabilityReport,
} from './application/reporting-service';

export {
  buildGroundedAdvisoryResponse,
  buildRefusalResponse,
  classifyAdvisoryTopic,
  detectProhibitedMutationIntent,
  type AdvisoryAssistantResponse,
  type AdvisorySourceCitation,
  type AdvisoryTopic,
} from './domain/assistant';

export {
  assistantQuerySchema,
  queryAdvisoryAssistant,
  type AssistantAuditMeta,
  type AssistantQueryInput,
} from './application/assistant-service';

export { postMvpSaleJournal } from './application/mvp-sale-journal';

export { mvpReportQuerySchema, type MvpReport } from './domain/mvp-reports';
export { readMvpReport } from './application/mvp-report-service';
export {
  postDepositReceivedJournal,
  postDepositRefundedJournal,
  postDepositSaleJournal,
} from './application/deposit-journal';
