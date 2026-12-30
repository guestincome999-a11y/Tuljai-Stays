'use client';

import type { AdminFinanceBooking } from '@tuljai/types';
import Link from 'next/link';
import { useCallback, useState } from 'react';

import {
  financeBooking,
  financeBookings,
  type FinanceFilters,
} from '../../api/finance-workspace-api';
import { useAdminAuth } from '../../auth/AdminAuthProvider';
import { hasPermission } from '../../permissions/permissions';

import { financeEntryLabel } from './FinanceOverview';
import { FinKv, FinPanel, formatLabel, formatMoney } from './FinanceUi';
import styles from './FinanceWorkspace.module.css';
import {
  bookingHref,
  FinanceEmpty,
  FinanceExport,
  FinanceFilterForm,
  FinanceHeading,
  FinancePager,
  FinanceResult,
  FinanceStatus,
  financeDate,
  financeRoot,
  financeTime,
  formatPaise,
  modeLabels,
  paymentStatuses,
  useFinanceData,
} from './FinanceWorkspaceUi';
import { FinancialAdjustmentForm } from './FinancialAdjustmentForm';

const common = ['Booking ID', 'Lodge', 'Guest', 'Payment mode'];
const revenueColumns = [
  ...common,
  'Original booking total',
  'Collected',
  'Refunded',
  'Lodge booking revenue',
  'TJS cancellation revenue',
  'Due at lodge',
  'Commission',
  'Owner payable',
  'Payment status',
  'Settlement status',
];
const commissionColumns = [
  ...common,
  'Commission basis',
  'Rule at booking',
  'Calculated',
  'Reversed',
  'Earned',
  'Deducted',
  'Advance set-off',
  'Collected separately',
  'Pending',
];
const payoutColumns = [...common, 'Before commission', 'Owner payable', 'Settlement status'];
const bookingRule = (row: AdminFinanceBooking) => {
  if (row.commissionType === 'FIXED_PER_BOOKING' && row.commissionFixed !== null)
    return `${formatMoney(row.commissionFixed)} fixed`;
  if (row.commissionRate !== null) return `${row.commissionRate}%`;
  return 'No posted rule';
};
const money = (value: string | null | undefined) => (value == null ? '—' : formatMoney(value));

export function FinanceBookings({
  initial = {},
  variant = 'revenue',
}: {
  initial?: FinanceFilters;
  variant?: 'revenue' | 'commission' | 'payout';
}) {
  const [filter, setFilter] = useState(initial);
  const [page, setPage] = useState(1);
  const fetchPage = useCallback(
    (p: number, limit: number) => financeBookings(filter, p, limit),
    [filter],
  );
  const load = useCallback(() => fetchPage(page, 20), [fetchPage, page]);
  const { data, error, reload } = useFinanceData(load);
  const columns =
    variant === 'commission'
      ? commissionColumns
      : variant === 'payout'
        ? payoutColumns
        : revenueColumns;
  function exportCells(row: AdminFinanceBooking) {
    const shared = [row.bookingCode, row.lodgeName, row.guestName, modeLabels[row.paymentMode]];
    if (variant === 'commission')
      return [
        ...shared,
        row.commissionBase,
        bookingRule(row),
        row.commission,
        row.reversals,
        row.commissionEarned,
        row.commissionOffset,
        row.commissionSetOff,
        row.commissionPaidSeparately,
        row.pending,
      ];
    if (variant === 'payout')
      return [...shared, row.ownerBeforeCommission, row.payable, formatLabel(row.settlementStatus)];
    return [
      ...shared,
      row.totalAmount,
      row.totalCollected,
      row.refunds,
      row.eligibleGenerated,
      row.cancellationRevenue,
      row.remainingAtLodge,
      row.commissionEarned,
      row.payable,
      formatLabel(row.paymentStatus),
      formatLabel(row.settlementStatus),
    ];
  }
  return (
    <FinPanel
      title={
        variant === 'commission'
          ? 'Booking commission ledger'
          : variant === 'payout'
            ? 'Bookings with an owner balance'
            : 'Booking revenue records'
      }
      sub="Booking dates are shown in IST."
      action={
        <FinanceExport
          filename={`tuljai-${variant}-bookings.csv`}
          fetchPage={fetchPage}
          headings={[...columns, 'Booking status']}
          cells={(row) => [...exportCells(row), formatLabel(row.status)]}
        />
      }
    >
      <FinanceFilterForm
        initial={initial}
        statuses={paymentStatuses}
        booking={variant === 'revenue'}
        settlement={variant === 'revenue'}
        onApply={(next) => {
          setFilter(next);
          setPage(1);
        }}
      />
      <FinanceResult error={error} loading={!data} retry={reload}>
        {!data?.items.length ? (
          <FinanceEmpty>No bookings match these filters.</FinanceEmpty>
        ) : (
          <div
            className={`fin-scroll ${styles.scroll}`}
            tabIndex={0}
            role="region"
            aria-label="Scrollable booking finance table"
          >
            <table className="fin-table">
              <thead>
                <tr>
                  {columns.map((column) => (
                    <th key={column} scope="col">
                      {column}
                    </th>
                  ))}
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((row) => (
                  <tr key={row.bookingId}>
                    <td>
                      <strong>{row.bookingCode}</strong>
                      <span className="fin-cell-sub">{financeDate(row.createdAt)}</span>
                      <FinanceStatus status={row.status} />
                    </td>
                    <td>{row.lodgeName}</td>
                    <td>{row.guestName}</td>
                    <td>{modeLabels[row.paymentMode]}</td>
                    {variant === 'commission' ? (
                      <>
                        <td>{money(row.commissionBase)}</td>
                        <td>{bookingRule(row)}</td>
                        <td>{money(row.commission)}</td>
                        <td>{money(row.reversals)}</td>
                        <td>
                          <strong>{money(row.commissionEarned)}</strong>
                        </td>
                        <td>{money(row.commissionOffset)}</td>
                        <td>{money(row.commissionSetOff)}</td>
                        <td>{money(row.commissionPaidSeparately)}</td>
                        <td>{money(row.pending)}</td>
                      </>
                    ) : variant === 'payout' ? (
                      <>
                        <td>{money(row.ownerBeforeCommission)}</td>
                        <td>
                          <strong>{money(row.payable)}</strong>
                        </td>
                        <td>
                          <FinanceStatus status={row.settlementStatus} />
                        </td>
                      </>
                    ) : (
                      <>
                        <td>
                          <strong>{money(row.totalAmount)}</strong>
                        </td>
                        <td>{money(row.totalCollected)}</td>
                        <td>{money(row.refunds)}</td>
                        <td>{money(row.eligibleGenerated)}</td>
                        <td>{money(row.cancellationRevenue)}</td>
                        <td>{money(row.remainingAtLodge)}</td>
                        <td>{money(row.commissionEarned)}</td>
                        <td>{money(row.payable)}</td>
                        <td>
                          <FinanceStatus status={row.paymentStatus} />
                        </td>
                        <td>
                          <FinanceStatus status={row.settlementStatus} />
                        </td>
                      </>
                    )}
                    <td>
                      <Link
                        className="fin-btn fin-btn-soft"
                        href={bookingHref(row.bookingId)}
                        aria-label={`View Details for ${row.bookingCode}`}
                      >
                        View Details
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data ? <FinancePager page={page} totalItems={data.totalItems} onPage={setPage} /> : null}
      </FinanceResult>
    </FinPanel>
  );
}

export function FinanceBookingDetails({ bookingId }: { bookingId: string }) {
  const auth = useAdminAuth();
  const canManage = hasPermission(auth.permissions, 'finance.manage');
  const load = useCallback(() => financeBooking(bookingId), [bookingId]);
  const { data, error, reload } = useFinanceData(load);
  return (
    <div className="fin-stack">
      <FinanceHeading
        actions={
          <Link className="fin-btn fin-btn-outline" href={`${financeRoot}/bookings`}>
            Back to Bookings Revenue
          </Link>
        }
      >
        {data
          ? `${data.bookingCode} · ${data.lodgeName} · ${data.guestName}`
          : 'Booking financial details'}
      </FinanceHeading>
      <FinanceResult error={error} loading={!data} retry={reload}>
        {data ? (
          <>
            <FinPanel
              title="Booking and payments"
              action={
                <Link className="fin-btn fin-btn-soft" href={`/admin/bookings/${bookingId}`}>
                  Open Booking
                </Link>
              }
            >
              <FinKv
                twoColumns
                rows={[
                  { label: 'Booking ID', value: data.bookingCode },
                  { label: 'Payment mode', value: modeLabels[data.paymentMode] },
                  { label: 'Booking amount', value: money(data.totalAmount) },
                  { label: 'Payment status', value: <FinanceStatus status={data.paymentStatus} /> },
                  { label: 'Booking status', value: <FinanceStatus status={data.status} /> },
                  { label: 'Lodge booking revenue', value: money(data.eligibleGenerated) },
                  {
                    label: 'Tuljai Stays cancellation revenue',
                    value: money(data.cancellationRevenue),
                  },
                  { label: 'Collected from pilgrim', value: money(data.totalCollected) },
                  { label: 'Remaining payable at lodge', value: money(data.remainingAtLodge) },
                  { label: 'Collected online', value: money(data.onlineCollected) },
                  { label: 'Collected at lodge', value: money(data.lodgeCollected) },
                  { label: 'Processed refunds', value: money(data.refunds) },
                  { label: 'Net collected after refunds', value: money(data.received) },
                ]}
              />
            </FinPanel>
            <div className={styles.chartRow}>
              <FinPanel
                title="Commission calculation"
                sub="The rule and calculation base stored for this booking."
              >
                <FinKv
                  rows={[
                    { label: 'Commission base', value: money(data.commissionBase) },
                    { label: 'Applied rule', value: bookingRule(data) },
                    { label: 'Calculated', value: money(data.commission) },
                    { label: 'Reversed', value: money(data.reversals) },
                    { label: 'Earned after reversals', value: money(data.commissionEarned) },
                    { label: 'Deducted from payout', value: money(data.commissionOffset) },
                    { label: 'Advance applied to commission', value: money(data.commissionSetOff) },
                    { label: 'Collected separately', value: money(data.commissionPaidSeparately) },
                    { label: 'Pending collection', value: money(data.pending) },
                  ]}
                />
              </FinPanel>
              <FinPanel title="Owner settlement">
                <FinKv
                  rows={[
                    {
                      label: 'Balance before commission',
                      value: money(data.ownerBeforeCommission),
                    },
                    { label: 'Already paid to owner', value: money(data.settled) },
                    { label: 'Remaining owner balance', value: money(data.payable) },
                    { label: 'Held for review', value: money(data.held) },
                    { label: 'Net debit adjustments', value: money(data.adjustments) },
                    {
                      label: 'Settlement status',
                      value: <FinanceStatus status={data.settlementStatus} />,
                    },
                  ]}
                />
              </FinPanel>
            </div>
            <FinPanel title="Transaction references">
              {data.payments.length ||
              data.refundRecords.length ||
              data.settlementReferences.length ? (
                <ul className={styles.compactList}>
                  {data.payments.map((row) => (
                    <li key={row.id}>
                      <div>
                        <strong>
                          {formatLabel(row.method)} · {formatLabel(row.status)}
                        </strong>
                        <small>
                          {row.reference ?? row.orderId ?? row.id} · {financeTime(row.date)}
                        </small>
                      </div>
                      <strong>{money(row.amount)}</strong>
                    </li>
                  ))}
                  {data.refundRecords.map((row) => (
                    <li key={row.id}>
                      <div>
                        <Link
                          className="fin-link"
                          href={`${financeRoot}/refunds?refundId=${row.id}`}
                        >
                          Refund {row.reference}
                        </Link>
                        <small>
                          {formatLabel(row.status)} · {financeTime(row.date)}
                        </small>
                      </div>
                      <strong>
                        {row.amountPaise === null ? 'Under review' : formatPaise(row.amountPaise)}
                      </strong>
                    </li>
                  ))}
                  {data.settlementReferences.map((row) => (
                    <li key={row.id}>
                      <div>
                        <strong>Owner settlement</strong>
                        <small>
                          {row.reference ?? row.id} · {financeTime(row.settledAt)}
                        </small>
                      </div>
                      <strong>{formatPaise(row.amountPaise)}</strong>
                    </li>
                  ))}
                </ul>
              ) : (
                <FinanceEmpty>No payment or transfer references have been recorded.</FinanceEmpty>
              )}
            </FinPanel>
            <FinPanel title="Status and financial timeline">
              <ol className={styles.timeline}>
                {[
                  {
                    id: 'created',
                    date: data.createdAt,
                    title: 'Booking created',
                    detail: data.bookingCode,
                  },
                  ...data.timeline.map((row) => ({
                    id: row.id,
                    date: row.date,
                    title: formatLabel(row.action),
                    detail: `${row.from ? `${formatLabel(row.from)} → ` : ''}${formatLabel(row.to)}`,
                  })),
                  ...data.entries.map((row) => ({
                    id: row.id,
                    date: row.occurredAt,
                    title: `${financeEntryLabel(row.kind)} · ${formatPaise(row.amountPaise)}`,
                    detail: `Entry ${row.id} · ${formatLabel(row.sourceType)} ${row.sourceId}${row.originalEntryId ? ` · Original entry ${row.originalEntryId}` : ''}`,
                  })),
                ]
                  .sort((first, second) => Date.parse(first.date) - Date.parse(second.date))
                  .map((row) => (
                    <li key={row.id}>
                      <strong>{row.title}</strong>
                      <small>{financeTime(row.date)}</small>
                      <small>{row.detail}</small>
                    </li>
                  ))}
              </ol>
              {canManage && data.entries.length ? (
                <FinancialAdjustmentForm booking={data} onSaved={reload} />
              ) : null}
            </FinPanel>
          </>
        ) : null}
      </FinanceResult>
    </div>
  );
}
