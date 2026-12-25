'use client';

import type { PaymentConfiguration } from '@tuljai/types';
import { isApplicationError } from '@tuljai/utils';
import { useCallback, useEffect, useState } from 'react';

import { apiClient } from '../../api/client';
import { useAdminAuth } from '../../auth/AdminAuthProvider';
import { hasPermission } from '../../permissions/permissions';

import styles from './PaymentManagement.module.css';

interface ConfigurationChange {
  id: string;
  actorUserId: string | null;
  createdAt: string;
  metadata: {
    previous: PaymentConfiguration;
    next: PaymentConfiguration;
    changeDescription: string;
  };
}

export function PaymentManagement() {
  const auth = useAdminAuth();
  const canManage = hasPermission(auth.permissions, 'settings.manage');
  const [draft, setDraft] = useState<PaymentConfiguration | null>(null);
  const [history, setHistory] = useState<ConfigurationChange[]>([]);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const config = await apiClient.get<PaymentConfiguration>('/settings/payment-configuration');
      setDraft(config);
    } catch (cause) {
      setDraft(null);
      setError(
        isApplicationError(cause) && cause.details.statusCode === 404
          ? 'Payment configuration is unavailable. The backend payment-management update must be deployed before these controls can be used.'
          : 'Payment configuration could not be loaded. Refresh to try again.',
      );
    } finally {
      setLoading(false);
    }
  }, []);
  const loadHistory = useCallback(async () => {
    setHistoryError(null);
    try {
      setHistory(
        await apiClient.get<ConfigurationChange[]>('/admin/payment-configuration/history'),
      );
    } catch {
      setHistoryError(
        'Configuration history could not be loaded. Payment controls remain available.',
      );
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (canManage) void loadHistory();
  }, [canManage, loadHistory]);

  async function save() {
    if (!draft || saving || loading || !canManage) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const saved = await apiClient.request<PaymentConfiguration>('/admin/payment-configuration', {
        method: 'PATCH',
        body: {
          fullOnlineEnabled: draft.fullOnlineEnabled,
          payAtLodgeEnabled: draft.payAtLodgeEnabled,
          partialBookingEnabled: draft.partialBookingEnabled,
          partialCommissionSetOffEnabled: draft.partialCommissionSetOffEnabled === true,
          partialBookingAdvanceAmount: draft.partialBookingAdvanceAmount,
          partialBookingNonRefundable: true,
          paymentPolicyText: draft.paymentPolicyText,
          configurationVersion: draft.configurationVersion,
          changeDescription: reason.trim(),
        },
      });
      setDraft(saved);
      setReason('');
      setMessage('Payment settings saved. New transactions use this configuration.');
      void loadHistory();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Payment settings could not be saved.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-label="Payment Management" className="panel page-stack">
      <div className="section-header">
        <div>
          <p className="eyebrow">Payment Management</p>
          <h3>Payment controls</h3>
          <p className="muted-copy">Manage all three booking payment modes independently.</p>
        </div>
        <button
          className="button"
          type="button"
          disabled={saving || loading}
          onClick={() => {
            void load();
            if (canManage) void loadHistory();
          }}
        >
          Refresh
        </button>
      </div>
      {error ? (
        <p role="alert" className="error-banner">
          {error}
        </p>
      ) : null}
      {message ? (
        <p role="status" className="success-banner">
          {message}
        </p>
      ) : null}
      <div className="settings-grid">
        {(
          [
            [
              'fullOnlineEnabled',
              'Full Online Payment',
              'Collect the complete booking value using Razorpay.',
            ],
            [
              'payAtLodgeEnabled',
              'Pay at Lodge',
              'Owner approves the request; the guest pays the complete amount at the lodge.',
            ],
            [
              'partialBookingEnabled',
              'Partial Booking Payment',
              'Collect an online advance and the balance at the lodge.',
            ],
          ] as const
        ).map(([key, label, description]) => (
          <article className="settings-card" key={key}>
            <div className={styles.modeHeader}>
              <h4 className={styles.modeTitle}>{label}</h4>
              <button
                type="button"
                role="switch"
                aria-label={label}
                aria-checked={draft?.[key] ?? false}
                data-enabled={draft?.[key] ?? false}
                className={styles.switch}
                disabled={!draft || saving || loading || !canManage}
                onClick={() => {
                  if (draft && canManage) setDraft({ ...draft, [key]: !draft[key] });
                }}
              >
                <span className={styles.switchThumb} />
              </button>
            </div>
            <p className="muted-copy">{description}</p>
            <span className={styles.modeStatus} data-enabled={draft?.[key] ?? false}>
              {draft ? (draft[key] ? 'ON' : 'OFF') : loading ? 'Loading status…' : 'Unavailable'}
            </span>
          </article>
        ))}
      </div>
      {!canManage ? (
        <p className="muted-copy">
          Read-only. An authorized administrator can change payment settings.
        </p>
      ) : null}
      {draft ? (
        <>
          {!draft.fullOnlineEnabled && !draft.payAtLodgeEnabled && !draft.partialBookingEnabled ? (
            <p className="warning-panel">
              All modes are disabled. New online bookings will be unavailable.
            </p>
          ) : null}
          <label className="form-field">
            <span>Partial booking advance amount (₹)</span>
            <input
              type="number"
              min="0.01"
              max="99999999.99"
              step="0.01"
              value={draft.partialBookingAdvanceAmount}
              disabled={saving || loading || !canManage}
              onChange={(event) =>
                setDraft({ ...draft, partialBookingAdvanceAmount: Number(event.target.value) })
              }
            />
            <small>
              Must be greater than zero. Checkout also requires it to be less than the
              server-calculated booking total.
            </small>
          </label>
          <div className={styles.modeHeader}>
            <span>Set off partial payment against TJS commission</span>
            <button
              type="button"
              role="switch"
              className={styles.switch}
              aria-label="Set off partial payment against TJS commission"
              aria-describedby="partial-commission-help"
              data-enabled={draft.partialCommissionSetOffEnabled === true}
              aria-checked={draft.partialCommissionSetOffEnabled === true}
              disabled={!canManage || saving || loading}
              onClick={() =>
                setDraft({
                  ...draft,
                  partialCommissionSetOffEnabled: !draft.partialCommissionSetOffEnabled,
                })
              }
            >
              <span className={styles.switchThumb} />
            </button>
          </div>
          <p id="partial-commission-help">
            When enabled, the online partial payment is allocated to Tuljai Stays commission. The
            amount collected at the lodge is recorded as lodge revenue. Any remaining commission is
            payable by the lodge to TJS.
          </p>
          <label>
            <input type="checkbox" checked readOnly disabled /> Non-refundable advance policy —
            mandatory for voluntary pilgrim cancellations
          </label>
          <label className="form-field">
            <span>Policy disclosure</span>
            <textarea
              rows={4}
              maxLength={4000}
              value={draft.paymentPolicyText}
              disabled={saving || loading || !canManage}
              onChange={(event) => setDraft({ ...draft, paymentPolicyText: event.target.value })}
            />
          </label>
          <p className="muted-copy">
            Lodge, admin, system-error and unavailable-reservation cases continue through the
            existing refund review process. Existing bookings keep their original terms.
          </p>
          <label className="form-field">
            <span>Change description</span>
            <input
              value={reason}
              maxLength={500}
              disabled={saving || loading || !canManage}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <button
            className="button button-primary"
            type="button"
            disabled={
              saving ||
              loading ||
              !canManage ||
              reason.trim().length < 3 ||
              draft.partialBookingAdvanceAmount <= 0 ||
              draft.paymentPolicyText.trim().length < 30
            }
            onClick={() => void save()}
          >
            {saving ? 'Saving…' : 'Save Changes'}
          </button>
          <small>
            Configuration v{draft.configurationVersion} · Policy v{draft.paymentPolicyVersion} ·
            Updated {new Date(draft.updatedAt).toLocaleString('en-IN')} · Admin{' '}
            {draft.updatedBy ?? 'Initial migration'}
          </small>
        </>
      ) : loading ? (
        <p role="status">Loading payment settings…</p>
      ) : null}
      {canManage ? <h3>Configuration history</h3> : null}
      {historyError ? (
        <p role="alert" className="warning-panel">
          {historyError}
        </p>
      ) : null}
      {canManage &&
        history.map((change) => (
          <details key={change.id}>
            <summary>
              v{change.metadata.next.configurationVersion} ·{' '}
              {new Date(change.createdAt).toLocaleString('en-IN')} ·{' '}
              {change.metadata.changeDescription}
            </summary>
            <p>Admin: {change.actorUserId}</p>
            <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {JSON.stringify(
                { previous: change.metadata.previous, next: change.metadata.next },
                null,
                2,
              )}
            </pre>
          </details>
        ))}
    </section>
  );
}
