'use client';

import Link from 'next/link';

import { financeSummary } from '../../api/finance-workspace-api';

import { FinKv, FinPanel, formatMoney } from './FinanceUi';
import styles from './FinanceWorkspace.module.css';
import {
  FinanceEmpty,
  FinanceHeading,
  FinanceResult,
  financeRoot,
  useFinanceData,
} from './FinanceWorkspaceUi';

export function FinanceLodgeRevenue() {
  const { data, error, reload } = useFinanceData(financeSummary);
  return (
    <div className="fin-stack">
      <FinanceHeading
        actions={
          <Link className="fin-btn fin-btn-outline" href={`${financeRoot}/bookings`}>
            Back to Bookings Revenue
          </Link>
        }
      >
        Review booking revenue and commission totals by lodge.
      </FinanceHeading>
      <FinanceResult error={error} loading={!data} retry={reload}>
        {data ? (
          <>
            <FinPanel title="Booking revenue summary" sub="Booking dates in IST">
              <FinKv
                twoColumns
                rows={[
                  {
                    label: 'Average eligible booking value',
                    value: formatMoney(data.summary.averageBookingValue),
                  },
                  { label: 'Today', value: formatMoney(data.analytics.today) },
                  { label: 'Yesterday', value: formatMoney(data.analytics.yesterday) },
                  { label: 'Last 7 days', value: formatMoney(data.analytics.week) },
                  { label: 'This month', value: formatMoney(data.analytics.month) },
                ]}
              />
            </FinPanel>
            <FinPanel title="Lodge revenue" sub="Top 50 lodges by eligible booking revenue">
              {data.analytics.lodges.length ? (
                <div
                  className={`fin-scroll ${styles.scroll}`}
                  tabIndex={0}
                  role="region"
                  aria-label="Scrollable lodge revenue table"
                >
                  <table className="fin-table">
                    <thead>
                      <tr>
                        {['Lodge', 'Bookings', 'Revenue', 'Commission earned', 'Action'].map(
                          (name) => (
                            <th key={name} scope="col">
                              {name}
                            </th>
                          ),
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {data.analytics.lodges.map((row) => (
                        <tr key={row.lodgeId}>
                          <td>
                            <strong>{row.lodgeName}</strong>
                          </td>
                          <td>{row.bookings}</td>
                          <td>{formatMoney(row.revenue)}</td>
                          <td>{formatMoney(row.commission)}</td>
                          <td>
                            <Link
                              className="fin-btn fin-btn-soft"
                              href={`${financeRoot}/bookings?lodgeId=${row.lodgeId}`}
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
                <FinanceEmpty>No lodge revenue is available.</FinanceEmpty>
              )}
            </FinPanel>
          </>
        ) : null}
      </FinanceResult>
    </div>
  );
}
