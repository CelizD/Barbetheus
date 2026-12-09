export type ConsentChannel = 'email' | 'whatsapp' | 'sms';

export type ConsentPurpose = 'transactional' | 'marketing';

export interface ConsentPreference {
  readonly channel: ConsentChannel;
  readonly purpose: ConsentPurpose;
  readonly granted: boolean;
  readonly updatedAtUtc: string;
}
