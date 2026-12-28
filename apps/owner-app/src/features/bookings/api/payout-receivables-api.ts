import type { OwnerBookingSummary, PaginatedResponse } from '@tuljai/types';

import { apiClient } from '../../../api/client';

const collectibleStatuses = ['ACCEPTED', 'QR_GENERATED', 'CHECKED_IN', 'CHECKED_OUT', 'COMPLETED'];

export async function listPayoutReceivables(lodgeId: string, signal: AbortSignal) {
  const receivables = new Map<string, { booking: OwnerBookingSummary; balancePaise: number }>();
  let totalPages = 1;

  // The bookings API groups advances and full online payments under PREPAID.
  // Read every page before publishing a total for the selected lodge.
  for (let page = 1; page <= totalPages && !signal.aborted; page++) {
    const result = await apiClient.get<PaginatedResponse<OwnerBookingSummary>>('/owner/bookings', {
      params: { lodgeId, limit: 100, page, payment: 'PREPAID' },
      signal,
    });
    totalPages = result.totalPages;
    for (const booking of result.items) {
      const balancePaise = Math.round(Number(booking.balanceAmount ?? 0) * 100);
      if (
        booking.paymentSnapshot?.mode === 'PARTIAL' &&
        (booking.paymentStatus === 'ADVANCE_PAID' || booking.paymentStatus === 'FULLY_PAID') &&
        collectibleStatuses.includes(booking.status) &&
        Number.isSafeInteger(balancePaise) &&
        balancePaise > 0
      ) {
        receivables.set(booking.id, { booking, balancePaise });
      } else {
        receivables.delete(booking.id);
      }
    }
  }

  const items = Array.from(receivables.values());
  return { items, totalPaise: items.reduce((sum, item) => sum + item.balancePaise, 0) };
}
