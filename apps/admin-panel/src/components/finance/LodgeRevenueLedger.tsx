'use client';

import type { LodgeFinancialPage } from '@tuljai/types';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';

import { apiClient } from '../../api/client';
import { useSettlementRefresh } from '../../hooks/useSettlementRefresh';

import { FinKpi, FinPanel, formatMoney } from './FinanceUi';
import { FinancialAdjustmentForm } from './FinancialAdjustmentForm';

export function LodgeRevenueLedger({
  lodgeId,
  revision = 0,
  onChanged,
  initialExpanded = false,
  initialStartDate = '',
  initialEndDate = '',
  watchSettlements = false,
}: {
  lodgeId?: string;
  revision?: number;
  onChanged?: () => void;
  initialExpanded?: boolean;
  initialStartDate?: string;
  initialEndDate?: string;
  watchSettlements?: boolean;
}) {
  const router = useRouter();
  const [data, setData] = useState<LodgeFinancialPage | null>(null);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(initialExpanded);
  const [from, setFrom] = useState(initialStartDate);
  const [to, setTo] = useState(initialEndDate);
  const request = useRef(0);
  const load = useCallback(async () => {
    const current = ++request.current;
    setData(null);
    setError('');
    try {
      const next = await apiClient.get<LodgeFinancialPage>('/admin/finance/lodge-revenue', {
        params: {
          lodgeId,
          page,
          limit: 30,
          startDate: from || undefined,
          endDate: to || undefined,
        },
      });
      if (request.current === current) setData(next);
    } catch (problem) {
      if (request.current === current)
        setError(
          problem instanceof Error ? problem.message : 'Financial records could not be loaded.',
        );
    }
  }, [lodgeId, page, from, to]);
  useSettlementRefresh(load, watchSettlements);
  useEffect(() => {
    void load();
    return () => {
      request.current++;
    };
  }, [load, revision]);
  useEffect(() => {
    setPage(1);
  }, [lodgeId, from, to]);
  return (
    <div className="fin-stack">
      <div className="fin-form">
        <Link className="fin-btn fin-btn-soft" href="/admin/finance/trash">Trash</Link>
        <label className="fin-field">
          <span>Booking date from (IST)</span>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="fin-field">
          <span>Booking date to (IST)</span>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>
      {error ? (
        <p className="error-banner" role="alert">
          {error}{' '}
          <button className="fin-btn" onClick={() => void load()}>
            Retry
          </button>
        </p>
      ) : null}
      {data?.reconciliation.status === 'REVIEW_REQUIRED' ? (
        <div className="error-banner" role="alert">
          Financial reconciliation requires review. Displayed balances are provisional; settlement
          is blocked.
          <ul>
            {data.reconciliation.issues.map((issue) => (
              <li key={issue.code}>
                {issue.code.replaceAll('_', ' ')}: {issue.count}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <section
        className="fin-kpis"
        aria-label="Verified lodge financial totals"
        aria-busy={!data && !error}
      >
        <button
          type="button"
          onClick={() => {
            if (initialExpanded) {
              setOpen((value) => !value);
              return;
            }
            const params = new URLSearchParams();
            if (lodgeId) params.set('lodgeId', lodgeId);
            if (from) params.set('startDate', from);
            if (to) params.set('endDate', to);
            router.push(`/admin/revenue/bookings?${params.toString()}`);
          }}
          aria-expanded={open}
          style={{
            border: 0,
            padding: 0,
            textAlign: 'left',
            background: 'transparent',
            cursor: 'pointer',
            font: 'inherit',
          }}
        >
          <FinKpi
            icon="money"
            label="Revenue Payable to Lodge"
            value={data ? formatMoney(data.summary.gross) : '—'}
            meta={
              data
                ? `(${formatMoney(data.summary.payable)} after commission and settlements) · View bookings`
                : error
                  ? 'Unavailable'
                  : 'Loading verified ledger…'
            }
            tone="blue"
          />
        </button>
        <FinKpi
          icon="percent"
          label="Commission calculated"
          value={data ? formatMoney(data.summary.commissionCalculated) : '—'}
          meta={data?.period}
          tone="green"
        />
        <FinKpi
          icon="check"
          label="Commission Deducted"
          value={data ? formatMoney(data.summary.deducted) : '—'}
          meta="Verified deductions and receipts"
          tone="orange"
        />
        <FinKpi
          icon="clock"
          label="Commission Pending"
          value={data ? formatMoney(data.summary.pending) : '—'}
          meta={data?.period}
          tone="purple"
        />
      </section>
      {open ? (
        <FinPanel title="Booking financial breakdown" sub={data?.period ?? 'Loading ledger…'}>
          {data ? (
            <>
              <p>
                Revenue generated {formatMoney(data.summary.generated)} · Already settled{' '}
                {formatMoney(data.summary.settled)} · Remaining payable{' '}
                {formatMoney(data.summary.payable)} · Recovery {formatMoney(data.summary.recovery)}
              </p>
              <p>
                Verified online receipts − refunds − eligible commission + commission paid
                separately − settlements = remaining payable. Cancelled receipts are held for
                review.
              </p>
              {data.items.length ? (
                <div className="fin-scroll">
                  <table className="fin-table">
                    <thead>
                      <tr>
                        <th>Booking / lodge / owners</th>
                        <th>Dates / payment</th>
                        <th>Calculation</th>
                        <th>Settlement / source entries</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.items.map((booking) => (
                        <tr key={booking.bookingId}>
                          <td>
                            <Link href={`/admin/bookings/${booking.bookingId}`}>
                              {booking.bookingCode}
                            </Link>
                            <span className="fin-cell-sub">{booking.bookingId}</span>
                            <span className="fin-cell-sub">{booking.lodgeName}</span>
                            <span className="fin-cell-sub">
                              Owner IDs: {booking.ownerIds.join(', ') || 'No active assignment'}
                            </span>
                          </td>
                          <td>
                            Booked{' '}
                            {new Date(booking.createdAt).toLocaleString('en-IN', {
                              timeZone: 'Asia/Kolkata',
                            })}
                            <span className="fin-cell-sub">
                              {booking.checkInDate} → {booking.checkOutDate}
                            </span>
                            {booking.paymentStatus}
                            <span className="fin-cell-sub">{booking.status}</span>
                          </td>
                          <td>
                            Gross receipts {formatMoney(booking.gross)}
                            <span className="fin-cell-sub">
                              Rule:{' '}
                              {booking.commissionType === 'FIXED_PER_BOOKING'
                                ? formatMoney(booking.commissionFixed ?? '0') + ' fixed'
                                : `${booking.commissionRate ?? '0'}%`}
                            </span>
                            <span className="fin-cell-sub">
                              Commission calculated {formatMoney(booking.commission)} · reversed{' '}
                              {formatMoney(booking.reversals)}
                            </span>
                            <span className="fin-cell-sub">
                              Deducted / received {formatMoney(booking.deducted)} · pending{' '}
                              {formatMoney(booking.pending)}
                            </span>
                            <span className="fin-cell-sub">
                              Refunds {formatMoney(booking.refunds)} · settled{' '}
                              {formatMoney(booking.settled)}
                            </span>
                            <span className="fin-cell-sub">
                              Adjustments {formatMoney(booking.adjustments)} · held after
                              cancellation {formatMoney(booking.held)} · commission paid separately{' '}
                              {formatMoney(booking.commissionPaidSeparately)}
                            </span>
                            <strong>Remaining {formatMoney(booking.payable)}</strong>
                          </td>
                          <td>
                            <strong>{booking.settlementStatus.replaceAll('_', ' ')}</strong>
                            {booking.settlementReferences.length
                              ? booking.settlementReferences.map((s) => (
                                  <span className="fin-cell-sub" key={s.id}>
                                    Settlement {s.id} ·{' '}
                                    {s.reference ?? 'No transfer reference recorded'} ·{' '}
                                    {s.settledAt}
                                  </span>
                                ))
                              : 'Unsettled'}
                            <details>
                              <summary>Trace {booking.entries.length} ledger entries</summary>
                              {booking.entries.map((entry) => (
                                <p key={entry.id}>
                                  {entry.kind} · {entry.amountPaise} paise
                                  <br />
                                  Entry {entry.id}
                                  <br />
                                  {entry.sourceType}: {entry.sourceId}
                                  <br />
                                  Original entry: {entry.originalEntryId ?? 'Initial transaction'}
                                  <br />
                                  {entry.occurredAt}
                                </p>
                              ))}
                            </details>
                            <FinancialAdjustmentForm
                              booking={booking}
                              onSaved={() => {
                                void load();
                                onChanged?.();
                              }}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="fin-empty">No contributing financial records for this period.</p>
              )}
              <div className="fin-actions">
                <button
                  className="fin-btn"
                  disabled={page === 1}
                  onClick={() => setPage((p) => p - 1)}
                >
                  Previous
                </button>
                <span>
                  Page {data.page} · {data.totalItems} bookings
                </span>
                <button
                  className="fin-btn"
                  disabled={page * 30 >= data.totalItems}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </button>
              </div>
            </>
          ) : (
            <p role="status">
              {error ? 'Financial details unavailable.' : 'Loading financial details…'}
            </p>
          )}
        </FinPanel>
      ) : null}
    </div>
  );
}
