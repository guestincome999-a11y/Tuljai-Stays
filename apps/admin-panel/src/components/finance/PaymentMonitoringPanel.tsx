'use client';

import type { PaymentMonitoring } from '@tuljai/types';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { apiClient } from '../../api/client';

const money = (value: string) =>
  Number(value).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
export function PaymentMonitoringPanel() {
  const [data, setData] = useState<PaymentMonitoring | null>(null);
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setError(null);
    setData(null);
    void apiClient
      .get<PaymentMonitoring>('/admin/finance/payment-monitoring', { params: { page, limit: 25 } })
      .then((result) => {
        if (active) setData(result);
      })
      .catch((cause: unknown) => {
        if (active)
          setError(cause instanceof Error ? cause.message : 'Payment monitoring unavailable.');
      });
    return () => {
      active = false;
    };
  }, [page, revision]);
  return (
    <section className="panel page-stack">
      <div className="section-header">
        <h3>Payment collections</h3>
        <button type="button" className="button" onClick={() => setRevision((value) => value + 1)}>
          Refresh
        </button>
      </div>
      {error ? <p role="alert">{error}</p> : null}
      {data ? (
        <>
          <div className="settings-grid">
            {(
              [
                ['Full Online Collections', money(data.totals.fullOnlineCollections)],
                ['Partial Booking Advances Received', money(data.totals.partialAdvancesReceived)],
                ['Amount Pending at Lodges', money(data.totals.pendingAtLodges)],
                ['Pay at Lodge Booking Value', money(data.totals.payAtLodgeBookingValue)],
                ['Fully Paid Bookings', data.totals.fullyPaidBookings],
                ['Partially Paid Bookings', data.totals.partiallyPaidBookings],
                [
                  'Non-Refundable Advances Retained',
                  money(data.totals.nonRefundableAdvancesRetained),
                ],
              ] as const
            ).map(([label, value]) => (
              <article className="settings-card" key={label}>
                <span>{label}</span>
                <strong>{value}</strong>
              </article>
            ))}
          </div>
          <p className="muted-copy">
            Collections show receipts. Booking value and unpaid lodge balances are shown separately.
            Cancelled advances remain held for allocation review in the existing finance ledger.
          </p>
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  {[
                    'Booking / Lodge',
                    'Mode / Status',
                    'Booking value',
                    'Online received',
                    'Remaining at lodge',
                    'Lodge collection',
                    'Commission / Settlement',
                    'Razorpay',
                    'Cancellation / Refund',
                  ].map((label) => (
                    <th key={label}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.bookings.map((booking) => (
                  <tr key={booking.id}>
                    <td>
                      <Link href={`/admin/bookings/${booking.id}`}>{booking.bookingCode}</Link>
                      <br />
                      {booking.lodgeName}
                    </td>
                    <td>
                      {booking.paymentMode}
                      <br />
                      {booking.paymentStatus}
                    </td>
                    <td>{money(booking.totalAmount)}</td>
                    <td>{money(booking.onlineReceived)}</td>
                    <td>{money(booking.remainingAtLodge)}</td>
                    <td>
                      {money(booking.lodgeCollected)}
                      <br />
                      {booking.collectionTimestamp
                        ? new Date(booking.collectionTimestamp).toLocaleString('en-IN')
                        : 'Pending'}
                      <br />
                      {booking.collectionOwnerName ?? booking.collectionOwnerId}
                    </td>
                    <td>
                      {booking.partialFinance ? (
                        <>
                          Commission {money(booking.partialFinance.commissionAmount)}
                          <br />
                          Set off {money(booking.partialFinance.commissionSetOff)}
                          <br />
                          Commission outstanding{' '}
                          {money(booking.partialFinance.outstandingCommission)}
                          <br />
                          Lodge settlement payable{' '}
                          {money(booking.partialFinance.lodgeSettlementPayable)}
                          <br />
                          Lodge revenue collected{' '}
                          {money(booking.partialFinance.lodgeRevenueCollected)}
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      {booking.reconciliationStatus ?? '—'}
                      {booking.razorpayOrderId ? (
                        <>
                          <br />
                          {booking.razorpayOrderId}
                        </>
                      ) : null}
                      {booking.razorpayPaymentId ? (
                        <>
                          <br />
                          {booking.razorpayPaymentId}
                        </>
                      ) : null}
                    </td>
                    <td>
                      {booking.status}
                      <br />
                      Refund: {money(booking.refundedAmount)} ({booking.refundStatus ?? 'None'})
                      {Number(booking.retainedAdvance) > 0 ? (
                        <p>
                          Retained: {money(booking.retainedAdvance)}
                          <br />
                          {booking.allocationStatus}
                        </p>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="quick-actions">
            <button
              type="button"
              disabled={page === 1}
              onClick={() => setPage((value) => value - 1)}
            >
              Previous
            </button>
            <span>
              Page {page} · {data.totalItems} bookings
            </span>
            <button
              type="button"
              disabled={page * 25 >= data.totalItems}
              onClick={() => setPage((value) => value + 1)}
            >
              Next
            </button>
          </div>
        </>
      ) : !error ? (
        <p>Loading payment collections…</p>
      ) : null}
    </section>
  );
}
