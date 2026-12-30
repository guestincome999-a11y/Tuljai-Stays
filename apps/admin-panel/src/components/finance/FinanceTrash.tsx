'use client';

import { useCallback, useEffect, useState } from 'react';

import { apiClient } from '../../api/client';

import { formatMoney } from './FinanceUi';

interface TrashItem {
  id: string;
  type: string;
  reference: string;
  lodgeName: string;
  amount: string;
  archivedAt: string;
  reason: string;
}

export function FinanceTrash() {
  const [items, setItems] = useState<TrashItem[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiClient.get<{ items: TrashItem[]; totalItems: number }>(
        '/admin/finance/trash',
        { params: { page, limit: 30 } },
      );
      setItems(data.items);
      setTotal(data.totalItems);
      setError('');
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Trash could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [page]);
  useEffect(() => {
    void load();
  }, [load]);
  async function restore(id: string) {
    if (!window.confirm('Restore this test record? Its amounts will return to active totals.'))
      return;
    setBusy(id);
    try {
      await apiClient.post(`/admin/finance/trash/${id}/restore`, {});
      await load();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Restore failed.');
    } finally {
      setBusy(null);
    }
  }
  return (
    <>
      <p className="fin-sub">
        Test records in Trash are excluded from active bookings and financial totals. Original
        payments and audit history are kept.
      </p>
      {error ? (
        <div className="error-banner" role="alert">
          {error}{' '}
          <button className="fin-btn fin-btn-outline" type="button" onClick={() => void load()}>
            Retry
          </button>
        </div>
      ) : null}
      {loading ? (
        <div className="fin-skeleton" role="status" aria-label="Loading archived records" />
      ) : !error || items.length ? (
        <>
          <div className="fin-scroll">
            <table className="fin-table">
              <thead>
                <tr>
                  <th>Record</th>
                  <th>Lodge</th>
                  <th>Amount</th>
                  <th>Reason</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td>
                      {item.type === 'BOOKING' ? 'Booking' : 'Payout'} · {item.reference}
                      <br />
                      <small>{new Date(item.archivedAt).toLocaleString()}</small>
                    </td>
                    <td>{item.lodgeName}</td>
                    <td>{formatMoney(item.amount)}</td>
                    <td>{item.reason}</td>
                    <td>
                      <button
                        className="fin-btn"
                        disabled={busy !== null}
                        onClick={() => void restore(item.id)}
                      >
                        {busy === item.id ? 'Restoring…' : 'Restore'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!items.length ? <p className="fin-empty">Trash is empty.</p> : null}
          </div>
          <div className="fin-pager">
            <button className="fin-btn" disabled={page === 1} onClick={() => setPage((p) => p - 1)}>
              Previous
            </button>
            <span>{total} records</span>
            <button
              className="fin-btn"
              disabled={page * 30 >= total}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </button>
          </div>
        </>
      ) : null}
    </>
  );
}
