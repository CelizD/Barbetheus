export type ConsentChannel = 'email' | 'whatsapp' | 'sms';

export type ConsentPurpose = 'transactional' | 'marketing';

export interface ConsentPreference {
  readonly channel: ConsentChannel;
  readonly purpose: ConsentPurpose;
  readonly granted: boolean;
  readonly updatedAtUtc: string;
}

export {
  maskCustomerForRole,
  maskEmail,
  maskPhone,
  type RawCustomerRecord,
} from './domain/privacy';

export {
  anonymizeCustomer,
  applyLoyaltyPoints,
  applyLoyaltyPointsSchema,
  createCustomer,
  createCustomerSchema,
  exportCustomerData,
  searchCustomers,
  updateConsent,
  updateConsentSchema,
  type ApplyLoyaltyPointsInput,
  type CreateCustomerInput,
  type CrmAuditMeta,
  type CustomerExportBundle,
  type UpdateConsentInput,
} from './application/crm-service';

export { resolveBookingCustomer } from './application/booking-customer';

export {
  createMvpCustomerSchema,
  updateMvpCustomerSchema,
  mvpCustomerSearchSchema,
  mvpCustomerNoteSchema,
  mvpCustomerHistorySchema,
} from './domain/mvp-customer';
export {
  createMvpCustomer,
  updateMvpCustomer,
  searchMvpCustomers,
  readMvpCustomer,
  listMvpPreferredBarbers,
  addMvpCustomerNote,
} from './application/mvp-customer-service';

export {
  getRetentionDashboard,
  setRetentionSettings,
  setRetentionPreference,
  performRetentionAction,
} from './application/retention-service';
export {
  retentionQuerySchema,
  retentionSettingsSchema,
  retentionPreferenceSchema,
  retentionActionSchema,
} from './domain/retention';
