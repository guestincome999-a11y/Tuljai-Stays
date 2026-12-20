export interface PaymentMonitoring {
  totals: {
    fullOnlineCollections: string;
    partialAdvancesReceived: string;
    pendingAtLodges: string;
    payAtLodgeBookingValue: string;
    fullyPaidBookings: number;
    partiallyPaidBookings: number;
    nonRefundableAdvancesRetained: string;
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
    allocationStatus: string | null;
  }>;
  page: number;
  totalItems: number;
}
