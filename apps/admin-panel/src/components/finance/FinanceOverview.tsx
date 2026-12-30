'use client';

import type { FinanceJournalEntry, FinanceTrend } from '@tuljai/types';
import Link from 'next/link';
import { useCallback, useState } from 'react';

import {
  financeJournal,
  financePayoutTotal,
  financeSummary,
  financeTrend,
  pendingOwnerPayouts,
} from '../../api/finance-workspace-api';
import { listRefunds } from '../../api/refunds-api';

import { FinPanel, FinPill, formatMoney } from './FinanceUi';
import styles from './FinanceWorkspace.module.css';
import {
  bookingHref,
  downloadCsv,
  FinanceEmpty,
  FinanceHeading,
  FinanceMetric,
  FinanceResult,
  financeDate,
  financeRoot,
  formatPaise,
  modeLabels,
  paiseAmount,
  useFinanceData,
} from './FinanceWorkspaceUi';
import { refundStatusLabel, refundStatusTone } from './RefundRecords';

const recentJournal = () => financeJournal({}, 1, 6);
const recentPayouts = () => pendingOwnerPayouts('', 1, 4);
const recentRefunds = () => listRefunds(1);
const sectionLink = (section: string, text: string) => (
  <Link className="fin-link" href={`${financeRoot}/${section}`}>
    {text} <span aria-hidden>→</span>
  </Link>
);

const entryLabels: Record<string, string> = {
  ONLINE_RECEIPT: 'Online receipt',
  OFFLINE_RECEIPT: 'Lodge receipt',
  REFUND: 'Refund paid',
  REVENUE_SETTLEMENT: 'Owner settlement',
  COMMISSION: 'Commission earned',
  COMMISSION_REVERSAL: 'Commission reversed',
  COMMISSION_RECEIVED: 'Commission received',
  COMMISSION_OFFSET: 'Commission deducted',
  BOOKING_CANCELLED: 'Booking cancelled',
  RECOVERY_DUE: 'Recovery due',
  ADJUSTMENT_DEBIT: 'Payable adjustment debit',
  ADJUSTMENT_CREDIT: 'Payable adjustment credit',
  UNALLOCATED_OWNER_TRANSFER: 'Unallocated owner transfer',
  UNALLOCATED_COMMISSION_PAYMENT: 'Unallocated commission payment',
};

export const financeEntryLabel = (kind: string) => entryLabels[kind] ?? kind;

function lastDays(days: number) {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const end = new Date(`${today}T00:00:00Z`);
  return Array.from({ length: days }, (_, i) =>
    new Date(end.getTime() - (days - i - 1) * 86400000).toISOString().slice(0, 10),
  );
}

function RevenueChart({ dates, trend }: { dates: string[]; trend: FinanceTrend }) {
  const values = new Map(trend.daily.map(({ date, revenue }) => [date, revenue]));
  const peak = Math.max(...trend.daily.map((point) => Number(point.revenue)), 0);
  if (!peak) return <FinanceEmpty>No eligible booking revenue in this date range.</FinanceEmpty>;
  const axisMoney = new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    notation: 'compact',
    maximumFractionDigits: 2,
  });
  return (
    <figure className={styles.chart} aria-label="Daily eligible booking revenue">
      <div className={styles.chartPlot}>
        <div className={styles.chartAxis} aria-hidden>
          <span>{axisMoney.format(peak)}</span>
          <span>{axisMoney.format(peak / 2)}</span>
          <span>{axisMoney.format(0)}</span>
        </div>
        <div>
          <div className={styles.chartBars} aria-hidden>
            {dates.map((date) => {
              const amount = Number(values.get(date) ?? '0');
              return (
                <i
                  key={date}
                  title={`${financeDate(date)} · ${formatMoney(amount)}`}
                  style={{ height: `${(amount / peak) * 100}%` }}
                />
              );
            })}
          </div>
          <div className={styles.chartDates}>
            <span>{financeDate(dates[0]!)}</span>
            <span>{financeDate(dates.at(-1)!)}</span>
          </div>
        </div>
      </div>
      <details className={styles.chartDetails}>
        <summary>Daily values</summary>
        <ul className={styles.compactList}>
          {dates.map((date) => (
            <li key={date}>
              <span>{financeDate(date)}</span>
              <strong>{formatMoney(values.get(date) ?? '0')}</strong>
            </li>
          ))}
        </ul>
      </details>
    </figure>
  );
}

function RecentTransaction({ entry }: { entry: FinanceJournalEntry }) {
  const name = financeEntryLabel(entry.kind);
  return (
    <li>
      <div>
        {entry.bookingId ? (
          <Link className="fin-link" href={bookingHref(entry.bookingId)}>
            {name}
          </Link>
        ) : (
          <span>{name}</span>
        )}
        <small>
          {entry.bookingCode ? `${entry.bookingCode} · ` : ''}
          {entry.lodgeName} · {financeDate(entry.occurredAt)}
        </small>
      </div>
      <strong>{formatPaise(entry.amountPaise)}</strong>
    </li>
  );
}

export function FinanceOverview() {
  const [days, setDays] = useState(14);
  const dates = lastDays(days);
  const from = dates[0]!;
  const to = dates.at(-1)!;
  const loadTrend = useCallback(() => financeTrend(from, to), [from, to]);
  const summary = useFinanceData(financeSummary);
  const payable = useFinanceData(financePayoutTotal);
  const journal = useFinanceData(recentJournal);
  const owners = useFinanceData(recentPayouts);
  const refunds = useFinanceData(recentRefunds);
  const trend = useFinanceData(loadTrend);
  const pending = refunds.data?.summary.reduce(
    (amount, row) =>
      ['PENDING', 'INITIATED'].includes(row.status) ? amount + BigInt(row.amountPaise) : amount,
    0n,
  );
  const pendingAmount = pending === undefined ? undefined : paiseAmount(pending.toString());
  const totals = summary.data?.summary;
  const cancellationRevenue = summary.data?.cancellationRevenue;

  return (
    <div className="fin-stack">
      <FinanceHeading
        actions={
          <>
            <Link className="fin-btn fin-btn-text" href="/admin/payment-settings">
              Payment Settings
            </Link>
            <button
              className="fin-btn fin-btn-outline"
              type="button"
              disabled={!totals || !payable.data || pendingAmount === undefined || !trend.data}
              onClick={() => {
                if (!totals || !payable.data || pendingAmount === undefined || !trend.data) return;
                downloadCsv('tuljai-finance-overview.csv', [
                  ['Metric', 'INR', 'Period'],
                  ['Total booking revenue', totals.generated, 'All dates'],
                  ...(cancellationRevenue === undefined
                    ? []
                    : [['Tuljai Stays cancellation revenue', cancellationRevenue, 'All dates']]),
                  ['Total commission earned', totals.commission, 'All dates'],
                  ['Payable to lodge owners', payable.data.payable, 'All dates'],
                  ['Pending refunds with a calculated amount', pendingAmount, 'All dates'],
                  ['Booking date (IST)', 'Revenue (INR)'],
                  ...trend.data.daily.map((row) => [row.date, row.revenue]),
                ]);
              }}
            >
              Download Report
            </button>
          </>
        }
      >
        Track booking revenue, commission, owner payouts and refunds.
      </FinanceHeading>
      {summary.data?.reconciliation.status === 'REVIEW_REQUIRED' ? (
        <p className="error-banner" role="alert">
          The ledger has reconciliation issues. Balances may be provisional.{' '}
          {sectionLink('bookings', 'Review booking records')}
        </p>
      ) : null}
      <section className={styles.metrics} aria-label="All-time financial totals">
        <FinanceResult error={summary.error} retry={summary.reload}>
          <FinanceMetric
            label="Total Booking Revenue"
            amount={totals?.generated}
            description={
              cancellationRevenue === undefined
                ? 'Eligible lodge booking value.'
                : `Eligible lodge booking value. TJS cancellation revenue: ${formatMoney(cancellationRevenue)}.`
            }
            icon="chart"
            href={`${financeRoot}/bookings`}
            link="View bookings"
          />
        </FinanceResult>
        <FinanceResult error={summary.error} retry={summary.reload}>
          <FinanceMetric
            label="Total Commission Earned"
            amount={totals?.commission}
            description="Booking commission after reversals."
            icon="percent"
            href={`${financeRoot}/commission`}
            link="View commission"
          />
        </FinanceResult>
        <FinanceResult error={payable.error} retry={payable.reload}>
          <FinanceMetric
            label="Payable to Lodge Owners"
            amount={payable.data?.payable}
            description="Outstanding balances across lodges due a payout."
            icon="bank"
            href={`${financeRoot}/settlements`}
            link="View settlements"
          />
        </FinanceResult>
        <FinanceResult error={refunds.error} retry={refunds.reload}>
          <FinanceMetric
            label="Pending Refunds"
            amount={pendingAmount}
            description="Calculated refunds awaiting processing or confirmation."
            icon="clock"
            href={`${financeRoot}/refunds`}
            link="View refunds"
          />
        </FinanceResult>
      </section>

      <section className={styles.chartRow} aria-label="Revenue analysis">
        <FinPanel
          title="Revenue trend"
          sub="By booking date (IST)"
          action={
            <label className="fin-field">
              <select
                aria-label="Revenue date range"
                value={days}
                onChange={(event) => setDays(Number(event.target.value))}
              >
                <option value={7}>Last 7 days</option>
                <option value={14}>Last 14 days</option>
                <option value={30}>Last 30 days</option>
              </select>
            </label>
          }
        >
          <FinanceResult error={trend.error} loading={!trend.data} retry={trend.reload}>
            {trend.data ? <RevenueChart dates={dates} trend={trend.data} /> : null}
          </FinanceResult>
        </FinPanel>
        <FinPanel title="Payment modes" sub={`Eligible booking value · Last ${days} days`}>
          <FinanceResult error={trend.error} loading={!trend.data} retry={trend.reload}>
            <ul className={styles.modeList}>
              {Object.entries(modeLabels).map(([mode, label]) => {
                const row = trend.data?.modes.find((entry) => entry.mode === mode);
                return (
                  <li key={mode}>
                    <div>
                      {label}
                      <small>{row?.bookings ?? 0} bookings</small>
                    </div>
                    <strong>{formatMoney(row?.revenue ?? '0')}</strong>
                  </li>
                );
              })}
            </ul>
          </FinanceResult>
        </FinPanel>
      </section>
      <section className={styles.summaryRow} aria-label="Recent financial activity">
        <FinPanel title="Recent transactions" action={sectionLink('transactions', 'View diary')}>
          <FinanceResult error={journal.error} loading={!journal.data} retry={journal.reload}>
            {journal.data?.items.length ? (
              <ul className={styles.compactList}>
                {journal.data.items.map((entry) => (
                  <RecentTransaction key={`${entry.kind}:${entry.id}`} entry={entry} />
                ))}
              </ul>
            ) : (
              <FinanceEmpty>No transactions have been posted.</FinanceEmpty>
            )}
          </FinanceResult>
        </FinPanel>
        <FinPanel title="Pending owner settlements" action={sectionLink('settlements', 'View all')}>
          <FinanceResult error={owners.error} loading={!owners.data} retry={owners.reload}>
            {owners.data?.items.length ? (
              <ul className={styles.compactList}>
                {owners.data.items.map((row) => (
                  <li key={row.lodgeId}>
                    <div>
                      {row.lodgeName}
                      {row.ownerName ? <small>{row.ownerName}</small> : null}
                    </div>
                    <strong>{formatMoney(row.payable)}</strong>
                  </li>
                ))}
              </ul>
            ) : (
              <FinanceEmpty>No lodges have an outstanding payout.</FinanceEmpty>
            )}
          </FinanceResult>
        </FinPanel>
        <FinPanel title="Recent refunds" action={sectionLink('refunds', 'View all')}>
          <FinanceResult error={refunds.error} loading={!refunds.data} retry={refunds.reload}>
            {refunds.data?.items.length ? (
              <ul className={styles.compactList}>
                {refunds.data.items.slice(0, 3).map((row) => (
                  <li key={row.id}>
                    <div>
                      <Link className="fin-link" href={`${financeRoot}/refunds?refundId=${row.id}`}>
                        {row.bookingReference}
                      </Link>
                      <small>
                        {row.lodgeName} ·{' '}
                        {row.amountPaise === null
                          ? 'Amount under review'
                          : formatPaise(row.amountPaise)}
                      </small>
                    </div>
                    <FinPill tone={refundStatusTone(row.status)}>
                      {refundStatusLabel(row.status)}
                    </FinPill>
                  </li>
                ))}
              </ul>
            ) : (
              <FinanceEmpty>No refunds have been requested.</FinanceEmpty>
            )}
          </FinanceResult>
        </FinPanel>
      </section>
    </div>
  );
}
