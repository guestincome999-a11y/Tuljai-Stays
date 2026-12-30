import type { LodgeFinancialPage } from './lodge-financials';
import type { RevenueSettlementDestination } from './settlement-account';

export interface FinanceBooking {
  id: string;
  bookingCode: string;
  guestName: string;
  createdAt: string;
  paymentStatus: string;
  status: string;
  amount: string;
  revenue: string;
  /** Verified, eligible payment collections; never inferred from booking value. */
  receivedAmount?: string;
  payableAmount?: string;
  settledAmount?: string;
  settlementStatus?: string;
  commission: string;
  rate: string;
  thumbnail: string | null;
}
export interface OwnerFinancePage {
  commissionCheckoutAvailable?: boolean;
  commissionSettlements?: {
    id: string;
    amount: string;
    reference: string | null;
    paymentMethod: string;
    settledAt: string;
  }[];
  reconciliation?: LodgeFinancialPage['reconciliation'];
  lodgeName: string;
  days: { date: string; bookings: number; revenue: string; commission: string }[];
  bookings: FinanceBooking[];
  totalItems: number;
  dayTotalItems?: number;
  page: number;
  summary: {
    bookings: number;
    revenue: string;
    commission: string;
    onlineReceived: string;
    offlineReceived: string;
  };
  balance: {
    payable: string;
    pending?: string;
    collectionPeriod?: string;
    bookings: number;
    previousBalance: string;
    period: string;
    deducted: string;
    paid: string;
    lastPaymentAt: string | null;
    ownerReceived: string;
    ownerPayable: string;
    receivableBookings?: number;
  };
  payments: CommissionPaymentRecord[];
  paymentTotalItems: number;
  settlementHasMore?: boolean;
  settlements: (RevenueSettlementDestination & {
    id: string;
    amount: string;
    reference: string | null;
    settledAt: string;
    paymentMethod: string;
    commissionDeducted: string;
    notes: string | null;
  })[];
}

export type OwnerFinanceSummary = Pick<
  OwnerFinancePage,
  'lodgeName' | 'summary' | 'balance' | 'reconciliation'
> & {
  dashboard?: {
    todayRevenue: { online: string; atLodge: string; refunds: string; net: string };
    fullOnlineCommissionPending: string;
  };
};
export interface CommissionPaymentRecord {
  id: string;
  ownerId: string;
  ownerName: string;
  lodgeId: string;
  lodgeName: string;
  amountPaise: number;
  paymentType: 'FULL' | 'PARTIAL';
  outstandingBeforePaise: number | null;
  remainingAfterPaise: number | null;
  currentOutstandingPaise: number;
  currency: string;
  status: string;
  orderId: string | null;
  paymentId: string | null;
  method: string | null;
  verifiedAt: string | null;
  createdAt: string;
  settlementId: string | null;
  lastCheckedAt: string | null;
  webhookAt: string | null;
  keyId?: string;
}
export interface CommissionPaymentDetail extends CommissionPaymentRecord {
  bookings: {
    ledgerId: string;
    bookingId: string;
    bookingCode: string;
    amountPaise: number;
    dueBeforePaise: number;
    commissionPaise: number;
    totalPaidPaise: number;
    remainingPaise: number;
  }[];
}
export interface CommissionHistoryPage {
  items: CommissionPaymentRecord[];
  totalItems: number;
  page: number;
  summary: { receivedPaise: number; receivedCount: number; pending: string; owners: number };
}
export interface RevenueSettlementDetail extends RevenueSettlementDestination {
  id: string;
  amount: string;
  commissionDeducted: string;
  reference: string | null;
  settledAt: string;
  paymentMethod: string;
  notes: string | null;
  bookings: { bookingId: string; bookingCode: string; commission: string; amountPaise?: string }[];
  totalItems: number;
  page: number;
}
