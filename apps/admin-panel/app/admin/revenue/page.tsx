'use client';

import type { LodgeCommissionFinanceReport, LodgeFinancialPage } from '@tuljai/types';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  createLodgeCommissionSettlement,
  getLodgeCommissionFinanceReport,
  listLodgeCommissionOverview,
  voidLodgeCommissionTransaction,
} from '../../../src/api/admin-bi-api';
import { apiClient } from '../../../src/api/client';
import { toCurrency } from '../../../src/business-intelligence/bi-utils';
import { FinanceStyles } from '../../../src/components/finance/FinanceStyles';
import {
  FinBanners,
  FinHeader,
  FinKpi,
  FinKv,
  FinPanel,
  formatMoney,
  LedgerTable,
  RuleSummary,
  SettlementForm,
  SettlementHistoryTable,
} from '../../../src/components/finance/FinanceUi';
import type { SettlementFormValues } from '../../../src/components/finance/FinanceUi';
import { LodgeRevenueLedger } from '../../../src/components/finance/LodgeRevenueLedger';
import { PaymentMonitoringPanel } from '../../../src/components/finance/PaymentMonitoringPanel';
import { RevenueSettlementPanel } from '../../../src/components/finance/RevenueSettlementPanel';
import { PermissionGate } from '../../../src/components/PermissionGate';
import { useSettlementRefresh } from '../../../src/hooks/useSettlementRefresh';

export default function AdminRevenuePage() {
  const [ledger, setLedger] = useState<LodgeFinancialPage | null>(null);
  const [lodgeNames, setLodgeNames] = useState<Map<string, string>>(new Map());
  const [selectedLodgeId, setSelectedLodgeId] = useState<string | null>(null);
  const [selectedReport, setSelectedReport] = useState<LodgeCommissionFinanceReport | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const reportRevision = useRef(0);
  const [financeRevision, setFinanceRevision] = useState(0);

  const load = useCallback(async () => {
    setFinanceRevision((value) => value + 1);
    setErrorMessage(null);
    try {
      setLedger(null);
      setLedger(
        await apiClient.get<LodgeFinancialPage>('/admin/finance/lodge-revenue', {
          params: { limit: 1 },
        }),
      );
    } catch {
      setErrorMessage('Revenue data could not be loaded.');
    }
    // Lodge names are a display nicety; the report still works with ids if this fails.
    try {
      const overview = await listLodgeCommissionOverview();
      setLodgeNames(new Map(overview.map((row) => [row.lodgeId, row.lodgeName])));
    } catch {
      setLodgeNames(new Map());
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const rankings = ledger?.analytics.lodges ?? [];
  const dailyRows = (ledger?.analytics.daily ?? []).map(
    (day) => [day.date, Number(day.revenue)] as const,
  );
  const maxDaily = Math.max(...dailyRows.map(([, value]) => value), 1);
  const lodgeLabel = (lodgeId: string) => lodgeNames.get(lodgeId) ?? lodgeId;

  const openReport = async (lodgeId: string) => {
    const revision = ++reportRevision.current;
    setSelectedLodgeId(lodgeId);
    setSelectedReport(null);
    setReportLoading(true);
    setActionMessage(null);
    try {
      const report = await getLodgeCommissionFinanceReport(lodgeId);
      if (revision === reportRevision.current) setSelectedReport(report);
    } catch {
      if (revision === reportRevision.current)
        setErrorMessage('The lodge finance report could not be loaded.');
    } finally {
      if (revision === reportRevision.current) setReportLoading(false);
    }
  };

  const refreshFinance = useCallback(() => {
    void load();
    if (!selectedLodgeId) return;
    const revision = ++reportRevision.current;
    void getLodgeCommissionFinanceReport(selectedLodgeId).then((report) => {
      if (revision === reportRevision.current) {
        setSelectedReport(report);
        setReportLoading(false);
      }
    }).catch(() => {
      if (revision === reportRevision.current) setReportLoading(false);
    });
  }, [load, selectedLodgeId]);
  useSettlementRefresh(refreshFinance);

  const submitSettlement = async (values: SettlementFormValues): Promise<boolean> => {
    if (!selectedLodgeId) return false;
    setErrorMessage(null);
    setActionMessage(null);
    try {
      const updated = await createLodgeCommissionSettlement(selectedLodgeId, values);
      setSelectedReport((current) => (current?.lodgeId === updated.lodgeId ? updated : current));
      setActionMessage('Settlement recorded and matching commission transactions were updated.');
      await load();
      return true;
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Settlement could not be recorded.');
      return false;
    }
  };

  const voidTransaction = async (ledgerId: string) => {
    if (!window.confirm('Void this outstanding commission transaction? This cannot be undone.'))
      return;
    try {
      await voidLodgeCommissionTransaction(ledgerId);
      if (selectedLodgeId)
        setSelectedReport(await getLodgeCommissionFinanceReport(selectedLodgeId));
      setActionMessage('Commission transaction marked as voided.');
      await load();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Transaction could not be voided.');
    }
  };

  return (
    <PermissionGate permission="finance.view">
      <div className="fin-stack">
        <FinanceStyles />
        <PaymentMonitoringPanel />
        <FinHeader
          actions={
            <button className="fin-btn fin-btn-soft" onClick={() => void load()} type="button">
              Refresh
            </button>
          }
          description="Verified lodge revenue, commission, and settlements with booking-level ledger records."
          eyebrow="Revenue Intelligence"
          title="Revenue dashboard"
        />
        <FinBanners error={errorMessage} message={actionMessage} />

        <LodgeRevenueLedger
          revision={financeRevision}
          onChanged={() => {
            void load();
            if (selectedLodgeId) void openReport(selectedLodgeId);
          }}
        />

        <section className="fin-split">
          <FinPanel sub="Most recent days in the report" title="Daily revenue">
            {!ledger ? (
              <p role="status">
                {errorMessage
                  ? 'Revenue unavailable. Refresh to retry.'
                  : 'Loading verified revenue…'}
              </p>
            ) : dailyRows.length === 0 ? (
              <p className="fin-empty">No revenue recorded yet.</p>
            ) : (
              <div className="fin-bars">
                {dailyRows.map(([date, value]) => (
                  <div className="fin-bar-row" key={date}>
                    <span>{date}</span>
                    <div className="fin-bar-track">
                      <i style={{ width: `${Math.min((value / maxDaily) * 100, 100)}%` }} />
                    </div>
                    <strong>{toCurrency(value)}</strong>
                  </div>
                ))}
              </div>
            )}
          </FinPanel>

          <FinPanel
            sub="Verified financial ledger, booked dates in IST"
            title="Revenue foundations"
          >
            <FinKv
              rows={[
                {
                  label: 'Average booking value',
                  value: ledger ? formatMoney(ledger.summary.averageBookingValue) : '—',
                },
                {
                  label: 'Revenue today',
                  value: ledger ? formatMoney(ledger.analytics.today) : '—',
                },
                {
                  label: 'Revenue yesterday',
                  value: ledger ? formatMoney(ledger.analytics.yesterday) : '—',
                },
                { label: 'Last 7 days', value: ledger ? formatMoney(ledger.analytics.week) : '—' },
                {
                  label: 'Revenue this month',
                  value: ledger ? formatMoney(ledger.analytics.month) : '—',
                },
                {
                  label: 'Revenue generated, all dates',
                  value: ledger ? formatMoney(ledger.summary.generated) : '—',
                },
                {
                  label: 'Remaining payable, all dates',
                  value: ledger ? formatMoney(ledger.summary.payable) : '—',
                },
              ]}
            />
          </FinPanel>
        </section>

        <FinPanel
          sub="Open a lodge to see booking revenue, commission rule, receivable, outstanding payable, settlements, and every ledger transaction."
          title="Lodge commission report"
        >
          {!ledger ? (
            <p role="status">
              {errorMessage
                ? 'Lodge records unavailable. Refresh to retry.'
                : 'Loading lodge financial records…'}
            </p>
          ) : rankings.length === 0 ? (
            <p className="fin-empty">No lodge revenue to report yet.</p>
          ) : (
            <div className="fin-scroll">
              <table className="fin-table">
                <thead>
                  <tr>
                    <th>Lodge</th>
                    <th className="fin-num">Bookings</th>
                    <th className="fin-num">Revenue</th>
                    <th className="fin-num">Commission receivable</th>
                    <th className="fin-num">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {rankings.slice(0, 50).map((row) => (
                    <tr key={row.lodgeId}>
                      <td>
                        <b>{lodgeLabel(row.lodgeId)}</b>
                      </td>
                      <td className="fin-num">{row.bookings}</td>
                      <td className="fin-num">{formatMoney(row.revenue)}</td>
                      <td className="fin-num">{formatMoney(row.commission)}</td>
                      <td className="fin-num">
                        <button
                          className="fin-btn fin-btn-sm fin-btn-soft"
                          onClick={() => void openReport(row.lodgeId)}
                          type="button"
                        >
                          View report
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </FinPanel>

        {selectedLodgeId ? (
          <section aria-label="Detailed lodge commission report" className="fin-stack">
            <LodgeRevenueLedger
              lodgeId={selectedLodgeId ?? undefined}
              revision={financeRevision}
              onChanged={() => {
                void load();
                void openReport(selectedLodgeId);
              }}
            />
            {reportLoading ? <div aria-label="Loading" className="fin-skeleton" /> : null}
            {selectedReport ? (
              <>
                <FinHeader
                  actions={
                    <button
                      className="fin-btn fin-btn-outline"
                      onClick={() => {
                        reportRevision.current++;
                        setSelectedLodgeId(null);
                        setSelectedReport(null);
                      }}
                      type="button"
                    >
                      Close
                    </button>
                  }
                  description="Booking revenue and commission details"
                  eyebrow="Lodge Finance Report"
                  title={selectedReport.lodgeName}
                />

                <section aria-label="Lodge totals" className="fin-kpis fin-kpis-lodge">
                  <FinKpi
                    icon="bank"
                    label="Balance Pay to Lodge"
                    meta="(Online payments after deducting unpaid commission and previous revenue settlements)"
                    tone="green"
                    value={
                      selectedReport.revenue
                        ? formatMoney(selectedReport.revenue.balancePayable)
                        : '—'
                    }
                  />
                  <FinKpi
                    icon="receipt"
                    label="Booking revenue"
                    tone="blue"
                    value={toCurrency(Number(selectedReport.summary.bookingRevenue))}
                  />
                  <FinKpi
                    icon="percent"
                    label="Commission earned"
                    tone="green"
                    value={toCurrency(Number(selectedReport.summary.commissionReceivable))}
                  />
                  <FinKpi
                    icon="clock"
                    label="Outstanding / payable"
                    tone="orange"
                    value={toCurrency(Number(selectedReport.summary.outstanding))}
                  />
                  <FinKpi
                    icon="check"
                    label="Settled"
                    tone="purple"
                    value={toCurrency(Number(selectedReport.summary.settled))}
                  />
                </section>

                <RevenueSettlementPanel
                  key={selectedReport.lodgeId}
                  onUpdate={(updated) => {
                    setSelectedReport((current) =>
                      current?.lodgeId === updated.lodgeId ? updated : current,
                    );
                    void load();
                  }}
                  report={selectedReport}
                />

                <section className="fin-split">
                  <FinPanel sub="Active accounting rule" title="Commission rule">
                    <RuleSummary setting={selectedReport.setting} />
                  </FinPanel>
                  <FinPanel
                    sub="Allocated against the oldest outstanding commission first"
                    title="Record settlement"
                  >
                    <SettlementForm onSubmit={submitSettlement} requireEvidence />
                  </FinPanel>
                </section>

                <FinPanel title="Commission ledger">
                  <LedgerTable
                    onVoid={(id) => void voidTransaction(id)}
                    transactions={selectedReport.transactions}
                  />
                </FinPanel>

                <FinPanel title="Settlement history">
                  <SettlementHistoryTable settlements={selectedReport.settlements} />
                </FinPanel>
              </>
            ) : null}
          </section>
        ) : null}

        <FinPanel sub="Ranked by revenue score" title="Top revenue lodges">
          {!ledger ? (
            <p role="status">
              {errorMessage
                ? 'Lodge rankings unavailable. Refresh to retry.'
                : 'Loading lodge rankings…'}
            </p>
          ) : rankings.length === 0 ? (
            <p className="fin-empty">No lodge revenue to report yet.</p>
          ) : (
            <div className="fin-scroll">
              <table className="fin-table">
                <thead>
                  <tr>
                    <th>Lodge</th>
                    <th className="fin-num">Bookings</th>
                    <th className="fin-num">Revenue</th>
                    <th className="fin-num">Commission</th>
                    <th className="fin-num">Score</th>
                  </tr>
                </thead>
                <tbody>
                  {rankings.slice(0, 10).map((row) => (
                    <tr key={row.lodgeId}>
                      <td>
                        <b>{lodgeLabel(row.lodgeId)}</b>
                      </td>
                      <td className="fin-num">{row.bookings}</td>
                      <td className="fin-num">{formatMoney(row.revenue)}</td>
                      <td className="fin-num">{formatMoney(row.commission)}</td>
                      <td className="fin-num">{Math.round(Number(row.score))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </FinPanel>
      </div>
    </PermissionGate>
  );
}
