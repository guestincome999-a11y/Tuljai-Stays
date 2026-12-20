export type BookingPaymentMode = 'ONLINE' | 'PAY_AT_LODGE' | 'PARTIAL';

export interface PaymentConfiguration {
  fullOnlineEnabled: boolean;
  payAtLodgeEnabled: boolean;
  partialBookingEnabled: boolean;
  partialBookingAdvanceAmount: number;
  partialBookingNonRefundable: true;
  paymentPolicyText: string;
  paymentPolicyVersion: number;
  configurationVersion: number;
  updatedAt: string;
  updatedBy: string | null;
}

/** Immutable terms agreed for this transaction; monetary values are INR. */
export interface BookingPaymentSnapshot {
  mode: BookingPaymentMode;
  configuration: PaymentConfiguration;
  totalAmount: number;
  onlineAmount: number;
  lodgeAmount: number;
  policyAcceptedAt?: string;
  policyAcceptedBy?: string;
}
