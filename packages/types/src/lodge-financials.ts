/** Decimal strings are calculated by PostgreSQL from integer paise, never summed in clients. */
export interface LodgeFinancialSummary {
  commissionCalculated: string;
  averageBookingValue: string;
  adjustments: string;
  onlineReceived: string;
  offlineReceived: string;
  eligibleOnlineReceived: string;
  eligibleOfflineReceived: string;
  gross: string;
  generated: string;
  commission: string;
  deducted: string;
  commissionOffset: string;
  commissionSetOff: string;
  commissionCollectedSeparately: string;
  pending: string;
  refunds: string;
  settled: string;
  payable: string;
  recovery: string;
  bookings: number;
  receivableBookings: number;
}

export interface LodgeFinancialBooking {
  received: string;
  eligibleReceived: string;
  eligibleGenerated: string;
  settlementStatus:
    'RECOVERY_REQUIRED' | 'PARTIALLY_SETTLED' | 'SETTLED' | 'UNSETTLED' | 'HELD_FOR_REVIEW' | 'NOT_PAYABLE';
  adjustments: string;
  generated: string;
  held: string;
  commissionPaidSeparately: string;
  guestName: string;
  bookingId: string;
  bookingCode: string;
  lodgeId: string;
  lodgeName: string;
  ownerIds: string[];
  createdAt: string;
  checkInDate: string;
  checkOutDate: string;
  paymentStatus: string;
  status: string;
  gross: string;
  commissionType: string | null;
  commissionRate: string | null;
  commissionFixed: string | null;
  commission: string;
  deducted: string;
  pending: string;
  refunds: string;
  reversals: string;
  settled: string;
  payable: string;
  settlementReferences: {
    id: string;
    reference: string | null;
    amountPaise: string;
    settledAt: string;
  }[];
  entries: {
    id: string;
    kind: string;
    amountPaise: string;
    sourceType: string;
    sourceId: string;
    originalEntryId: string | null;
    occurredAt: string;
  }[];
}

export interface LodgeFinancialPage {
  cancellationRevenue?: string;
  analytics: {
    daily: { date: string; revenue: string }[];
    lodges: {
      lodgeId: string;
      lodgeName: string;
      bookings: number;
      revenue: string;
      commission: string;
      score: string;
    }[];
    today: string;
    yesterday: string;
    week: string;
    month: string;
  };
  summary: LodgeFinancialSummary;
  items: LodgeFinancialBooking[];
  page: number;
  totalItems: number;
  period: string;
  reconciliation: {
    status: 'VERIFIED' | 'REVIEW_REQUIRED';
    issues: { code: string; count: number }[];
  };
}
export interface ProtectedAvailabilityBooking {
  id: string;
  bookingCode: string;
  roomId: string | null;
  roomTypeId: string;
  checkInDate: string;
  checkOutDate: string;
  status: string;
  source: 'TULJAI_STAYS';
  readOnly: true;
}
