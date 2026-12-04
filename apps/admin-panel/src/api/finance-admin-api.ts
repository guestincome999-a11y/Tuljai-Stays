import type {
  AdminPaymentAttemptActionResult,
  AdminPaymentAttemptDetail,
  AdminPaymentAttemptsPage,
  AdminPaymentAttemptStatus,
  AdminPaymentsPage,
  AdminSettlementHistoryPage,
  PaymentCollectionMethod,
  PaymentCollectionStatus,
} from '@tuljai/types';

import { apiClient } from './client';

export async function listAdminPayments(input: {
  method?: PaymentCollectionMethod;
  page: number;
  search?: string;
  status?: PaymentCollectionStatus;
}): Promise<AdminPaymentsPage> {
  return apiClient.get<AdminPaymentsPage>('/admin/finance/payments', {
    params: {
      method: input.method,
      page: input.page,
      pageSize: 20,
      search: input.search || undefined,
      status: input.status,
    },
  });
}

export async function listSettlementHistory(page: number): Promise<AdminSettlementHistoryPage> {
  return apiClient.get<AdminSettlementHistoryPage>('/admin/finance/settlements/history', {
    params: { page, pageSize: 15 },
  });
}

export async function listPaymentAttempts(input: {
  page: number;
  search?: string;
  status?: AdminPaymentAttemptStatus;
}): Promise<AdminPaymentAttemptsPage> {
  return apiClient.get<AdminPaymentAttemptsPage>('/admin/finance/payment-attempts', {
    params: {
      page: input.page,
      pageSize: 20,
      search: input.search || undefined,
      status: input.status,
    },
  });
}

export async function getPaymentAttempt(id: string): Promise<AdminPaymentAttemptDetail> {
  return apiClient.get<AdminPaymentAttemptDetail>(`/admin/finance/payment-attempts/${id}`);
}

export async function markPaymentAttemptPaid(
  id: string,
  body: { notes?: string; reference: string },
): Promise<AdminPaymentAttemptActionResult> {
  return apiClient.post<AdminPaymentAttemptActionResult>(
    `/admin/finance/payment-attempts/${id}/mark-paid`,
    body,
  );
}

export async function markPaymentAttemptFailed(
  id: string,
  body: { reason: string },
): Promise<AdminPaymentAttemptActionResult> {
  return apiClient.post<AdminPaymentAttemptActionResult>(
    `/admin/finance/payment-attempts/${id}/mark-failed`,
    body,
  );
}

export async function keepPaymentAttemptPending(
  id: string,
  body: { hours?: number; note?: string },
): Promise<AdminPaymentAttemptActionResult> {
  return apiClient.post<AdminPaymentAttemptActionResult>(
    `/admin/finance/payment-attempts/${id}/keep-pending`,
    body,
  );
}
