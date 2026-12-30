'use client';

import type { FinancePage, OwnerPayoutAccount, OwnerPayoutRecord } from '@tuljai/types';
import Link from 'next/link';
import { useCallback, useState } from 'react';

import {
  completedOwnerPayouts,
  payoutDetail,
  pendingOwnerPayouts,
} from '../../api/finance-workspace-api';
import { useAdminAuth } from '../../auth/AdminAuthProvider';
import { hasPermission } from '../../permissions/permissions';

import { FinBanners, FinKv, FinPanel, formatLabel, formatMoney } from './FinanceUi';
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
  financeRoot,
  financeTime,
  formatPaise,
  useFinanceData,
} from './FinanceWorkspaceUi';
import { RecordOwnerSettlementDialog } from './RevenueSettlementPanel';

function PayoutHistoryDetail({ record, close }: { record: OwnerPayoutRecord; close: () => void }) {
  const [page, setPage] = useState(1);
  const load = useCallback(
    () => payoutDetail(record.lodgeId, record.id, page),
    [record.lodgeId, record.id, page],
  );
  const { data, error, reload } = useFinanceData(load);
  return (
    <FinanceDialog title="Settlement details" onClose={close}>
      <div className="fin-stack">
        <FinKv
          rows={[
            { label: 'Lodge', value: record.lodgeName },
            { label: 'Amount', value: formatMoney(record.amount) },
            { label: 'Status', value: <FinanceStatus status={record.status} /> },
            {
              label: 'Commission deducted in this settlement',
              value: formatMoney(record.commissionDeducted),
            },
            { label: 'Transfer reference', value: record.reference ?? 'Unavailable' },
            { label: 'Recorded on', value: financeTime(record.settledAt) },
            { label: 'Recorded by', value: record.recordedBy ?? 'Unavailable' },
            { label: 'Record ID', value: record.id },
            ...(record.notes ? [{ label: 'Notes', value: record.notes }] : []),
          ]}
        />
        <FinKv
          rows={[
            { label: 'Payment method', value: formatLabel(record.paymentMethod) },
            {
              label: record.paymentMethod === 'UPI' ? 'UPI ID' : 'Bank account',
              value:
                record.maskedUpiId ??
                ([record.bankName, record.accountLast4 ? `•••• ${record.accountLast4}` : null]
                  .filter(Boolean)
                  .join(' ') ||
                  'Unavailable in this record'),
            },
            ...(record.providerPayoutId
              ? [{ label: 'Provider reference', value: record.providerPayoutId }]
              : []),
          ]}
        />
        <FinPanel title="Booking allocations">
          <FinanceResult error={error} loading={!data} retry={reload}>
            {data?.bookings.length ? (
              <ul className={styles.compactList}>
                {data.bookings.map((row) => (
                  <li key={row.bookingId}>
                    <div>
                      <Link className="fin-link" href={bookingHref(row.bookingId)}>
                        {row.bookingCode}
                      </Link>
                      <small>Commission deducted {formatMoney(row.commission)}</small>
                    </div>
                    <strong>
                      {row.amountPaise === undefined
                        ? 'Allocation unavailable'
                        : formatPaise(row.amountPaise)}
                    </strong>
                  </li>
                ))}
              </ul>
            ) : (
              <FinanceEmpty>No booking allocations are recorded for this transfer.</FinanceEmpty>
            )}
            {data ? (
              <FinancePager page={page} totalItems={data.totalItems} onPage={setPage} />
            ) : null}
          </FinanceResult>
        </FinPanel>
      </div>
    </FinanceDialog>
  );
}

export function FinanceOwnerSettlements() {
  const auth = useAdminAuth();
  const canManage = hasPermission(auth.permissions, 'finance.manage');
  const [tab, setTab] = useState<'pending' | 'completed'>('pending');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [account, setAccount] = useState<OwnerPayoutAccount | null>(null);
  const [record, setRecord] = useState<OwnerPayoutRecord | null>(null);
  const [message, setMessage] = useState('');
  const isPending = tab === 'pending';
  const pending = useCallback(
    (position: number, limit: number) => pendingOwnerPayouts(search, position, limit),
    [search],
  );
  const completed = useCallback(
    (position: number, limit: number) => completedOwnerPayouts(search, position, limit),
    [search],
  );
  const load = useCallback(
    (): Promise<FinancePage<OwnerPayoutAccount | OwnerPayoutRecord>> =>
      isPending ? pending(page, 20) : completed(page, 20),
    [completed, isPending, page, pending],
  );
  const { data, error, reload } = useFinanceData(load);

  return (
    <div className="fin-stack">
      <FinanceHeading>Review lodge balances and record completed payouts.</FinanceHeading>
      <FinBanners message={message} />
      <nav className={styles.tabs} aria-label="Settlement status">
        <button
          type="button"
          aria-pressed={isPending}
          onClick={() => {
            setTab('pending');
            setPage(1);
          }}
        >
          Pending
        </button>
        <button
          type="button"
          aria-pressed={!isPending}
          onClick={() => {
            setTab('completed');
            setPage(1);
          }}
        >
          Completed & History
        </button>
      </nav>
      <FinPanel
        title={isPending ? 'Amounts payable' : 'Settlement history'}
        sub={
          isPending
            ? 'Outstanding balances before and after commission applied to owner payouts.'
            : undefined
        }
        action={
          isPending ? (
            <FinanceExport
              filename="tuljai-pending-owner-settlements.csv"
              fetchPage={pending}
              headings={['Lodge', 'Owner', 'Before commission', 'Commission to deduct', 'Payable']}
              cells={(row) => [
                row.lodgeName,
                row.ownerName,
                row.beforeCommission,
                row.commissionApplied,
                row.payable,
              ]}
            />
          ) : (
            <FinanceExport
              filename="tuljai-completed-owner-settlements.csv"
              fetchPage={completed}
              headings={[
                'Lodge',
                'Owner',
                'Record ID',
                'Transfer reference',
                'Date (IST)',
                'Method',
                'Commission deducted',
                'Amount',
                'Status',
              ]}
              cells={(row) => [
                row.lodgeName,
                row.ownerName,
                row.id,
                row.reference,
                financeTime(row.settledAt),
                formatLabel(row.paymentMethod),
                row.commissionDeducted,
                row.amount,
                formatLabel(row.status),
              ]}
            />
          )
        }
      >
        <FinanceFilterForm
          searchLabel={isPending ? 'Lodge or owner name' : 'Lodge, owner or transfer reference'}
          dates={false}
          modes={false}
          onApply={(filters) => {
            setSearch(filters.search ?? '');
            setPage(1);
          }}
        />
        <FinanceResult error={error} loading={!data} retry={reload}>
          {data?.items.length ? (
            <div
              className={`fin-scroll ${styles.scroll}`}
              tabIndex={0}
              role="region"
              aria-label="Scrollable owner settlements table"
            >
              <table className={`fin-table ${styles.settlementTable}`}>
                <thead>
                  <tr>
                    {(isPending
                      ? [
                          'Lodge / owner',
                          'Before commission',
                          'Commission to deduct',
                          'Payable',
                          'Action',
                        ]
                      : [
                          'Lodge / owner',
                          'Transfer reference',
                          'Recorded on',
                          'Amount',
                          'Status',
                          'Action',
                        ]
                    ).map((name) => (
                      <th key={name} scope="col">
                        {name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((row) =>
                    'payable' in row ? (
                      <tr key={row.lodgeId}>
                        <td>
                          <strong>{row.lodgeName}</strong>
                          <span className="fin-cell-sub">
                            {row.ownerName ?? 'Owner assignment unavailable'}
                          </span>
                          <span className={styles.mobileBreakdown}>
                            Before commission {formatMoney(row.beforeCommission)}
                          </span>
                          <span className={styles.mobileBreakdown}>
                            Commission to deduct {formatMoney(row.commissionApplied)}
                          </span>
                        </td>
                        <td>{formatMoney(row.beforeCommission)}</td>
                        <td>{formatMoney(row.commissionApplied)}</td>
                        <td>
                          <strong>{formatMoney(row.payable)}</strong>
                        </td>
                        <td>
                          <div className="fin-actions">
                            <Link
                              className="fin-btn fin-btn-soft"
                              href={`${financeRoot}/bookings?lodgeId=${row.lodgeId}&view=payout`}
                            >
                              View Details
                            </Link>
                            {canManage ? (
                              <button
                                className="fin-btn"
                                type="button"
                                onClick={() => setAccount(row)}
                              >
                                Record Settlement
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ) : (
                      <tr key={row.id}>
                        <td>
                          <strong>{row.lodgeName}</strong>
                          <span className="fin-cell-sub">{row.ownerName ?? '—'}</span>
                          <span className={styles.mobileBreakdown}>
                            {financeTime(row.settledAt)}
                          </span>
                          {row.reference ? (
                            <span className={styles.mobileBreakdown}>{row.reference}</span>
                          ) : null}
                          <span className={styles.mobileBreakdown}>
                            <FinanceStatus status={row.status} />
                          </span>
                        </td>
                        <td>{row.reference ?? '—'}</td>
                        <td>{financeTime(row.settledAt)}</td>
                        <td>
                          <strong>{formatMoney(row.amount)}</strong>
                        </td>
                        <td>
                          <FinanceStatus status={row.status} />
                        </td>
                        <td>
                          <button
                            className="fin-btn fin-btn-soft"
                            type="button"
                            onClick={() => setRecord(row)}
                          >
                            View Details
                          </button>
                        </td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <FinanceEmpty>
              {search
                ? 'No settlements match this search.'
                : isPending
                  ? 'No lodges have an outstanding payout.'
                  : 'No owner payouts have been recorded.'}
            </FinanceEmpty>
          )}
          {data ? <FinancePager page={page} totalItems={data.totalItems} onPage={setPage} /> : null}
        </FinanceResult>
      </FinPanel>
      {account ? (
        <RecordOwnerSettlementDialog
          lodgeId={account.lodgeId}
          onClose={() => setAccount(null)}
          onRecorded={() => {
            setAccount(null);
            setMessage('Settlement recorded.');
            setPage(1);
            reload();
          }}
        />
      ) : null}
      {record ? <PayoutHistoryDetail record={record} close={() => setRecord(null)} /> : null}
    </div>
  );
}
