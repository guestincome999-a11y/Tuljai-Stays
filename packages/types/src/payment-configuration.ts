export type BookingPaymentMode = 'ONLINE' | 'PAY_AT_LODGE' | 'PARTIAL';

export interface PaymentConfiguration {
  fullOnlineEnabled: boolean;
  payAtLodgeEnabled: boolean;
  partialBookingEnabled: boolean;
  partialCommissionSetOffEnabled?: boolean;
  partialBookingAdvanceAmount: number;
  partialBookingNonRefundable: true;
  paymentPolicyText: string;
  paymentPolicyVersion: number;
  configurationVersion: number;
  updatedAt: string;
  updatedBy: string | null;
}

/** Immutable terms for this transaction. Monetary values are INR. */
export interface BookingPaymentSnapshot {
  mode: BookingPaymentMode;
  configuration: PaymentConfiguration;
  totalAmount: number;
  onlineAmount: number;
  lodgeAmount: number;
  commissionSetOffEnabled?: boolean;
  policySource?: 'TERMS_AND_CONDITIONS';
  /** Only older clients collected an explicit checkbox response. */
  policyAcceptedAt?: string;
  policyAcceptedBy?: string;
}
