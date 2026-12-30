'use client';

import Link from 'next/link';
import { useCallback, useState } from 'react';

import { listLodgeCommissionOverview } from '../../api/admin-bi-api';
import { listSettlementHistory } from '../../api/finance-admin-api';
import { financeSummary } from '../../api/finance-workspace-api';

import { CommissionPaymentHistory } from './CommissionPaymentHistory';
import { FinanceBookings } from './FinanceBookings';
import { FinPanel, formatLabel, formatMoney } from './FinanceUi';
import styles from './FinanceWorkspace.module.css';
import {
  FinanceEmpty,
  FinanceFilterForm,
  FinanceHeading,
  FinanceMetric,
  FinancePager,
  FinanceResult,
  FinanceStatus,
  financeRoot,
  financeTime,
  useFinanceData,
} from './FinanceWorkspaceUi';

const root = `${financeRoot}/commission`;

export function FinanceCommission() {
  const { data, error, reload } = useFinanceData(financeSummary);
  return (
    <div className="fin-stack">
      <FinanceHeading>
        Review commission earned from bookings and how it was collected.
      </FinanceHeading>
      <FinanceResult error={error} retry={reload}>
        <section className={styles.metrics} aria-label="All-time commission totals">
          <FinanceMetric
            icon="percent"
            label="Total Commission Earned"
            amount={data?.summary.commission}
            description="Calculated commission after reversals."
          />
          <FinanceMetric
            icon="receipt"
            label="Deducted from Settlements"
            amount={data?.summary.commissionOffset}
            description={
              data
                ? `Applied against owner payouts. Advance set-off: ${formatMoney(data.summary.commissionSetOff)}.`
                : 'Applied against owner payouts.'
            }
          />
          <FinanceMetric
            icon="clock"
            label="Pending Collection"
            amount={data?.summary.pending}
            description="Outstanding booking commission."
          />
          <FinanceMetric
            icon="check"
            label="Already Collected"
            amount={data?.summary.commissionCollectedSeparately}
            description="Verified commission payments received from lodges."
          />
        </section>
      </FinanceResult>
      <FinanceBookings variant="commission" />
    </div>
  );
}

export function FinanceCommissionAccounts() {
  const { data, error, reload } = useFinanceData(listLodgeCommissionOverview);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const rows = data?.filter((row) => row.lodgeName.toLowerCase().includes(search.toLowerCase()));
  return (
    <FinPanel
      title="Lodge commission accounts"
      sub="Open an account to manage its rule and record commission payments."
    >
      <FinanceFilterForm
        dates={false}
        modes={false}
        searchLabel="Lodge name"
        onApply={(filters) => {
          setSearch(filters.search ?? '');
          setPage(1);
        }}
      />
      <FinanceResult error={error} retry={reload} loading={!data}>
        {rows?.length ? (
          <div
            className={`fin-scroll ${styles.scroll}`}
            tabIndex={0}
            role="region"
            aria-label="Scrollable commission accounts table"
          >
            <table className="fin-table">
              <thead>
                <tr>
                  {['Lodge', 'Commission rule', 'Earned', 'Outstanding', 'Collected', 'Action'].map(
                    (heading) => (
                      <th key={heading} scope="col">
                        {heading}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.slice((page - 1) * 20, page * 20).map((row) => (
                  <tr key={row.lodgeId}>
                    <td>
                      <strong>{row.lodgeName}</strong>
                    </td>
                    <td>
                      {!row.commissionEnabled
                        ? 'Disabled'
                        : row.commissionType === 'FIXED_PER_BOOKING'
                          ? `${formatMoney(row.commissionFixedAmount)} fixed`
                          : `${row.commissionRatePercent}%`}
                    </td>
                    <td>{formatMoney(row.receivable)}</td>
                    <td>
                      <strong>{formatMoney(row.outstanding)}</strong>
                    </td>
                    <td>{formatMoney(row.settled)}</td>
                    <td>
                      <Link
                        className="fin-btn fin-btn-soft"
                        href={`${root}/accounts/${row.lodgeId}`}
                      >
                        View Details
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <FinanceEmpty>No lodges match this search.</FinanceEmpty>
        )}
        {rows ? <FinancePager page={page} totalItems={rows.length} onPage={setPage} /> : null}
      </FinanceResult>
    </FinPanel>
  );
}

export function FinanceCommissionPayments() {
  const { data, error, reload } = useFinanceData(listLodgeCommissionOverview);
  return (
    <FinanceResult error={error} retry={reload} loading={!data}>
      {data ? <CommissionPaymentHistory lodges={data} /> : null}
    </FinanceResult>
  );
}

export function FinanceCommissionReceipts() {
  const [page, setPage] = useState(1);
  const load = useCallback(() => listSettlementHistory(page), [page]);
  const { data, error, reload } = useFinanceData(load);
  return (
    <FinPanel
      title="Commission settlement receipts"
      sub="Recorded lodge payments and commission offsets."
    >
      <FinanceResult error={error} retry={reload} loading={!data}>
        {data?.items.length ? (
          <div
            className={`fin-scroll ${styles.scroll}`}
            tabIndex={0}
            role="region"
            aria-label="Scrollable commission receipts table"
          >
            <table className="fin-table">
              <thead>
                <tr>
                  {['Date', 'Lodge', 'Method', 'Reference', 'Recorded by', 'Status', 'Amount'].map(
                    (heading) => (
                      <th key={heading} scope="col">
                        {heading}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {data.items.map((row) => (
                  <tr key={row.id}>
                    <td>{financeTime(row.settledAt)}</td>
                    <td>
                      <Link className="fin-link" href={`${root}/accounts/${row.lodgeId}`}>
                        {row.lodgeName}
                      </Link>
                    </td>
                    <td>{formatLabel(row.paymentMethod)}</td>
                    <td>{row.reference ?? '—'}</td>
                    <td>{row.settledByName ?? '—'}</td>
                    <td>
                      <FinanceStatus status="SETTLED" />
                    </td>
                    <td>
                      <strong>{formatMoney(row.amount)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <FinanceEmpty>No commission settlement receipts are recorded.</FinanceEmpty>
        )}
        {data ? (
          <FinancePager
            page={page}
            totalItems={data.totalItems}
            limit={data.pageSize}
            onPage={setPage}
          />
        ) : null}
      </FinanceResult>
    </FinPanel>
  );
}
