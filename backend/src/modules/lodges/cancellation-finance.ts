import { Prisma } from '@prisma/client';

// Use the policy amount saved for each online collection and the immutable receipt/refund
// entries. A pending refund or an unmatched provider adjustment cannot become revenue.
export const cancellationFinanceJoin = Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT COALESCE(SUM(CASE
        WHEN pc.status='PAID' AND r.status='NOT_REQUIRED' AND r.eligible_amount=0 AND r.amount=0
          THEN receipt.amount_paise
        WHEN pc.status='PAID' AND r.status='PROCESSED' AND r.eligible_amount>0
          AND r.amount=r.eligible_amount AND posted.amount_paise=r.eligible_amount
          THEN GREATEST(receipt.amount_paise-posted.amount_paise,0)
        ELSE 0 END),0)::bigint AS retained_paise,
      COALESCE(BOOL_OR(r.status='FAILED'),false) AS refund_failed,
      COALESCE(BOOL_OR(r.status IN ('PENDING','INITIATED')),false) AS refund_pending
    FROM payment_collections pc
    LEFT JOIN booking_refunds r ON r.collection_id=pc.id
    LEFT JOIN lodge_financial_entries receipt
      ON receipt.kind='ONLINE_RECEIPT' AND receipt.source_type='payment_collection' AND receipt.source_id=pc.id
    LEFT JOIN lodge_financial_entries posted
      ON posted.kind='REFUND' AND posted.source_type='booking_refund' AND posted.source_id=r.id
      AND posted.original_entry_id=receipt.id
    WHERE b.status='CANCELLED' AND b.deleted_at IS NULL AND pc.booking_id=b.id AND pc.method='ONLINE'
  ) cancellation ON true`;

export const unallocatedOnlinePaise = Prisma.sql`
  GREATEST(f.online_paise-f.refund_paise-cancellation.retained_paise,0)`;

export const financePaymentStatus = Prisma.sql`CASE
  WHEN b.status<>'CANCELLED' THEN b.payment_status::text
  WHEN cancellation.refund_failed THEN 'REFUND_FAILED'
  WHEN cancellation.refund_pending THEN 'REFUND_PENDING'
  WHEN ${unallocatedOnlinePaise}>0 AND b.payment_status<>'REFUNDED' THEN 'REFUND_REVIEW_REQUIRED'
  WHEN f.refund_paise>0 OR b.payment_status='REFUNDED' THEN 'REFUNDED'
  WHEN cancellation.retained_paise>0 THEN 'CANCELLATION_CHARGE_RETAINED'
  WHEN f.online_paise=0 AND f.offline_paise=0 THEN 'NOT_REQUIRED'
  ELSE b.payment_status::text END`;
