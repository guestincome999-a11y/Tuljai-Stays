/** Decisions require a complete order snapshot; an individual failed attempt is insufficient. */
export function resolveGatewayPayment(
  order: {
    id: string;
    amount: number;
    currency: string;
    amount_paid: number;
    status: string;
    attempts?: number;
  },
  payments: Array<{
    id: string;
    order_id: string;
    amount: number;
    currency: string;
    status: string;
    captured: boolean;
    error_reason?: string | null;
  }>,
  expected: { orderId: string; amount: number; currency: string; expired: boolean },
):
  | 'CREATED'
  | 'SUCCESS'
  | 'FAILED'
  | 'EXPIRED'
  | 'AUTHORIZED'
  | 'PENDING'
  | 'RECONCILIATION_REQUIRED'
  | 'REFUNDED' {
  if (
    order.id !== expected.orderId ||
    order.amount !== expected.amount ||
    order.currency !== expected.currency ||
    !Number.isInteger(order.amount_paid) ||
    order.amount_paid < 0 ||
    payments.some(
      (p) =>
        p.order_id !== order.id || p.currency !== expected.currency || p.amount !== expected.amount,
    ) ||
    new Set(payments.map((p) => p.id)).size !== payments.length
  )
    return 'RECONCILIATION_REQUIRED';
  const captured = payments.filter((p) => p.status === 'captured' && p.captured);
  if (captured.length === 1 && order.status === 'paid' && order.amount_paid === expected.amount)
    return 'SUCCESS';
  if (
    payments.some((p) => p.status === 'refunded') &&
    payments.every((p) => ['refunded', 'failed'].includes(p.status)) &&
    order.amount_paid === expected.amount
  )
    return 'REFUNDED';
  if (order.amount_paid > 0 || order.status === 'paid' || payments.some((p) => p.captured))
    return 'RECONCILIATION_REQUIRED';
  if (order.attempts !== payments.length) return 'RECONCILIATION_REQUIRED';
  if (payments.some((p) => p.status === 'authorized')) return 'AUTHORIZED';
  if (payments.some((p) => p.status !== 'failed')) return 'PENDING';
  if (payments.some((p) => /time.?out|timed.?out|pending|processing/i.test(p.error_reason ?? '')))
    return 'RECONCILIATION_REQUIRED';
  if (payments.length > 0) return 'FAILED';
  if (expected.expired && order.status === 'created' && order.attempts === 0) return 'EXPIRED';
  return order.status === 'created' ? 'CREATED' : 'RECONCILIATION_REQUIRED';
}

export const UNRESOLVED_PAYMENT_STATUSES = ['PENDING', 'RECOVERY_REQUIRED'];
