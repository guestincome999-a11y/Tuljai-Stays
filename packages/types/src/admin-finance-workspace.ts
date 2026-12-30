import type { LodgeFinancialBooking } from './lodge-financials';
import type { BookingPaymentMode } from './payment-configuration';

import type { RevenueSettlementDestination } from './settlement-account';

export interface FinancePage<T> {
  items: T[];
  page: number;
  totalItems: number;
}

export interface OwnerPayoutAccount {
  lodgeId: string;
  lodgeName: string;
  ownerName: string | null;
  beforeCommission: string;
  commissionApplied: string;
  payable: string;
}

export interface OwnerPayoutRecord extends RevenueSettlementDestination {
  id: string;
  lodgeId: string;
  lodgeName: string;
  ownerName: string | null;
  amount: string;
  commissionDeducted: string;
  reference: string | null;
  settledAt: string;
  paymentMethod: string;
  notes: string | null;
  recordedBy: string | null;
}

export interface FinanceJournalEntry {
  id: string;
  bookingId: string | null;
  bookingCode: string | null;
  lodgeId: string;
  lodgeName: string;
  guestName: string | null;
  kind: string;
  status: 'POSTED' | 'REVIEW_REQUIRED' | 'CANCELLED';
  amountPaise: string;
  mode: BookingPaymentMode | null;
  reference: string | null;
  sourceId: string;
  sourceType: string;
  originalEntryId: string | null;
  occurredAt: string;
}

export interface AdminFinanceBooking extends LodgeFinancialBooking {
  paymentMode: BookingPaymentMode;
  onlineCollected: string;
  lodgeCollected: string;
  totalCollected: string;
  remainingAtLodge: string;
  cancellationRevenue: string;
  commissionOffset: string;
  commissionSetOff: string;
  commissionEarned: string;
  ownerBeforeCommission: string;
  commissionBase: string | null;
  totalAmount: string | null;
}

export interface AdminFinanceBookingDetail extends AdminFinanceBooking {
  timeline: { id: string; action: string; from: string | null; to: string; date: string }[];
  payments: {
    id: string;
    reference: string | null;
    orderId: string | null;
    date: string;
    method: string;
    status: string;
    amount: string;
  }[];
  refundRecords: {
    id: string;
    reference: string;
    status: string;
    amountPaise: number | null;
    date: string;
  }[];
}

export interface FinanceTrend {
  daily: { date: string; revenue: string }[];
  modes: { mode: BookingPaymentMode; bookings: number; revenue: string }[];
}
