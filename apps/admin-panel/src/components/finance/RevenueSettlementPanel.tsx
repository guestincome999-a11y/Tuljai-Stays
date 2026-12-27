'use client';

import type {
  LodgeCommissionFinanceReport,
  ManualSettlementMethod,
  OwnerSettlementContext,
  RecordOwnerSettlement,
} from '@tuljai/types';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  createLodgeRevenueSettlement,
  getOwnerSettlementContext,
  remindOwnerAboutSettlementAccount,
  revealOwnerSettlementAccount,
} from '../../api/admin-bi-api';

import { FinBanners, FinKv, FinPanel, FinPill, formatLabel, formatMoney } from './FinanceUi';
import styles from './RevenueSettlementPanel.module.css';

const methodLabels: Record<ManualSettlementMethod, string> = {
  BANK_TRANSFER: 'Bank Transfer',
  UPI: 'UPI',
};
const indiaDate = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const displayDate = (value: string) =>
  new Date(value).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' });
const errorText = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;

export function RevenueSettlementPanel({
  report,
  onUpdate,
}: {
  report: LodgeCommissionFinanceReport;
  onUpdate: (report: LodgeCommissionFinanceReport) => void;
}) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  return (
    <>
      <FinPanel title="Owner settlements">
        <FinBanners message={message} />
        <FinKv
          rows={[
            {
              label: 'Previously settled',
              value: formatMoney(report.revenue?.revenueSettled ?? '0'),
            },
            {
              label: 'Outstanding payable',
              value: formatMoney(report.revenue?.balancePayable ?? '0'),
            },
          ]}
        />
        <button
          className="fin-btn fin-btn-violet"
          type="button"
          onClick={() => {
            setMessage(null);
            setOpen(true);
          }}
        >
          Record Owner Settlement
        </button>
        {open ? (
          <RecordOwnerSettlementDialog
            lodgeId={report.lodgeId}
            onClose={() => setOpen(false)}
            onRecorded={(updated) => {
              onUpdate(updated);
              setOpen(false);
              setMessage('Owner settlement recorded.');
            }}
          />
        ) : null}
      </FinPanel>
      <FinPanel title="Owner settlement history">
        <RevenueSettlementHistory settlements={report.revenueSettlements ?? []} />
      </FinPanel>
    </>
  );
}

export function RecordOwnerSettlementDialog({
  lodgeId,
  onClose,
  onRecorded,
}: {
  lodgeId: string;
  onClose: () => void;
  onRecorded: (report: LodgeCommissionFinanceReport) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null);
  const active = useRef(false);
  const request = useRef(false);
  const revealTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [context, setContext] = useState<OwnerSettlementContext | null>(null);
  const [method, setMethod] = useState<ManualSettlementMethod | ''>('');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [date, setDate] = useState(indiaDate);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<RecordOwnerSettlement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const hideAccount = useCallback(() => {
    clearTimeout(revealTimer.current);
    setRevealed(null);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    hideAccount();
    try {
      const latest = await getOwnerSettlementContext(lodgeId);
      if (!active.current) return;
      setContext(latest);
      setMethod((current) => {
        if (current === 'BANK_TRANSFER' && latest.account?.bank) return current;
        if (current === 'UPI' && latest.account?.upiId) return current;
        return latest.account?.bank ? 'BANK_TRANSFER' : latest.account?.upiId ? 'UPI' : '';
      });
    } catch (failure) {
      if (active.current) {
        setContext(null);
        setError(errorText(failure, 'Settlement details could not be loaded.'));
      }
    } finally {
      if (active.current) setLoading(false);
    }
  }, [hideAccount, lodgeId]);

  useEffect(() => {
    active.current = true;
    const element = dialog.current;
    element?.showModal();
    void load();
    window.addEventListener('blur', hideAccount);
    return () => {
      active.current = false;
      window.removeEventListener('blur', hideAccount);
      clearTimeout(revealTimer.current);
      element?.close();
    };
  }, [hideAccount, load]);

  const account = context?.account;
  const bank = account?.bank;
  const canConfirm = Boolean(
    method && account && !loading && !context?.requiresReview && Number(context?.outstanding) > 0,
  );

  async function run(action: () => Promise<void>) {
    if (request.current) return;
    request.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (failure) {
      if (active.current)
        setError(errorText(failure, 'The request could not be completed. Try again.'));
    } finally {
      request.current = false;
      if (active.current) setBusy(false);
    }
  }

  async function showBankNumber() {
    if (!account) return;
    const { accountNumber } = await revealOwnerSettlementAccount(lodgeId, account.revision);
    if (active.current && document.hasFocus()) {
      setRevealed(accountNumber);
      revealTimer.current = setTimeout(hideAccount, 30_000);
    }
  }

  async function copyBankNumber() {
    if (!account) return;
    const clipboard = navigator.clipboard;
    if (!clipboard) throw new Error('Clipboard access is unavailable in this browser.');
    const number = revealOwnerSettlementAccount(lodgeId, account.revision);
    if (typeof ClipboardItem !== 'function' || typeof clipboard.write !== 'function') {
      await copyText((await number).accountNumber, 'Account number');
      return;
    }
    // Start the clipboard write in the click gesture so the authorized fetch can finish asynchronously.
    const text = number.then(({ accountNumber }) => new Blob([accountNumber], { type: 'text/plain' }));
    await Promise.all([text, clipboard.write([new ClipboardItem({ 'text/plain': text })])]);
    if (active.current) setNotice('Account number copied.');
  }

  async function copyText(value: string, label: string) {
    if (!navigator.clipboard) throw new Error('Clipboard access is unavailable in this browser.');
    await navigator.clipboard.writeText(value);
    if (active.current) setNotice(`${label} copied.`);
  }

  function review() {
    if (!account || !method || !canConfirm || request.current || !context) return;
    const value = Number(amount);
    if (
      !(value > 0) ||
      value > Number(context.outstanding) ||
      !/^\d+(\.\d{1,2})?$/.test(amount.trim())
    ) {
      setError(
        'Enter a positive settlement amount within the outstanding balance, with up to two decimal places.',
      );
      return;
    }
    if (!/^[a-z0-9][a-z0-9._/-]{2,79}$/i.test(reference.trim())) {
      setError('Enter a valid transaction reference or UTR.');
      return;
    }
    const payload = {
      amount: value,
      paymentMethod: method,
      reference: reference.trim(),
      notes: notes.trim() || undefined,
      settlementDate: date,
      accountRevision: account.revision,
      transferConfirmed: true as const,
    };
    const fingerprint = JSON.stringify(payload);
    if (attempt.current?.fingerprint !== fingerprint) {
      attempt.current = { fingerprint, key: crypto.randomUUID() };
    }
    hideAccount();
    setError(null);
    setNotice(null);
    setConfirmation({ ...payload, idempotencyKey: attempt.current.key });
  }

  return (
    <dialog
      aria-labelledby="record-owner-settlement-title"
      className={styles.dialog}
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        if (request.current) return;
        if (confirmation) setConfirmation(null);
        else onClose();
      }}
    >
      <h2 id="record-owner-settlement-title">
        {confirmation ? 'Confirm transfer' : 'Record Owner Settlement'}
      </h2>
      <FinBanners error={error} message={notice} />
      {confirmation ? (
        <div className="fin-stack">
          <p>
            Confirm that the payment has been successfully transferred to the owner's registered
            settlement account.
          </p>
          <FinKv
            rows={[
              { label: 'Lodge', value: context?.lodgeName ?? '—' },
              { label: 'Amount', value: formatMoney(confirmation.amount) },
              { label: 'Method', value: methodLabels[confirmation.paymentMethod] },
              { label: 'Transaction reference / UTR', value: confirmation.reference },
            ]}
          />
          <div className={styles.actions}>
            <button
              type="button"
              className="fin-btn fin-btn-soft"
              disabled={busy}
              onClick={() => {
                setConfirmation(null);
                setError(null);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="fin-btn fin-btn-violet"
              disabled={busy || !canConfirm}
              onClick={() =>
                void run(async () => {
                  const updated = await createLodgeRevenueSettlement(lodgeId, confirmation);
                  if (active.current) onRecorded(updated);
                })
              }
            >
              {busy ? 'Recording…' : 'Confirm & Record Settlement'}
            </button>
          </div>
        </div>
      ) : (
        <form
          className="fin-stack"
          onSubmit={(event) => {
            event.preventDefault();
            review();
          }}
        >
          {loading ? <p role="status">Loading settlement details…</p> : null}
          {!loading && context ? (
            <>
              <FinKv
                twoColumns
                rows={[
                  { label: 'Lodge', value: context.lodgeName },
                  { label: 'Lodge owner', value: context.ownerName ?? '—' },
                  { label: 'Total revenue payable', value: formatMoney(context.totalPayable) },
                  {
                    label: 'Previously settled amount',
                    value: formatMoney(context.previouslySettled),
                  },
                  {
                    label: 'Outstanding payable amount',
                    value: <strong>{formatMoney(context.outstanding)}</strong>,
                  },
                ]}
              />
              <section className={styles.destination}>
                <h3>Payment destination: Owner's registered settlement account</h3>
                {account ? (
                  <>
                    <label className="fin-field">
                      Settlement method
                      <select
                        disabled={busy}
                        value={method}
                        onChange={(event) => {
                          hideAccount();
                          setMethod(event.target.value as ManualSettlementMethod);
                        }}
                      >
                        {bank ? <option value="BANK_TRANSFER">Bank Transfer</option> : null}
                        {account.upiId ? <option value="UPI">UPI</option> : null}
                      </select>
                    </label>
                    <FinKv
                      rows={
                        method === 'BANK_TRANSFER' && bank
                          ? [
                              { label: 'Account holder', value: bank.accountHolderName },
                              { label: 'Bank', value: bank.bankName },
                              {
                                label: 'Account number',
                                value: revealed ?? `•••• ${bank.accountLast4}`,
                              },
                              { label: 'IFSC', value: bank.ifsc },
                            ]
                          : [{ label: 'UPI ID', value: account.upiId ?? '—' }]
                      }
                    />
                    <div className={styles.actions}>
                      {method === 'BANK_TRANSFER' && bank ? (
                        <>
                          <button
                            className="fin-btn fin-btn-sm fin-btn-soft"
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              revealed ? hideAccount() : void run(showBankNumber)
                            }
                          >
                            {revealed ? 'Hide account number' : 'Show account number'}
                          </button>
                          <button
                            className="fin-btn fin-btn-sm fin-btn-soft"
                            type="button"
                            disabled={busy}
                            onClick={() => void run(copyBankNumber)}
                          >
                            Copy Account Number
                          </button>
                          <button
                            className="fin-btn fin-btn-sm fin-btn-soft"
                            type="button"
                            disabled={busy}
                            onClick={() => void run(() => copyText(bank.ifsc, 'IFSC'))}
                          >
                            Copy IFSC
                          </button>
                        </>
                      ) : account.upiId ? (
                        <button
                          className="fin-btn fin-btn-sm fin-btn-soft"
                          type="button"
                          disabled={busy}
                          onClick={() => void run(() => copyText(account.upiId!, 'UPI ID'))}
                        >
                          Copy UPI ID
                        </button>
                      ) : null}
                    </div>
                    <p className="fin-text">Last updated {displayDate(account.updatedAt)}</p>
                    {account.hasProcessingPayout ? (
                      <p role="status">
                        A payout is already in progress for this owner. Check its status before
                        making another transfer.
                      </p>
                    ) : null}
                  </>
                ) : (
                  <>
                    <p>Owner has not added settlement account details.</p>
                    <button
                      className="fin-btn fin-btn-soft"
                      type="button"
                      disabled={busy || !context.ownerName}
                      onClick={() =>
                        void run(async () => {
                          await remindOwnerAboutSettlementAccount(lodgeId);
                          if (active.current) setNotice('Reminder sent to the owner.');
                        })
                      }
                    >
                      Notify Owner to Add Settlement Account
                    </button>
                  </>
                )}
                {!context.automaticPayoutAvailable ? (
                  <p className="fin-text">Automatic Razorpay payouts are unavailable.</p>
                ) : null}
              </section>
              {context.requiresReview ? (
                <p role="alert">
                  Financial reconciliation requires admin review before settlement.
                </p>
              ) : null}
              {account ? (
                <>
                  <div className="fin-form-grid">
                    <label className="fin-field">
                      Settlement amount (₹)
                      <input
                        type="number"
                        min="0.01"
                        max={Math.max(0, Number(context.outstanding))}
                        step="0.01"
                        disabled={busy}
                        required
                        value={amount}
                        onChange={(event) => setAmount(event.target.value)}
                      />
                    </label>
                    <label className="fin-field">
                      Transaction reference / UTR
                      <input
                        required
                        maxLength={80}
                        disabled={busy}
                        value={reference}
                        onChange={(event) => setReference(event.target.value)}
                      />
                    </label>
                    <label className="fin-field">
                      Settlement date (IST)
                      <input
                        type="date"
                        max={indiaDate()}
                        required
                        disabled={busy}
                        value={date}
                        onChange={(event) => setDate(event.target.value)}
                      />
                    </label>
                  </div>
                  <label className="fin-field">
                    Settlement notes (optional)
                    <textarea
                      maxLength={500}
                      rows={2}
                      disabled={busy}
                      value={notes}
                      onChange={(event) => setNotes(event.target.value)}
                    />
                  </label>
                </>
              ) : null}
            </>
          ) : null}
          <div className={styles.actions}>
            <button
              className="fin-btn fin-btn-soft"
              type="button"
              disabled={busy}
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              className="fin-btn fin-btn-soft"
              type="button"
              disabled={busy || loading}
              onClick={() => void load()}
            >
              Refresh details
            </button>
            <button className="fin-btn fin-btn-violet" type="submit" disabled={busy || !canConfirm}>
              Review Settlement
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}

export function RevenueSettlementHistory({
  settlements,
}: {
  settlements: NonNullable<LodgeCommissionFinanceReport['revenueSettlements']>;
}) {
  if (!settlements.length) return <p className="fin-empty">No owner settlements recorded.</p>;
  return (
    <div className="fin-scroll">
      <table className="fin-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Method</th>
            <th>Destination</th>
            <th>Reference / UTR</th>
            <th>Payout ID</th>
            <th>Status</th>
            <th>Remarks</th>
            <th className="fin-num">Amount</th>
          </tr>
        </thead>
        <tbody>
          {settlements.map((row) => (
            <tr key={row.id}>
              <td>{displayDate(row.settledAt)}</td>
              <td>{formatLabel(row.paymentMethod)}</td>
              <td>
                {row.maskedUpiId ??
                  (row.accountLast4 ? `${row.bankName ?? 'Bank'} •••• ${row.accountLast4}` : '—')}
              </td>
              <td className="fin-mono">{row.reference ?? '—'}</td>
              <td className="fin-mono">{row.providerPayoutId ?? '—'}</td>
              <td>
                <FinPill
                  tone={
                    row.status === 'PAID'
                      ? 'green'
                      : row.status === 'FAILED' || row.status === 'REVERSED'
                        ? 'red'
                        : 'orange'
                  }
                >
                  {formatLabel(row.status)}
                </FinPill>
              </td>
              <td>{row.notes ?? '—'}</td>
              <td className="fin-num">{formatMoney(row.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
