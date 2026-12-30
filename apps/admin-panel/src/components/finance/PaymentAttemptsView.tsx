'use client';

import type {
  AdminPaymentAttemptDetail,
  AdminPaymentAttemptRow,
  AdminPaymentAttemptsPage,
  AdminPaymentAttemptStatus,
} from '@tuljai/types';
import { getApiErrorMessage } from '@tuljai/utils';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import {
  getPaymentAttempt,
  keepPaymentAttemptPending,
  listPaymentAttempts,
  markPaymentAttemptFailed,
  markPaymentAttemptPaid,
} from '../../api/finance-admin-api';
import { useAdminAuth } from '../../auth/AdminAuthProvider';
import { hasPermission } from '../../permissions/permissions';

import { FinanceStyles } from './FinanceStyles';
import { FinHeader, FinKpi, FinKv, FinPanel, FinPill, formatLabel, formatMoney } from './FinanceUi';
import type { FinTone } from './FinanceUi';

const STATUS_LABEL: Record<AdminPaymentAttemptStatus, string> = {
  BANK_PENDING: 'Pending from bank',
  EXPIRED: 'Expired',
  FAILED: 'Failed',
  NEEDS_REVIEW: 'Needs review',
  PAID: 'Paid',
  REFUNDED: 'Refunded',
  PENDING: 'Pending',
};

const STATUS_TONE: Record<AdminPaymentAttemptStatus, FinTone> = {
  BANK_PENDING: 'blue',
  EXPIRED: 'gray',
  FAILED: 'red',
  NEEDS_REVIEW: 'purple',
  PAID: 'green',
  REFUNDED: 'gray',
  PENDING: 'orange',
};

const FILTERS: Array<AdminPaymentAttemptStatus | 'ALL'> = [
  'ALL',
  'PAID',
  'PENDING',
  'BANK_PENDING',
  'NEEDS_REVIEW',
  'REFUNDED',
  'FAILED',
  'EXPIRED',
];

const NOTE_LABEL: Record<string, string> = {
  ADMIN_MARKED_FAILED: 'Marked failed by admin',
  ALLOCATION_REQUIRES_REVIEW: 'Payment received but the booking needs review',
  CONFIRMATION_REQUIRES_REVIEW: 'Payment received but the booking needs review',
  CONFIRMATION_RETRY_PENDING: 'Booking confirmation is retrying',
  GATEWAY_AMOUNT_MISMATCH: 'Gateway amount did not match the order',
  GUEST_DETAILS_NOT_PREPARED: 'Guest details were not saved before payment',
  MANUAL_PAID_BOOKING_NOT_CREATED: 'Marked paid manually, but the booking was not created',
  PAID_ALLOCATION_REQUIRES_REVIEW: 'Payment received but the booking needs review',
  UNPAID_ORDER_EXPIRED: 'Unpaid order expired',
};

const ACTION_LABEL: Record<string, string> = {
  PAYMENT_ATTEMPT_KEPT_PENDING: 'Kept pending from bank',
  PAYMENT_ATTEMPT_MARKED_FAILED: 'Marked failed',
  PAYMENT_ATTEMPT_MARKED_PAID: 'Marked paid',
};

const FAIL_PRESETS = [
  'Bank declined the payment',
  'Pilgrim cancelled the payment',
  'Amount was not received from the bank',
  'Duplicate attempt',
  'Other',
];

const dateTime = (value: string | null) =>
  value ? new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—';
const dateOnly = (value: string | null) =>
  value
    ? new Date(`${value}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
    : '—';
const attemptWord = (count: number) => `${count} ${count === 1 ? 'attempt' : 'attempts'}`;

function isOverdue(row: AdminPaymentAttemptRow): boolean {
  return (
    row.status === 'BANK_PENDING' &&
    row.bankPendingUntil !== null &&
    new Date(row.bankPendingUntil).getTime() < Date.now()
  );
}

function stayText(row: AdminPaymentAttemptRow): string {
  return row.checkInDate && row.checkOutDate
    ? `${dateOnly(row.checkInDate)} → ${dateOnly(row.checkOutDate)}`
    : '';
}

type Dialog = 'paid' | 'failed' | 'pending' | null;

export function PaymentAttemptsView() {
  const auth = useAdminAuth();
  const canManage = hasPermission(auth.permissions, 'finance.manage');
  const [filter, setFilter] = useState<AdminPaymentAttemptStatus | 'ALL'>('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AdminPaymentAttemptsPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<AdminPaymentAttemptDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const revision = useRef(0);
  const status = filter === 'ALL' ? undefined : filter;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const load = useCallback(async () => {
    const request = ++revision.current;
    setLoading(true);
    try {
      const result = await listPaymentAttempts({ page, search, status });
      if (request !== revision.current) return;
      setData(result);
      setError(null);
    } catch {
      if (request === revision.current) setError('Could not load payment attempts. Please try again.');
    } finally {
      if (request === revision.current) setLoading(false);
    }
  }, [page, search, status]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    return () => {
      ++revision.current;
      window.clearInterval(timer);
    };
  }, [load]);

  async function openDetail(id: string) {
    setDetailLoading(true);
    setNotice(null);
    setDetail({ id } as AdminPaymentAttemptDetail);
    try {
      setDetail(await getPaymentAttempt(id));
    } catch {
      setDetail(null);
      setError('Could not open this attempt. Please try again.');
    } finally {
      setDetailLoading(false);
    }
  }

  function closeDetail() {
    setDetail(null);
    setDialog(null);
  }

  function applyResult(result: { attempt: AdminPaymentAttemptDetail; message: string }) {
    setDetail(result.attempt);
    setNotice(result.message);
    setDialog(null);
    void load();
  }

  const counts = new Map((data?.statusCounts ?? []).map((item) => [item.status, item]));
  const total = (data?.statusCounts ?? []).reduce((sum, item) => sum + item.count, 0);
  const countOf = (key: AdminPaymentAttemptStatus) => counts.get(key)?.count ?? 0;
  const amountOf = (key: AdminPaymentAttemptStatus) => Number(counts.get(key)?.amount ?? 0);

  return (
    <div className="fin-stack">
      <FinanceStyles />
      <PaymentAttemptStyles />
      <FinHeader
        actions={
          <button className="fin-btn" disabled={loading} onClick={() => void load()} type="button">
            Refresh
          </button>
        }
        description="Every online payment and booking attempt made by pilgrims. Open an attempt to confirm it as paid, mark it failed, or keep it pending from the bank."
        eyebrow="Finance"
        title="Payment Attempts"
      />

      {data ? <section aria-label="Attempt totals" className="fin-kpis">
        <FinKpi
          icon="check"
          label="Paid"
          meta={attemptWord(countOf('PAID'))}
          tone="green"
          value={formatMoney(amountOf('PAID'))}
        />
        <FinKpi
          icon="clock"
          label="Pending"
          meta={formatMoney(amountOf('PENDING'))}
          tone="orange"
          value={countOf('PENDING')}
        />
        <FinKpi
          icon="bank"
          label="Pending from bank"
          meta={formatMoney(amountOf('BANK_PENDING'))}
          tone="blue"
          value={countOf('BANK_PENDING')}
        />
        <FinKpi
          icon="receipt"
          label="Needs review"
          meta={formatMoney(amountOf('NEEDS_REVIEW'))}
          tone="purple"
          value={countOf('NEEDS_REVIEW')}
        />
        <FinKpi
          icon="card"
          label="Failed or expired"
          meta={formatMoney(amountOf('FAILED') + amountOf('EXPIRED'))}
          tone="red"
          value={countOf('FAILED') + countOf('EXPIRED')}
        />
      </section> : loading ? <div className="fin-skeleton" role="status" aria-label="Loading payment attempt totals" /> : null}

      <FinPanel sub={data ? attemptWord(data.totalItems) : undefined} title="All attempts">
        <div className="fin-toolbar">
          <div aria-label="Filter by status" className="fin-chip-row" role="group">
            {FILTERS.map((item) => (
              <button
                aria-pressed={filter === item}
                className={filter === item ? 'fin-filter fin-filter-active' : 'fin-filter'}
                key={item}
                onClick={() => {
                  setFilter(item);
                  setPage(1);
                }}
                type="button"
              >
                {item === 'ALL' ? 'All' : STATUS_LABEL[item]}
                {data ? <b>{item === 'ALL' ? total : countOf(item)}</b> : null}
              </button>
            ))}
          </div>
          <input
            aria-label="Search payment attempts"
            className="fin-search"
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="Search reference no., pilgrim, phone, lodge, booking or payment ID"
            type="search"
            value={searchInput}
          />
        </div>

        {error ? (
          <p className="error-banner" role="alert">
            {error}
          </p>
        ) : null}
        {loading && !data ? <div aria-label="Loading" className="fin-skeleton" /> : null}
        {data && data.items.length === 0 ? (
          <p className="fin-empty">No payment attempts match these filters.</p>
        ) : null}
        {data && data.items.length > 0 ? (
          <div className="fin-scroll">
            <table className="fin-table">
              <thead>
                <tr>
                  <th>Pilgrim</th>
                  <th>Lodge</th>
                  <th>Status</th>
                  <th>Reference</th>
                  <th>Attempted</th>
                  <th className="fin-num">Amount</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {data.items.map((row) => (
                  <tr key={row.id}>
                    <td>
                      {row.pilgrimName}
                      {row.pilgrimPhone ? <span className="fin-cell-sub">{row.pilgrimPhone}</span> : null}
                    </td>
                    <td>
                      {row.lodgeName ?? '—'}
                      {stayText(row) ? <span className="fin-cell-sub">{stayText(row)}</span> : null}
                    </td>
                    <td>
                      <FinPill tone={STATUS_TONE[row.status]}>{STATUS_LABEL[row.status]}</FinPill>
                      {isOverdue(row) ? <span className="pa-overdue">Review overdue</span> : null}
                    </td>
                    <td className="fin-mono">
                      #{row.referenceNumber}
                      <span className="fin-cell-sub">
                        {row.providerPaymentId ?? row.resolutionReference ?? row.providerOrderId}
                      </span>
                    </td>
                    <td>{dateTime(row.createdAt)}</td>
                    <td className="fin-num">{formatMoney(row.amount)}</td>
                    <td>
                      <button
                        className="fin-btn fin-btn-sm fin-btn-soft"
                        onClick={() => void openDetail(row.id)}
                        type="button"
                      >
                        View
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        {data ? (
          <div className="fin-pager">
            <span>
              Page {data.page} of {data.totalPages} · {attemptWord(data.totalItems)}
            </span>
            <button
              className="fin-btn fin-btn-sm fin-btn-soft"
              disabled={page <= 1 || loading}
              onClick={() => setPage((current) => current - 1)}
              type="button"
            >
              Previous
            </button>
            <button
              className="fin-btn fin-btn-sm fin-btn-soft"
              disabled={page >= data.totalPages || loading}
              onClick={() => setPage((current) => current + 1)}
              type="button"
            >
              Next
            </button>
          </div>
        ) : null}
      </FinPanel>

      {detail ? (
        <AttemptDetailModal
          canManage={canManage}
          detail={detail}
          loading={detailLoading}
          notice={notice}
          onClose={closeDetail}
          onOpenDialog={setDialog}
        />
      ) : null}
      {detail && dialog === 'paid' ? (
        <PaidDialog
          attempt={detail}
          onClose={() => setDialog(null)}
          onDone={applyResult}
        />
      ) : null}
      {detail && dialog === 'failed' ? (
        <FailedDialog attempt={detail} onClose={() => setDialog(null)} onDone={applyResult} />
      ) : null}
      {detail && dialog === 'pending' ? (
        <PendingDialog attempt={detail} onClose={() => setDialog(null)} onDone={applyResult} />
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ detail */

function ModalShell({
  children,
  onClose,
  title,
  narrow,
}: {
  children: ReactNode;
  narrow?: boolean;
  onClose: () => void;
  title: string;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className={narrow ? 'pa-overlay pa-overlay-top' : 'pa-overlay'}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div aria-label={title} aria-modal="true" className={narrow ? 'pa-modal pa-modal-narrow' : 'pa-modal'} role="dialog">
        <div className="pa-modal-head">
          <h3>{title}</h3>
          <button aria-label="Close" className="pa-close" onClick={onClose} type="button">
            ×
          </button>
        </div>
        <div className="pa-modal-body">{children}</div>
      </div>
    </div>
  );
}

function AttemptDetailModal({
  canManage,
  detail,
  loading,
  notice,
  onClose,
  onOpenDialog,
}: {
  canManage: boolean;
  detail: AdminPaymentAttemptDetail;
  loading: boolean;
  notice: string | null;
  onClose: () => void;
  onOpenDialog: (dialog: Dialog) => void;
}) {
  if (loading || !detail.status) {
    return (
      <ModalShell onClose={onClose} title="Payment attempt">
        <div aria-label="Loading" className="fin-skeleton" />
      </ModalShell>
    );
  }
  const overdue = isOverdue(detail);
  const note = detail.lastError ? (NOTE_LABEL[detail.lastError] ?? formatLabel(detail.lastError)) : null;
  const anyAction = detail.canMarkPaid || detail.canMarkFailed || detail.canKeepPending;
  return (
    <ModalShell onClose={onClose} title="Payment attempt">
      <div className="pa-summary">
        <div>
          <strong className="pa-amount">{formatMoney(detail.amount)}</strong>
          <span className="pa-sub">{detail.pilgrimName}</span>
        </div>
        <div className="pa-summary-pills">
          <FinPill tone={STATUS_TONE[detail.status]}>{STATUS_LABEL[detail.status]}</FinPill>
          {overdue ? <span className="pa-overdue">Review overdue</span> : null}
        </div>
      </div>

      {notice ? (
        <p className="pa-notice" role="status">
          {notice}
        </p>
      ) : null}
      {note ? <p className="pa-note">{note}</p> : null}

      <FinKv
        rows={[
          { label: 'Pilgrim', value: detail.guest?.name ?? detail.pilgrimName },
          { label: 'Phone', value: detail.guest?.phone ?? detail.pilgrimPhone ?? '—' },
          { label: 'Lodge', value: detail.lodgeName ?? '—' },
          { label: 'Stay', value: stayText(detail) || '—' },
          ...(detail.guest && detail.guest.adults !== null
            ? [
                {
                  label: 'Guests',
                  value: `${detail.guest.adults} adults${detail.guest.children ? `, ${detail.guest.children} children` : ''}`,
                },
              ]
            : []),
          {
            label: 'Booking',
            value:
              detail.bookingId && detail.bookingCode ? (
                <Link className="fin-link" href={`/admin/bookings/${detail.bookingId}`}>
                  {detail.bookingCode}
                </Link>
              ) : (
                'Not created'
              ),
          },
          { label: 'Reference no.', value: <span className="fin-mono">#{detail.referenceNumber}</span> },
          { label: 'Order ID', value: <span className="fin-mono">{detail.providerOrderId}</span> },
          {
            label: 'Payment ID',
            value: <span className="fin-mono">{detail.providerPaymentId ?? '—'}</span>,
          },
          { label: 'Attempted', value: dateTime(detail.createdAt) },
          { label: 'Gateway checks', value: String(detail.attempts) },
        ]}
        twoColumns
      />

      {detail.resolution ? (
        <div className="pa-block">
          <h4>Manual decision</h4>
          <FinKv
            rows={[
              {
                label: 'Decision',
                value:
                  detail.resolution === 'MANUAL_PAID'
                    ? 'Marked paid'
                    : detail.resolution === 'MANUAL_FAILED'
                      ? 'Marked failed'
                      : 'Pending from bank',
              },
              ...(detail.resolutionReference
                ? [{ label: 'Bank reference / UTR', value: <span className="fin-mono">{detail.resolutionReference}</span> }]
                : []),
              ...(detail.resolutionReason
                ? [{ label: detail.resolution === 'MANUAL_FAILED' ? 'Failure reason' : 'Note', value: detail.resolutionReason }]
                : []),
              ...(detail.bankPendingUntil && detail.resolution === 'BANK_PENDING'
                ? [{ label: 'Pending until', value: dateTime(detail.bankPendingUntil) }]
                : []),
              { label: 'By', value: detail.resolvedByName ?? '—' },
              { label: 'At', value: dateTime(detail.resolvedAt) },
            ]}
            twoColumns
          />
        </div>
      ) : null}

      <div className="pa-block">
        <h4>Payments at Razorpay</h4>
        {detail.gatewayPayments === null ? (
          <p className="fin-empty">Could not reach Razorpay right now.</p>
        ) : detail.gatewayPayments.length === 0 ? (
          <p className="fin-empty">No payment was started for this order.</p>
        ) : (
          <ul className="pa-list">
            {detail.gatewayPayments.map((payment) => (
              <li key={payment.id}>
                <span className="fin-mono">{payment.id}</span>
                <span>{formatLabel(payment.method ?? 'unknown')}</span>
                <span>{formatMoney(payment.amount)}</span>
                <FinPill
                  tone={
                    payment.status === 'captured'
                      ? 'green'
                      : payment.status === 'failed'
                        ? 'red'
                        : 'orange'
                  }
                >
                  {formatLabel(payment.status)}
                </FinPill>
              </li>
            ))}
          </ul>
        )}
      </div>

      {detail.history.length > 0 ? (
        <div className="pa-block">
          <h4>History</h4>
          <ul className="pa-list">
            {detail.history.map((item, index) => (
              <li key={`${item.createdAt}-${index}`}>
                <strong>{ACTION_LABEL[item.action] ?? formatLabel(item.action)}</strong>
                <span>
                  {item.actorName ?? 'Admin'} · {dateTime(item.createdAt)}
                </span>
                {item.detail ? <span className="pa-history-detail">{item.detail}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {canManage && anyAction ? (
        <div className="pa-actions">
          {detail.canMarkPaid ? (
            <button className="fin-btn pa-btn-paid" onClick={() => onOpenDialog('paid')} type="button">
              Paid
            </button>
          ) : null}
          {detail.canMarkFailed ? (
            <button className="fin-btn fin-btn-danger" onClick={() => onOpenDialog('failed')} type="button">
              Failed
            </button>
          ) : null}
          {detail.canKeepPending ? (
            <button className="fin-btn fin-btn-violet" onClick={() => onOpenDialog('pending')} type="button">
              {detail.status === 'BANK_PENDING' ? 'Extend bank pending' : 'Pending from bank'}
            </button>
          ) : null}
        </div>
      ) : null}
      {!canManage && anyAction ? (
        <p className="fin-note">You can view attempts. Managing them needs the finance manage permission.</p>
      ) : null}
    </ModalShell>
  );
}

/* ----------------------------------------------------------------- dialogs */

interface DialogProps {
  attempt: AdminPaymentAttemptDetail;
  onClose: () => void;
  onDone: (result: { attempt: AdminPaymentAttemptDetail; message: string }) => void;
}

function PaidDialog({ attempt, onClose, onDone }: DialogProps) {
  const [reference, setReference] = useState(attempt.resolutionReference ?? '');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = reference.trim().length >= 6;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      onDone(
        await markPaymentAttemptPaid(attempt.id, {
          notes: notes.trim() || undefined,
          reference: reference.trim(),
        }),
      );
    } catch (caught) {
      setError(getApiErrorMessage(caught, 'Could not mark this attempt as paid. Please try again.'));
      setBusy(false);
    }
  }

  return (
    <ModalShell narrow onClose={onClose} title="Mark as paid">
      <p className="pa-help">
        Confirm that {formatMoney(attempt.amount)} from {attempt.pilgrimName} reached your account.
        The booking is created and confirmed straight away.
      </p>
      <div className="fin-field">
        <span>Bank reference / UTR</span>
        <input
          autoFocus
          maxLength={60}
          onChange={(event) => setReference(event.target.value)}
          placeholder="e.g. 4126 8830 1175 or Razorpay pay_…"
          value={reference}
        />
      </div>
      <div className="fin-field">
        <span>Note (optional)</span>
        <textarea maxLength={500} onChange={(event) => setNotes(event.target.value)} value={notes} />
      </div>
      {error ? <p className="fin-field-error">{error}</p> : null}
      <div className="fin-actions fin-actions-end">
        <button className="fin-btn fin-btn-outline" disabled={busy} onClick={onClose} type="button">
          Cancel
        </button>
        <button className="fin-btn pa-btn-paid" disabled={busy || !valid} onClick={() => void submit()} type="button">
          {busy ? 'Saving…' : 'Confirm paid'}
        </button>
      </div>
    </ModalShell>
  );
}

function FailedDialog({ attempt, onClose, onDone }: DialogProps) {
  const [preset, setPreset] = useState(FAIL_PRESETS[0]!);
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reason =
    preset === 'Other' ? details.trim() : [preset, details.trim()].filter(Boolean).join(' — ');
  const valid = reason.length >= 5;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      onDone(await markPaymentAttemptFailed(attempt.id, { reason }));
    } catch (caught) {
      setError(getApiErrorMessage(caught, 'Could not mark this attempt as failed. Please try again.'));
      setBusy(false);
    }
  }

  return (
    <ModalShell narrow onClose={onClose} title="Mark as failed">
      <p className="pa-help">
        Why did this payment fail? The room is released and {attempt.pilgrimName} can book again.
      </p>
      <div className="fin-field">
        <span>Reason</span>
        <select onChange={(event) => setPreset(event.target.value)} value={preset}>
          {FAIL_PRESETS.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
      </div>
      <div className="fin-field">
        <span>{preset === 'Other' ? 'Describe the reason' : 'More detail (optional)'}</span>
        <textarea maxLength={400} onChange={(event) => setDetails(event.target.value)} value={details} />
      </div>
      {error ? <p className="fin-field-error">{error}</p> : null}
      <div className="fin-actions fin-actions-end">
        <button className="fin-btn fin-btn-outline" disabled={busy} onClick={onClose} type="button">
          Cancel
        </button>
        <button className="fin-btn fin-btn-danger" disabled={busy || !valid} onClick={() => void submit()} type="button">
          {busy ? 'Saving…' : 'Confirm failed'}
        </button>
      </div>
    </ModalShell>
  );
}

const PENDING_HOURS = [24, 48, 72, 120, 168];

function PendingDialog({ attempt, onClose, onDone }: DialogProps) {
  const [hours, setHours] = useState(72);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      onDone(await keepPaymentAttemptPending(attempt.id, { hours, note: note.trim() || undefined }));
    } catch (caught) {
      setError(getApiErrorMessage(caught, 'Could not update this attempt. Please try again.'));
      setBusy(false);
    }
  }

  return (
    <ModalShell narrow onClose={onClose} title="Pending from bank">
      <p className="pa-help">
        The bank has not confirmed this payment yet. It stays pending for the time you choose and is
        flagged for review afterwards. {attempt.pilgrimName} is free to start a new payment and
        booking meanwhile.
      </p>
      <div className="fin-field">
        <span>Keep pending for</span>
        <select onChange={(event) => setHours(Number(event.target.value))} value={hours}>
          {PENDING_HOURS.map((item) => (
            <option key={item} value={item}>
              {item >= 48 ? `${item / 24} days` : `${item} hours`}
            </option>
          ))}
        </select>
      </div>
      <div className="fin-field">
        <span>Note (optional)</span>
        <textarea maxLength={500} onChange={(event) => setNote(event.target.value)} value={note} />
      </div>
      {error ? <p className="fin-field-error">{error}</p> : null}
      <div className="fin-actions fin-actions-end">
        <button className="fin-btn fin-btn-outline" disabled={busy} onClick={onClose} type="button">
          Cancel
        </button>
        <button className="fin-btn fin-btn-violet" disabled={busy} onClick={() => void submit()} type="button">
          {busy ? 'Saving…' : 'Keep pending'}
        </button>
      </div>
    </ModalShell>
  );
}

/* ------------------------------------------------------------------ styles */

function PaymentAttemptStyles() {
  return (
    <style jsx global>{`
      .pa-overlay {
        align-items: center;
        background: rgba(15, 23, 42, 0.45);
        display: flex;
        inset: 0;
        justify-content: center;
        padding: 16px;
        position: fixed;
        z-index: 60;
      }
      .pa-overlay-top {
        z-index: 70;
      }
      .pa-modal {
        background: #fff;
        border-radius: 16px;
        box-shadow: 0 24px 60px rgba(15, 23, 42, 0.28);
        display: flex;
        flex-direction: column;
        max-height: 92vh;
        max-width: 760px;
        width: 100%;
      }
      .pa-modal-narrow {
        max-width: 460px;
      }
      .pa-modal-head {
        align-items: center;
        border-bottom: 1px solid var(--color-outline);
        display: flex;
        justify-content: space-between;
        padding: 14px 20px;
      }
      .pa-modal-head h3 {
        color: var(--color-primary-strong);
        font-size: 1rem;
        margin: 0;
      }
      .pa-close {
        background: none;
        border: 0;
        color: var(--color-muted);
        cursor: pointer;
        font-size: 1.6rem;
        line-height: 1;
        padding: 0 4px;
      }
      .pa-modal-body {
        display: grid;
        gap: 14px;
        overflow-y: auto;
        padding: 18px 20px 20px;
      }
      .pa-summary {
        align-items: center;
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
        justify-content: space-between;
      }
      .pa-amount {
        color: var(--color-primary-strong);
        display: block;
        font-size: 1.5rem;
      }
      .pa-sub {
        color: var(--color-muted);
        font-size: 0.8rem;
      }
      .pa-summary-pills {
        align-items: center;
        display: flex;
        gap: 8px;
      }
      .pa-overdue {
        background: #fff3e0;
        border-radius: 999px;
        color: #b45309;
        display: inline-block;
        font-size: 0.68rem;
        font-weight: 700;
        margin-left: 6px;
        padding: 3px 8px;
      }
      .pa-notice {
        background: #e8f8ee;
        border-radius: 10px;
        color: #17653a;
        font-size: 0.82rem;
        font-weight: 600;
        margin: 0;
        padding: 10px 12px;
      }
      .pa-note {
        background: #f4f6fb;
        border-radius: 10px;
        color: var(--color-primary-strong);
        font-size: 0.8rem;
        margin: 0;
        padding: 10px 12px;
      }
      .pa-help {
        color: var(--color-muted);
        font-size: 0.82rem;
        line-height: 1.45;
        margin: 0;
      }
      .pa-block h4 {
        color: var(--color-primary-strong);
        font-size: 0.8rem;
        margin: 0 0 8px;
      }
      .pa-list {
        display: grid;
        gap: 8px;
        list-style: none;
        margin: 0;
        padding: 0;
      }
      .pa-list li {
        align-items: center;
        background: #f8f9fd;
        border-radius: 10px;
        display: flex;
        flex-wrap: wrap;
        font-size: 0.78rem;
        gap: 6px 14px;
        padding: 9px 12px;
      }
      .pa-history-detail {
        color: var(--color-muted);
        flex-basis: 100%;
      }
      .pa-actions {
        border-top: 1px solid var(--color-outline);
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        justify-content: flex-end;
        padding-top: 14px;
      }
      .pa-btn-paid {
        background: #e3f6ea;
        color: #17653a;
      }
      .pa-btn-paid:hover:not(:disabled) {
        background: #1f9d55;
        color: #fff;
      }
      @media (max-width: 640px) {
        .pa-modal {
          max-height: 96vh;
        }
        .pa-actions .fin-btn {
          flex: 1 1 100%;
        }
      }
    `}</style>
  );
}
