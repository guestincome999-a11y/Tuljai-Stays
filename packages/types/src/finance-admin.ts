import type { BookingStatus } from './booking';
import type { ISODateTime, UUID } from './common';

export type PaymentCollectionStatus = 'PENDING' | 'PAID' | 'FAILED' | 'REFUNDED' | 'CANCELLED';
export type PaymentCollectionMethod = 'ONLINE' | 'PAY_AT_LODGE';

export interface AdminPaymentRow {
  bookingStatus?: BookingStatus;
  amount: string;
  bookingCode: string;
  bookingId: UUID;
  createdAt: ISODateTime;
  guestName: string;
  id: UUID;
  lodgeName: string;
  method: PaymentCollectionMethod;
  paidAt: ISODateTime | null;
  provider: string | null;
  providerOrderId: string | null;
  providerPaymentId: string | null;
  status: PaymentCollectionStatus;
}

export interface AdminPaymentStatusCount {
  amount: string;
  count: number;
  status: PaymentCollectionStatus;
}

/** Payment collections joined to their booking and lodge. Counts ignore the status filter. */
export interface AdminPaymentsPage {
  items: AdminPaymentRow[];
  page: number;
  pageSize: number;
  statusCounts: AdminPaymentStatusCount[];
  totalItems: number;
  totalPages: number;
}

export interface AdminSettlementHistoryRow {
  amount: string;
  id: UUID;
  lodgeId: UUID;
  lodgeName: string;
  notes: string | null;
  paymentMethod: string;
  reference: string | null;
  settledAt: ISODateTime;
  settledByName: string | null;
}

export interface AdminSettlementHistoryPage {
  items: AdminSettlementHistoryRow[];
  page: number;
  pageSize: number;
  settledTotal: string;
  totalItems: number;
  totalPages: number;
}

/* ------------------------------------------------------- payment attempts */

/**
 * One row per online checkout attempt by a pilgrim (paid, abandoned, failed or stuck).
 * NEEDS_REVIEW = gateway verification or paid booking allocation requires reconciliation.
 */
export type AdminPaymentAttemptStatus =
  | 'PENDING'
  | 'BANK_PENDING'
  | 'PAID'
  | 'FAILED'
  | 'EXPIRED'
  | 'NEEDS_REVIEW'
  | 'REFUNDED';

export interface AdminPaymentAttemptRow {
  amount: string;
  attempts: number;
  bankPendingUntil: ISODateTime | null;
  bookingCode: string | null;
  bookingId: UUID | null;
  checkInDate: string | null;
  checkOutDate: string | null;
  createdAt: ISODateTime;
  id: UUID;
  lastError: string | null;
  lodgeName: string | null;
  pilgrimName: string;
  pilgrimPhone: string | null;
  providerOrderId: string;
  providerPaymentId: string | null;
  referenceNumber: string;
  resolution: 'MANUAL_PAID' | 'MANUAL_FAILED' | 'BANK_PENDING' | null;
  resolutionReason: string | null;
  resolutionReference: string | null;
  resolvedAt: ISODateTime | null;
  resolvedByName: string | null;
  status: AdminPaymentAttemptStatus;
}

export interface AdminPaymentAttemptStatusCount {
  amount: string;
  count: number;
  status: AdminPaymentAttemptStatus;
}

export interface AdminPaymentAttemptsPage {
  items: AdminPaymentAttemptRow[];
  page: number;
  pageSize: number;
  statusCounts: AdminPaymentAttemptStatusCount[];
  totalItems: number;
  totalPages: number;
}

export interface AdminPaymentAttemptGatewayPayment {
  amount: string;
  id: string;
  method: string | null;
  status: string;
}

export interface AdminPaymentAttemptHistoryItem {
  action: string;
  actorName: string | null;
  createdAt: ISODateTime;
  detail: string | null;
}

export interface AdminPaymentAttemptDetail extends AdminPaymentAttemptRow {
  guest: {
    adults: number | null;
    children: number | null;
    email: string | null;
    name: string | null;
    phone: string | null;
  } | null;
  /** Live gateway payments for this order; null when the gateway could not be reached. */
  gatewayPayments: AdminPaymentAttemptGatewayPayment[] | null;
  history: AdminPaymentAttemptHistoryItem[];
  /** True when this attempt can still be marked paid / failed / kept pending. */
  canMarkFailed: boolean;
  canMarkPaid: boolean;
  canKeepPending: boolean;
}

export interface AdminPaymentAttemptActionResult {
  attempt: AdminPaymentAttemptDetail;
  /** For Mark Paid: whether a booking could be created from the saved guest details. */
  bookingCreated?: boolean;
  message: string;
}
