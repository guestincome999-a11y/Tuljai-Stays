import type { BookingStatus } from './booking';
import type { ISODateTime, UUID } from './common';
import type { LodgeFinancialPage } from './lodge-financials';
import type { RevenueSettlementDestination } from './settlement-account';

export type ReviewStatus = 'PENDING' | 'PUBLISHED' | 'HIDDEN' | 'REJECTED' | 'REPORTED';
export type ReviewReportReason = 'FAKE' | 'ABUSIVE' | 'MISLEADING' | 'SPAM' | 'OTHER';
export type ReviewReportStatus = 'PENDING' | 'REVIEWED' | 'DISMISSED' | 'ACTION_TAKEN';

export interface Review {
  lodgeName?: string;
  guestDisplayName?: string;
  cleanlinessRating: number | null;
  comment: string | null;
  createdAt: ISODateTime;
  id: UUID;
  isVerifiedStay: boolean;
  locationRating: number | null;
  lodgeId: UUID;
  ownerResponse: string | null;
  ownerResponseAt: ISODateTime | null;
  pilgrimUserId: UUID;
  rating: number;
  roomTypeId: UUID | null;
  serviceRating: number | null;
  status: ReviewStatus;
  title: string | null;
  valueRating: number | null;
}

export interface ReviewReport {
  createdAt: ISODateTime;
  description: string | null;
  id: UUID;
  reason: ReviewReportReason;
  reviewId: UUID;
  status: ReviewReportStatus;
}

/**
 * Headline KPIs for the admin dashboard. Revenue counts only money actually
 * collected (same rule as commission: fully paid, or pay-at-lodge once the guest
 * has checked in). Day-over-day figures compare bookings created today vs yesterday.
 */
export interface AdminDashboardKpis {
  activeStays: number;
  bookingsToday: number;
  bookingsYesterday: number;
  /** Pending bookings + lodges awaiting verification + photos awaiting approval. */
  pendingOwnerActions: number;
  revenueToday: string;
  revenueYesterday: string;
  totalBookings: number;
  totalRevenue: string;
}

/** One day of the dashboard Booking Overview chart (days are Asia/Kolkata calendar days). */
export interface AdminBookingTrendPoint {
  bookings: number;
  /** YYYY-MM-DD */
  date: string;
  /** Money actually collected on bookings created that day (same rule as KPI revenue). */
  revenue: string;
}

export type AdminDashboardPeriod = 'today' | 'week' | 'month';

/** Collected-money split for the selected period (Asia/Kolkata calendar days). */
export interface AdminRevenueSummary {
  bookingCount: number;
  /** Platform commission on the collected bookings. */
  commission: string;
  /** Collected through verified online (Razorpay) payments. */
  online: string;
  /** Collected at the lodge (pay-at-lodge bookings after check-in). */
  payAtLodge: string;
  period: AdminDashboardPeriod;
  total: string;
}

export type AdminPendingActionKind = 'BOOKING_APPROVAL' | 'LODGE_VERIFICATION' | 'PHOTO_APPROVAL';

export interface AdminPendingAction {
  createdAt: ISODateTime;
  href: string;
  id: string;
  kind: AdminPendingActionKind;
  subtitle: string;
  title: string;
}

export type AdminDashboardAlertSeverity = 'critical' | 'warning' | 'info';

export interface AdminDashboardAlert {
  detail: string;
  href: string;
  id: string;
  severity: AdminDashboardAlertSeverity;
  title: string;
}

export interface AdminTopLodge {
  bookings: number;
  lodgeId: UUID;
  name: string;
  revenue: string;
}

export interface AdminDashboardInsights {
  alerts: AdminDashboardAlert[];
  pendingActionTotal: number;
  pendingActions: AdminPendingAction[];
  revenueSummary: AdminRevenueSummary;
  topLodges: AdminTopLodge[];
}

export interface AdminSettlementRecent {
  amount: string;
  id: string;
  lodgeName: string;
  paymentMethod: string;
  reference: string | null;
  settledAt: ISODateTime;
}

/**
 * Commission settlement position from the existing lodge commission ledger
 * (commission lodges owe the platform). There is no payout schedule in the system,
 * so no "next settlement date" is reported.
 */
export interface AdminSettlementSummary {
  lastSettledAt: ISODateTime | null;
  lodgesAwaiting: number;
  outstandingTotal: string;
  recent: AdminSettlementRecent[];
  settledTotal: string;
  topOutstanding: Array<{ lodgeId: UUID; lodgeName: string; outstanding: string }>;
}

export interface AdminLodgeAvailabilityRow {
  lodgeId: UUID;
  name: string;
  /** Rooms not occupied or unavailable (available, reserved, awaiting approval, confirmed, cleaning). */
  remaining: number;
  occupied: number;
  total: number;
  /** Rooms under maintenance or blocked. */
  unavailable: number;
}

export interface AdminLodgeAvailability {
  lodgeCount: number;
  rows: AdminLodgeAvailabilityRow[];
  totals: { occupied: number; remaining: number; total: number; unavailable: number };
}

export interface AdminActivityItem {
  actorName: string | null;
  createdAt: ISODateTime;
  entityType: string;
  id: string;
  label: string;
}

export interface AdminDashboardOperations {
  activity: AdminActivityItem[];
  availability: AdminLodgeAvailability;
  settlements: AdminSettlementSummary;
}

export interface AdminDashboardSummary {
  acceptedBookings: number;
  availableRooms: number;
  cancelledBookings: number;
  checkedInBookings: number;
  checkedOutBookings: number;
  completedBookings: number;
  failedNotifications: number;
  liveOwnersOnline: number;
  occupiedRooms: number;
  pendingBookings: number;
  pendingLodgeApprovals: number;
  pendingPhotoApprovals: number;
  todayBookings: number;
  todayCheckIns: number;
  todayCheckOuts: number;
  totalBookings: number;
  totalCommissionEstimate: string;
  totalLodges: number;
  totalOwners: number;
  totalPilgrims: number;
  totalUsers: number;
  unreadSupportTickets: number;
  verifiedLodges: number;
}

export interface OwnerDashboardSummary {
  acceptedBookings: number;
  availableRooms: number;
  averageRating: number | null;
  checkedInGuests: number;
  /** Commission that remains unallocated in the immutable lodge settlement ledger. */
  commissionPayable: string;
  estimatedCommission: string;
  estimatedRevenue: string;
  lodgesManaged: number;
  occupiedRooms: number;
  pendingBookings: number;
  pendingPhotoApprovals: number;
  recentNotifications: unknown[];
  roomsUnderMaintenance: number;
  /** Eligible booking value from the same non-voided ledger rows as commission payable. */
  totalIncome: string;
  todayBookings: number;
  todayCheckOuts: number;
}

export interface PilgrimProfileSummary {
  cancelledBookings: number;
  completedBookings: number;
  reviewsSubmitted: number;
  unreadAnnouncements: number;
  unreadNotifications: number;
  upcomingBookings: number;
}

export interface BookingReportRow {
  roomTypeName?: string;
  paymentStatus?: string;
  paymentMode?: string | null;
  commissionRatePercent?: string | null;
  commissionType?: string | null;
  commissionFixedAmount?: string | null;
  lodgeName?: string;
  bookingCode: string;
  checkInDate: string;
  checkOutDate: string;
  commissionAmount: string | null;
  guestName: string;
  lodgeId: UUID;
  status: BookingStatus;
  totalAmount: string | null;
}

export interface BookingReportPdf {
  base64: string;
  filename: string;
  bookingCount: number;
}

export interface CommissionSummary {
  lodgeName?: string;
  bookingCount: number;
  commissionTotal: string;
  lodgeId: UUID | null;
}

export type LodgeCommissionType = 'PERCENTAGE' | 'FIXED_PER_BOOKING';
export type LodgeCommissionLedgerStatus = 'OUTSTANDING' | 'SETTLED' | 'VOIDED';

export interface LodgeCommissionSettingReport {
  commissionEnabled: boolean;
  commissionFixedAmount: string;
  commissionRatePercent: string;
  commissionType: LodgeCommissionType;
  effectiveFrom: ISODateTime;
}

export interface LodgeCommissionTransaction {
  allocatedAmount: string;
  baseAmount: string;
  bookingCode: string;
  bookingId: UUID;
  checkInDate: string;
  checkOutDate: string;
  commissionAmount: string;
  commissionFixedAmount: string;
  commissionRatePercent: string;
  commissionType: LodgeCommissionType;
  eligibleAt: ISODateTime;
  id: UUID;
  notes: string | null;
  outstandingAmount: string;
  settledAt: ISODateTime | null;
  status: LodgeCommissionLedgerStatus;
  voidedAt: ISODateTime | null;
}

export interface LodgeCommissionSettlement {
  amount: string;
  createdAt: ISODateTime;
  id: UUID;
  notes: string | null;
  paymentMethod: string;
  reference: string | null;
  settledAt: ISODateTime;
  settledByUserId: UUID | null;
}

export interface LodgeCommissionFinanceReport {
  reconciliation?: LodgeFinancialPage['reconciliation'];
  lodgeId: UUID;
  lodgeName: string;
  setting: LodgeCommissionSettingReport;
  summary: {
    bookingRevenue: string;
    commissionReceivable: string;
    outstanding: string;
    settled: string;
    voided: string;
    totalSettlements: string;
  };
  transactions: LodgeCommissionTransaction[];
  settlements: LodgeCommissionSettlement[];
  revenue?: LodgeRevenueSummary;
  revenueSettlements?: (LodgeCommissionSettlement & RevenueSettlementDestination)[];
}

export interface LodgeRevenueSummary {
  onlinePayments: string;
  commissionToDeduct: string;
  commissionDeducted: string;
  revenueSettled: string;
  balancePayable: string;
}

export interface LodgeCommissionOverviewRow {
  commissionEnabled: boolean;
  commissionFixedAmount: string;
  commissionRatePercent: string;
  commissionType: LodgeCommissionType;
  lodgeId: UUID;
  lodgeName: string;
  outstanding: string;
  receivable: string;
  settled: string;
}

export interface SystemSetting {
  createdAt?: string;
  description: string | null;
  isPublic: boolean;
  key: string;
  updatedAt?: string;
  value: unknown;
}

export interface FeatureFlag {
  createdAt?: string;
  description: string | null;
  enabled: boolean;
  key: string;
  rolloutPercentage: number | null;
  updatedAt?: string;
}

export interface NotificationMetrics {
  deliveredCount: number;
  failedCount: number;
  failureRate: number;
  invalidDeviceTokens: number;
  readCount: number;
  recentFailures: Array<{ failureReason: string | null; notificationId: UUID }>;
  sentCount: number;
  totalNotifications: number;
}

export interface PresenceSummary {
  onlineAdmins: number;
  onlineOwners: number;
  onlinePilgrims: number;
  totalOnline: number;
}
