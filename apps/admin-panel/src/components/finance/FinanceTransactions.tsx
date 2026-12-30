'use client';

import type { FinanceJournalEntry } from '@tuljai/types';
import Link from 'next/link';
import { useCallback, useState } from 'react';

import { financeJournal, type FinanceFilters } from '../../api/finance-workspace-api';

import { financeEntryLabel } from './FinanceOverview';
import { FinKv, FinPanel, formatLabel } from './FinanceUi';
import styles from './FinanceWorkspace.module.css';
import {
  bookingHref,
  FinanceDialog,
  FinanceEmpty,
  FinanceExport,
  FinanceFilterForm,
  FinanceHeading,
  FinancePager,
  FinanceResult,
  FinanceStatus,
  financeTime,
  formatPaise,
  modeLabels,
  paiseAmount,
  useFinanceData,
} from './FinanceWorkspaceUi';

const kinds = [
  'ONLINE_RECEIPT',
  'OFFLINE_RECEIPT',
  'COMMISSION',
  'COMMISSION_REVERSAL',
  'COMMISSION_RECEIVED',
  'COMMISSION_OFFSET',
  'REFUND',
  'REVENUE_SETTLEMENT',
  'RECOVERY_DUE',
  'BOOKING_CANCELLED',
  'ADJUSTMENT_DEBIT',
  'ADJUSTMENT_CREDIT',
  'UNALLOCATED_OWNER_TRANSFER',
  'UNALLOCATED_COMMISSION_PAYMENT',
];
const headings = [
  'Date (IST)',
  'Transaction',
  'Booking ID',
  'Lodge',
  'Guest',
  'Payment mode',
  'Reference',
  'Amount (INR)',
  'Status',
  'Entry ID',
  'Source type',
  'Source ID',
  'Original entry',
];

export function FinanceTransactions() {
  const [filter, setFilter] = useState<FinanceFilters>({});
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<FinanceJournalEntry | null>(null);
  const fetchPage = useCallback(
    (position: number, limit: number) => financeJournal(filter, position, limit),
    [filter],
  );
  const load = useCallback(() => fetchPage(page, 20), [fetchPage, page]);
  const { data, error, reload } = useFinanceData(load);
  return (
    <div className="fin-stack">
      <FinanceHeading>
        Trace posted receipts, commission, refunds, payouts and adjustments.
      </FinanceHeading>
      <FinPanel
        title="Transaction diary"
        sub="Dates reflect when each entry posted (IST)."
        action={
          <FinanceExport
            filename="tuljai-transaction-diary.csv"
            fetchPage={fetchPage}
            headings={headings}
            cells={(entry) => [
              financeTime(entry.occurredAt),
              financeEntryLabel(entry.kind),
              entry.bookingCode,
              entry.lodgeName,
              entry.guestName,
              entry.mode ? modeLabels[entry.mode] : null,
              entry.reference,
              paiseAmount(entry.amountPaise),
              formatLabel(entry.status),
              entry.id,
              entry.sourceType,
              entry.sourceId,
              entry.originalEntryId,
            ]}
          />
        }
      >
        <FinanceFilterForm
          searchLabel="Booking, lodge, guest or reference"
          onApply={(next) => {
            setFilter(next);
            setPage(1);
          }}
          statuses={['POSTED', 'REVIEW_REQUIRED', 'CANCELLED']}
          statusLabel="Transaction status"
          kinds={Object.fromEntries(kinds.map((kind) => [kind, financeEntryLabel(kind)]))}
        />
        <FinanceResult error={error} loading={!data} retry={reload}>
          {data?.items.length ? (
            <div
              className={`fin-scroll ${styles.scroll}`}
              tabIndex={0}
              role="region"
              aria-label="Scrollable transaction table"
            >
              <table className="fin-table">
                <thead>
                  <tr>
                    {headings.slice(0, 9).map((label) => (
                      <th key={label} scope="col">
                        {label}
                      </th>
                    ))}
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((entry) => (
                    <tr key={`${entry.kind}:${entry.id}`}>
                      <td>{financeTime(entry.occurredAt)}</td>
                      <td>
                        <strong>{financeEntryLabel(entry.kind)}</strong>
                      </td>
                      <td>
                        {entry.bookingId ? (
                          <Link className="fin-link" href={bookingHref(entry.bookingId)}>
                            {entry.bookingCode}
                          </Link>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>{entry.lodgeName}</td>
                      <td>{entry.guestName ?? '—'}</td>
                      <td>{entry.mode ? modeLabels[entry.mode] : '—'}</td>
                      <td>{entry.reference ?? '—'}</td>
                      <td>
                        <strong>{formatPaise(entry.amountPaise)}</strong>
                      </td>
                      <td>
                        <FinanceStatus status={entry.status} />
                      </td>
                      <td>
                        <button
                          className="fin-btn fin-btn-soft"
                          type="button"
                          onClick={() => setSelected(entry)}
                        >
                          View Details
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <FinanceEmpty>No transactions match these filters.</FinanceEmpty>
          )}
          {data ? <FinancePager page={page} totalItems={data.totalItems} onPage={setPage} /> : null}
        </FinanceResult>
      </FinPanel>
      {selected ? (
        <FinanceDialog title={financeEntryLabel(selected.kind)} onClose={() => setSelected(null)}>
          <FinKv
            rows={[
              { label: 'Posted at', value: financeTime(selected.occurredAt) },
              { label: 'Amount', value: formatPaise(selected.amountPaise) },
              { label: 'Lodge', value: selected.lodgeName },
              { label: 'Reference', value: selected.reference ?? 'Unavailable' },
              { label: 'Entry ID', value: selected.id },
              { label: 'Source type', value: formatLabel(selected.sourceType) },
              { label: 'Source ID', value: selected.sourceId },
              { label: 'Original entry ID', value: selected.originalEntryId ?? '—' },
            ]}
          />
          {selected.bookingId ? (
            <div className="fin-actions">
              <Link className="fin-btn fin-btn-soft" href={bookingHref(selected.bookingId)}>
                View Booking Details
              </Link>
            </div>
          ) : null}
        </FinanceDialog>
      ) : null}
    </div>
  );
}
