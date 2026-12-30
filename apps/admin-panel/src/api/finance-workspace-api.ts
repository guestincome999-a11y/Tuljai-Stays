import type {
  AdminFinanceBooking,
  AdminFinanceBookingDetail,
  FinanceJournalEntry,
  FinancePage,
  FinanceTrend,
  LodgeFinancialPage,
  OwnerPayoutAccount,
  OwnerPayoutRecord,
  RevenueSettlementDetail,
} from '@tuljai/types';

import { apiClient } from './client';

export interface FinanceFilters {
  search?: string;
  startDate?: string;
  endDate?: string;
  mode?: string;
  status?: string;
  bookingStatus?: string;
  kind?: string;
  settlementStatus?: string;
  lodgeId?: string;
  receivableOnly?: boolean;
}

const finance = '/admin/finance';
export const financeSummary = () =>
  apiClient.get<LodgeFinancialPage>(`${finance}/lodge-revenue`, { params: { limit: 1 } });
export const financeTrend = (startDate: string, endDate: string) =>
  apiClient.get<FinanceTrend>(`${finance}/trend`, { params: { startDate, endDate } });
export const financeBookings = (params: FinanceFilters = {}, page = 1, limit = 20) =>
  apiClient.get<FinancePage<AdminFinanceBooking>>(`${finance}/bookings`, {
    params: { ...params, page, limit },
  });
export const financeBooking = (id: string) =>
  apiClient.get<AdminFinanceBookingDetail>(`${finance}/bookings/${encodeURIComponent(id)}`);
export const financeJournal = (params: FinanceFilters = {}, page = 1, limit = 20) =>
  apiClient.get<FinancePage<FinanceJournalEntry>>(`${finance}/journal`, {
    params: { ...params, page, limit },
  });
export const financePayoutTotal = () =>
  apiClient.get<{ payable: string }>(`${finance}/owner-payouts/total`);
export const pendingOwnerPayouts = (search = '', page = 1, limit = 20) =>
  apiClient.get<FinancePage<OwnerPayoutAccount>>(`${finance}/owner-payouts`, {
    params: { search, page, limit },
  });
export const completedOwnerPayouts = (search = '', page = 1, limit = 20) =>
  apiClient.get<FinancePage<OwnerPayoutRecord>>(`${finance}/owner-payouts`, {
    params: { search, page, limit, tab: 'COMPLETED' },
  });
export const payoutDetail = (lodgeId: string, id: string, page = 1, limit = 20) =>
  apiClient.get<RevenueSettlementDetail>(`/owner/lodges/${lodgeId}/finance/settlements/${id}`, {
    params: { page, limit },
  });
