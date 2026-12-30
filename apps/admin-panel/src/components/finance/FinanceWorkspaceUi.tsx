'use client';

import type { FinancePage } from '@tuljai/types';
import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import type { FinanceFilters } from '../../api/finance-workspace-api';

import { FinIcon, FinPill, formatLabel, formatMoney, type FinIconName } from './FinanceUi';
import styles from './FinanceWorkspace.module.css';

export const financeRoot = '/admin/finance';
export const bookingHref = (id: string) => `${financeRoot}/bookings/${id}`;
export const modeLabels = {
  ONLINE: 'Online',
  PARTIAL: 'Partial Booking',
  PAY_AT_LODGE: 'Pay at Lodge',
};
export const financeDate = (date: string) =>
  new Date(date).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
export const financeTime = (date: string) =>
  new Date(date).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata',
  });

export function paiseAmount(paise: string | number) {
  const value = BigInt(paise);
  const magnitude = value < 0n ? -value : value;
  return `${value < 0n ? '-' : ''}${magnitude / 100n}.${String(magnitude % 100n).padStart(2, '0')}`;
}

export const formatPaise = (paise: string | number) => formatMoney(paiseAmount(paise));
export const financeError = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;

export function useFinanceData<T>(load: () => Promise<T>) {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{
    load: typeof load;
    attempt: number;
    data?: T;
    error?: string;
  }>();
  useEffect(() => {
    let active = true;
    void load().then(
      (data) => {
        if (active) setResult({ data, load, attempt });
      },
      (error) => {
        if (active)
          setResult({
            error: financeError(error, 'Financial records could not be loaded.'),
            load,
            attempt,
          });
      },
    );
    return () => {
      active = false;
    };
  }, [load, attempt]);
  const current = result?.load === load && result.attempt === attempt ? result : undefined;
  return { data: current?.data, error: current?.error, reload: () => retry((value) => value + 1) };
}

export function FinanceHeading({
  children,
  actions,
}: {
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className={styles.intro}>
      <p>{children}</p>
      {actions ? <div className="fin-actions">{actions}</div> : null}
    </div>
  );
}

export function FinanceMetric({
  label,
  amount,
  description,
  icon,
  href,
  link,
}: {
  label: string;
  amount?: string;
  description: string;
  icon: FinIconName;
  href?: string;
  link?: string;
}) {
  return (
    <article className={styles.metric}>
      <div className={styles.metricLabel}>
        <FinIcon name={icon} />
        <h2>{label}</h2>
      </div>
      {amount === undefined ? (
        <span className={styles.amountSkeleton} aria-label="Loading amount" />
      ) : (
        <strong className={styles.amount}>{formatMoney(amount)}</strong>
      )}
      <p>{description}</p>
      {href ? (
        <Link className="fin-link" href={href}>
          {link} <span aria-hidden>→</span>
        </Link>
      ) : null}
    </article>
  );
}

export function FinanceResult({
  error,
  loading,
  retry,
  children,
}: {
  error?: string;
  loading?: boolean;
  retry?: () => void;
  children: ReactNode;
}) {
  if (error)
    return (
      <div className={styles.error} role="alert">
        <p>{error}</p>
        {retry ? (
          <button className="fin-btn fin-btn-outline" type="button" onClick={retry}>
            Retry
          </button>
        ) : null}
      </div>
    );
  if (loading)
    return (
      <div className={styles.skeleton} role="status" aria-label="Loading financial records">
        <i />
        <i />
        <i />
      </div>
    );
  return children;
}

export function FinanceEmpty({ children }: { children: ReactNode }) {
  return <p className={styles.empty}>{children}</p>;
}

export function FinancePager({
  page,
  totalItems,
  limit = 20,
  onPage,
}: {
  page: number;
  totalItems: number;
  limit?: number;
  onPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(totalItems / limit));
  if (!totalItems && page === 1) return null;
  return (
    <nav aria-label="Financial records pagination" className="fin-pager">
      <span>
        {totalItems.toLocaleString('en-IN')} records · Page {page} of {pages}
      </span>
      <button
        type="button"
        className="fin-btn fin-btn-outline"
        disabled={page <= 1}
        onClick={() => onPage(Math.min(page - 1, pages))}
      >
        Previous
      </button>
      <button
        type="button"
        className="fin-btn fin-btn-outline"
        disabled={page >= pages}
        onClick={() => onPage(page + 1)}
      >
        Next
      </button>
    </nav>
  );
}

const statusNames: Record<string, string> = {
  ADVANCE_PAID: 'Advance paid',
  FULLY_PAID: 'Fully paid',
  NOT_PAYABLE: 'No payout due',
  NOT_REQUIRED: 'Not required',
  CANCELLATION_CHARGE_RETAINED: 'Charge retained',
  REFUND_REVIEW_REQUIRED: 'Refund needs review',
};
export function FinanceStatus({ status }: { status: string }) {
  const tone = [
    'SETTLED',
    'PAID',
    'FULLY_PAID',
    'PROCESSED',
    'COMPLETED',
    'POSTED',
    'REFUNDED',
  ].includes(status)
    ? 'green'
    : [
          'PENDING',
          'PROCESSING',
          'INITIATED',
          'UNSETTLED',
          'ADVANCE_PAID',
          'PARTIALLY_SETTLED',
          'HELD_FOR_REVIEW',
          'REVIEW_REQUIRED',
          'REFUND_PENDING',
          'REFUND_REVIEW_REQUIRED',
        ].includes(status)
      ? 'orange'
      : ['FAILED', 'REFUND_FAILED', 'RECOVERY_REQUIRED'].includes(status)
        ? 'red'
        : 'gray';
  return <FinPill tone={tone}>{statusNames[status] ?? formatLabel(status)}</FinPill>;
}

export const paymentStatuses = [
  'PENDING',
  'ADVANCE_PAID',
  'FULLY_PAID',
  'PAY_AT_LODGE',
  'REFUNDED',
  'REFUND_PENDING',
  'REFUND_FAILED',
  'REFUND_REVIEW_REQUIRED',
  'CANCELLATION_CHARGE_RETAINED',
  'FAILED',
  'NOT_REQUIRED',
];
export const settlementStatuses = [
  'UNSETTLED',
  'PARTIALLY_SETTLED',
  'SETTLED',
  'NOT_PAYABLE',
  'RECOVERY_REQUIRED',
  'HELD_FOR_REVIEW',
];

export function FinanceFilterForm({
  initial = {},
  onApply,
  statusLabel = 'Payment status',
  statuses,
  kinds,
  booking,
  settlement,
  searchLabel = 'Booking, lodge or guest',
  dates = true,
  modes = true,
}: {
  initial?: FinanceFilters;
  onApply: (filters: FinanceFilters) => void;
  statusLabel?: string;
  statuses?: string[];
  kinds?: Record<string, string>;
  booking?: boolean;
  settlement?: boolean;
  searchLabel?: string;
  dates?: boolean;
  modes?: boolean;
}) {
  const [draft, setDraft] = useState(initial);
  const invalidRange = Boolean(draft.startDate && draft.endDate && draft.startDate > draft.endDate);
  const update = (key: keyof FinanceFilters, value: string) =>
    setDraft((current) => ({ ...current, [key]: value || undefined }));
  return (
    <form
      className={styles.filters}
      onSubmit={(event) => {
        event.preventDefault();
        if (!invalidRange) onApply({ ...draft, search: draft.search?.trim() || undefined });
      }}
    >
      <div className={styles.fields}>
        <label className="fin-field">
          <span>Search</span>
          <input
            type="search"
            maxLength={100}
            value={draft.search ?? ''}
            placeholder={searchLabel}
            onChange={(event) => update('search', event.target.value)}
          />
        </label>
        {dates ? (
          <>
            <label className="fin-field">
              <span>From</span>
              <input
                type="date"
                value={draft.startDate ?? ''}
                onChange={(event) => update('startDate', event.target.value)}
              />
            </label>
            <label className="fin-field">
              <span>To</span>
              <input
                type="date"
                value={draft.endDate ?? ''}
                onChange={(event) => update('endDate', event.target.value)}
              />
            </label>
          </>
        ) : null}
        {modes ? (
          <label className="fin-field">
            <span>Payment mode</span>
            <select
              value={draft.mode ?? ''}
              onChange={(event) => update('mode', event.target.value)}
            >
              <option value="">All modes</option>
              {Object.entries(modeLabels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {statuses ? (
          <label className="fin-field">
            <span>{statusLabel}</span>
            <select
              value={draft.status ?? ''}
              onChange={(event) => update('status', event.target.value)}
            >
              <option value="">All</option>
              {statuses.map((value) => (
                <option key={value} value={value}>
                  {statusNames[value] ?? formatLabel(value)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {booking ? (
          <label className="fin-field">
            <span>Booking status</span>
            <select
              value={draft.bookingStatus ?? ''}
              onChange={(event) => update('bookingStatus', event.target.value)}
            >
              <option value="">All statuses</option>
              {[
                'DRAFT',
                'PENDING_OWNER_APPROVAL',
                'ACCEPTED',
                'QR_GENERATED',
                'CHECKED_IN',
                'CHECKED_OUT',
                'COMPLETED',
                'CANCELLED',
                'REJECTED',
                'EXPIRED',
                'NO_SHOW',
              ].map((status) => (
                <option key={status} value={status}>
                  {formatLabel(status)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {kinds ? (
          <label className="fin-field">
            <span>Transaction type</span>
            <select
              value={draft.kind ?? ''}
              onChange={(event) => update('kind', event.target.value)}
            >
              <option value="">All types</option>
              {Object.entries(kinds).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {settlement ? (
          <label className="fin-field">
            <span>Settlement status</span>
            <select
              value={draft.settlementStatus ?? ''}
              onChange={(event) => update('settlementStatus', event.target.value)}
            >
              <option value="">All statuses</option>
              {settlementStatuses.map((value) => (
                <option key={value} value={value}>
                  {statusNames[value] ?? formatLabel(value)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      <div className="fin-actions">
        <button type="submit" className="fin-btn" disabled={invalidRange}>
          Apply Filters
        </button>
        <button
          type="button"
          className="fin-btn fin-btn-text"
          onClick={() => {
            const scope = { lodgeId: initial.lodgeId, receivableOnly: initial.receivableOnly };
            setDraft(scope);
            onApply(scope);
          }}
        >
          Clear Filters
        </button>
      </div>
      {invalidRange ? <p role="alert">Choose an end date on or after the start date.</p> : null}
    </form>
  );
}

export function downloadCsv(filename: string, rows: (string | number | null)[][]) {
  const csv = rows
    .map((row) =>
      row
        .map((value) => {
          const text = String(value ?? '');
          const safe =
            typeof value === 'string' &&
            /^\s*[=+@\-\t\r]/u.test(text) &&
            !/^-\d+(\.\d+)?$/.test(text)
              ? "'" + text
              : text;
          return `"${safe.replaceAll('"', '""')}"`;
        })
        .join(','),
    )
    .join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function FinanceExport<T>({
  filename,
  fetchPage,
  headings,
  cells,
  label = 'Export',
}: {
  filename: string;
  fetchPage: (page: number, limit: number) => Promise<FinancePage<T>>;
  headings: string[];
  cells: (row: T) => (string | number | null)[];
  label?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  async function run() {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      const size = 100;
      const first = await fetchPage(1, size);
      const rows = first.items.map(cells);
      for (let page = 2; page <= Math.ceil(first.totalItems / size); page++) {
        rows.push(...(await fetchPage(page, size)).items.map(cells));
      }
      downloadCsv(filename, [headings, ...rows]);
    } catch (problem) {
      setError(financeError(problem, 'The report could not be downloaded.'));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return (
    <div>
      <button
        className="fin-btn fin-btn-outline"
        type="button"
        disabled={busy}
        onClick={() => void run()}
      >
        {busy ? 'Preparing…' : label}
      </button>
      {error ? (
        <p className="error-banner" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function FinanceDialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => {
      element?.close();
    };
  }, []);
  return (
    <dialog
      aria-label={title}
      className={styles.dialog}
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2>{title}</h2>
        <button type="button" className="fin-btn fin-btn-text" onClick={onClose}>
          Close
        </button>
      </header>
      {children}
    </dialog>
  );
}
