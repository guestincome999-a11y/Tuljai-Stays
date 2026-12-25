import { Prisma } from '@prisma/client';

// Shared by the owner detail and the admin diary. The view accounts for
// refunds, receipts and settlements from the same ledger used for payouts.
export const partialBookingFinance = Prisma.sql`jsonb_build_object(
  'commissionAmount', ((f.commission_paise-f.reversal_paise)/100.0)::numeric(14,2)::text,
  'commissionSetOff', (f.partial_set_off_paise/100.0)::numeric(14,2)::text,
  'outstandingCommission', (f.pending_paise/100.0)::numeric(14,2)::text,
  'lodgeRevenueCollected', (CASE WHEN f.eligible THEN
    GREATEST(f.online_paise-f.refund_paise-f.partial_set_off_paise,0)+f.offline_paise
    ELSE 0 END/100.0)::numeric(14,2)::text,
  'lodgeSettlementPayable', (GREATEST(f.payable_paise,0)/100.0)::numeric(14,2)::text,
  'netLodgeEntitlement', (CASE WHEN f.eligible THEN
    GREATEST(f.generated_paise-f.refund_paise-(f.commission_paise-f.reversal_paise),0)
    ELSE 0 END/100.0)::numeric(14,2)::text
)`;
