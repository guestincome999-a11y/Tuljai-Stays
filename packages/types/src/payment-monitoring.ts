export interface PartialBookingFinance {
  commissionAmount: string;
  commissionSetOff: string;
  outstandingCommission: string;
  lodgeRevenueCollected: string;
  lodgeSettlementPayable: string;
  netLodgeEntitlement: string;
}

export interface PaymentMonitoring {
  totals: {
    fullOnlineCollections: string;
    partialAdvancesReceived: string;
    pendingAtLodges: string;
    payAtLodgeBookingValue: string;
    fullyPaidBookings: number;
    partiallyPaidBookings: number;
    nonRefundableAdvancesRetained: string;
    cancellationRevenue: string;
  };
  bookings: Array<{
    id: string;
    bookingCode: string;
    lodgeName: string;
    paymentMode: string;
    totalAmount: string;
    onlineReceived: string;
    remainingAtLodge: string;
    lodgeCollected: string;
    collectionTimestamp: string | null;
    collectionOwnerId: string | null;
    collectionOwnerName: string | null;
    status: string;
    paymentStatus: string;
    refundedAmount: string;
    refundStatus: string | null;
    retainedAdvance: string;
    cancellationRevenue: string;
    allocationStatus: string | null;
    partialFinance?: PartialBookingFinance | null;
    razorpayOrderId?: string | null;
    razorpayPaymentId?: string | null;
    reconciliationStatus?: string | null;
  }>;
  page: number;
  totalItems: number;
}
