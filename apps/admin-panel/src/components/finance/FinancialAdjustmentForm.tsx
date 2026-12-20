'use client';

import type { LodgeFinancialBooking } from '@tuljai/types';
import { useRef, useState } from 'react';

import { apiClient } from '../../api/client';

export function FinancialAdjustmentForm({
  booking,
  onSaved,
}: {
  booking: LodgeFinancialBooking;
  onSaved: () => void;
}) {
  const [amount, setAmount] = useState('');
  const [direction, setDirection] = useState('DEBIT');
  const [original, setOriginal] = useState(booking.entries[0]?.id ?? '');
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null);
  async function submit() {
    if (running.current) return;
    if (
      !/^\d+(\.\d{1,2})?$/u.test(amount) ||
      reason.trim().length < 5 ||
      !reference.trim() ||
      !original
    ) {
      setError(
        'Enter an amount with up to two decimals, an original entry, a reason and a transaction reference.',
      );
      return;
    }
    const [whole, fraction = ''] = amount.split('.');
    const minor = BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0'));
    if (minor <= 0n || minor > 2147483647n) {
      setError('Enter a positive amount up to ₹2,14,74,836.47.');
      return;
    }
    const payload = {
      originalEntryId: original,
      direction,
      amountPaise: Number(minor),
      reason: reason.trim(),
      reference: reference.trim(),
    };
    const fingerprint = JSON.stringify(payload);
    if (attempt.current?.fingerprint !== fingerprint)
      attempt.current = { fingerprint, key: crypto.randomUUID() };
    running.current = true;
    setBusy(true);
    setError('');
    try {
      await apiClient.post(`/admin/finance/bookings/${booking.bookingId}/adjustments`, {
        ...payload,
        idempotencyKey: attempt.current.key,
      });
      attempt.current = null;
      onSaved();
    } catch (problem) {
      setError(
        problem instanceof Error ? problem.message : 'The adjustment could not be recorded.',
      );
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return (
    <details>
      <summary>Record linked adjustment or recovery</summary>
      <div className="fin-form">
        <label className="fin-field">
          <span>Original transaction</span>
          <select value={original} onChange={(e) => setOriginal(e.target.value)}>
            {booking.entries.map((e) => (
              <option key={e.id} value={e.id}>
                {e.kind.replaceAll('_', ' ')} · {e.id}
              </option>
            ))}
          </select>
        </label>
        <label className="fin-field">
          <span>Balance change</span>
          <select value={direction} onChange={(e) => setDirection(e.target.value)}>
            <option value="DEBIT">Deduct from lodge payable</option>
            <option value="CREDIT">Credit lodge / recovery received</option>
          </select>
        </label>
        <label className="fin-field">
          <span>Amount (₹)</span>
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label className="fin-field">
          <span>Reason</span>
          <input value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
        </label>
        <label className="fin-field">
          <span>Transaction reference</span>
          <input value={reference} maxLength={200} onChange={(e) => setReference(e.target.value)} />
        </label>
      </div>
      {error ? (
        <p className="error-banner" role="alert">
          {error}
        </p>
      ) : null}
      <button type="button" className="fin-btn" disabled={busy} onClick={() => void submit()}>
        {busy ? 'Recording…' : 'Record adjustment'}
      </button>
    </details>
  );
}
