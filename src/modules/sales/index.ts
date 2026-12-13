/**
 * Canonical sale and cash session states (MASTER_SPECIFICATION.md §6).
 */
export const SALE_STATUSES = [
  'draft',
  'open',
  'paid',
  'partially_refunded',
  'refunded',
  'voided',
] as const;

export type SaleStatus = (typeof SALE_STATUSES)[number];

export const CASH_SESSION_STATUSES = ['open', 'closing', 'closed', 'reconciled'] as const;

export type CashSessionStatus = (typeof CASH_SESSION_STATUSES)[number];

export {
  calculateSaleTotals,
  type CalculatedSaleLine,
  type SaleCalculationResult,
  type SaleLineCalculationInput,
  type TaxMode,
} from './domain/calculator';

export {
  capturePaymentSchema,
  captureSalePayment,
  closeCashSession,
  closeCashSessionSchema,
  createSale,
  createSaleSchema,
  openCashSession,
  openCashSessionSchema,
  refundSale,
  refundSaleSchema,
  type CapturePaymentInput,
  type CloseCashSessionInput,
  type CreateSaleInput,
  type OpenCashSessionInput,
  type PosCommandMeta,
  type RefundSaleInput,
} from './application/pos-service';

export {
  assertGiftCardRedeemable,
  selectBestPromotion,
  type PromotionCandidate,
  type SelectedPromotionOutcome,
} from './domain/commercial';

export {
  cancelClientMembership,
  consumeClientMembershipCredit,
  createClientMembership,
  createClientMembershipSchema,
  createPromotion,
  createPromotionSchema,
  evaluatePromotions,
  evaluatePromotionsSchema,
  issueGiftCard,
  issueGiftCardSchema,
  redeemGiftCard,
  redeemGiftCardSchema,
  type CommercialAuditMeta,
} from './application/commercial-service';

export {
  buildCfdi40DraftXml,
  buildEscPosReceipt,
  formatMinorDecimal,
  type Cfdi40DraftInput,
  type EscPosReceiptInput,
  type EscPosReceiptOutput,
  type ReceiptLineItem,
} from './domain/receipts-and-fiscal';

export {
  generateSaleThermalReceipt,
  issueFiscalInvoiceSchema,
  issueSaleFiscalInvoice,
  type FiscalInvoiceResult,
} from './application/fiscal-service';

export { mvpCashOpenSchema, mvpCashCloseSchema, mvpCheckoutSchema } from './domain/mvp-cash';
export {
  openMvpCash,
  closeMvpCash,
  checkoutMvpAppointment,
  readMvpCash,
} from './application/mvp-cash-service';
export { createDepositSale, depositSaleSchema } from './application/deposit-pos-service';
