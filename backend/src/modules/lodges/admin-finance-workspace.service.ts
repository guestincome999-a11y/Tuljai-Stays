import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  AdminFinanceBooking,
  AdminFinanceBookingDetail,
  FinanceJournalEntry,
  FinancePage,
  FinanceTrend,
  OwnerPayoutAccount,
  OwnerPayoutRecord,
} from '@tuljai/types';

import { PrismaService } from '../prisma/prisma.service';

import {
  cancellationFinanceJoin,
  financePaymentStatus,
  unallocatedOnlinePaise,
} from './cancellation-finance';
import { AdminFinanceQueryDto } from './dto/admin-finance-query.dto';

export const bookingMode = Prisma.sql`COALESCE(b.payment_snapshot->>'mode',
  CASE WHEN b.payment_status='PAY_AT_LODGE' THEN 'PAY_AT_LODGE'
       WHEN b.advance_amount>0 THEN 'PARTIAL' ELSE 'ONLINE' END)`;

export const remainingAtLodge = (offline: Prisma.Sql) => Prisma.sql`CASE
  WHEN b.status IN ('CANCELLED','REJECTED','EXPIRED','NO_SHOW') THEN 0
  WHEN b.payment_snapshot IS NOT NULL THEN GREATEST(COALESCE((b.payment_snapshot->>'lodgeAmount')::numeric,0)-${offline},0)
  WHEN b.payment_status='PAY_AT_LODGE' THEN GREATEST(COALESCE(b.total_amount,0)-${offline},0)
  ELSE COALESCE(b.balance_amount,0) END`;

const bookingDay = Prisma.sql`(b.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date`;
const eventDay = Prisma.sql`(occurred_at AT TIME ZONE 'Asia/Kolkata')::date`;
const entryStatus = Prisma.sql`CASE
  WHEN kind='BOOKING_CANCELLED' THEN 'CANCELLED'
  WHEN kind IN ('RECOVERY_DUE','UNALLOCATED_OWNER_TRANSFER','UNALLOCATED_COMMISSION_PAYMENT') THEN 'REVIEW_REQUIRED'
  ELSE 'POSTED' END`;
const settlementState = Prisma.sql`CASE
  WHEN f.payable_paise<0 THEN 'RECOVERY_REQUIRED'
  WHEN NOT f.eligible AND ${unallocatedOnlinePaise}>0 THEN 'HELD_FOR_REVIEW'
  WHEN f.partial_set_off_paise>0 AND f.payable_paise=0 THEN 'SETTLED'
  WHEN f.settled_paise>0 AND f.payable_paise>0 THEN 'PARTIALLY_SETTLED'
  WHEN f.settled_paise>0 THEN 'SETTLED'
  WHEN f.payable_paise=0 THEN 'NOT_PAYABLE' ELSE 'UNSETTLED' END`;
const payoutCommission = Prisma.sql`CASE
  WHEN f.gross_paise>0 AND NOT f.separate_partial_commission THEN f.pending_paise ELSE 0 END`;
// Mirror the existing settlement account's payee selection for the directory display.
// The settlement API remains responsible for locking and authorizing the actual payee.
const payoutOwner = Prisma.sql`
  SELECT candidate.owner_name FROM (
    SELECT lo.owner_name,u.id,lo.is_primary,COUNT(*) OVER () AS owners,
      COUNT(*) FILTER(WHERE lo.is_primary) OVER () AS primary_owners
    FROM lodge_owners lo JOIN users u ON u.id=lo.user_id
    WHERE lo.lodge_id=l.id AND lo.member_type='OWNER' AND lo.is_active AND lo.deleted_at IS NULL
      AND u.is_active AND u.deleted_at IS NULL AND 'OWNER'=ANY(u.roles)
  ) candidate
  WHERE candidate.id=l.owner_user_id OR (l.owner_user_id IS NULL AND
    (candidate.owners=1 OR (candidate.is_primary AND candidate.primary_owners=1)))`;
const istDateRange = (day: Prisma.Sql, query: AdminFinanceQueryDto) => {
  const from = query.day ?? query.startDate;
  const to = query.day ?? query.endDate;
  if (from && to && from.slice(0, 10) > to.slice(0, 10))
    throw new BadRequestException('End date must be on or after the start date.');
  return Prisma.sql`AND (${from ?? null}::date IS NULL OR ${day}>=${from ?? null}::date)
    AND (${to ?? null}::date IS NULL OR ${day}<=${to ?? null}::date)`;
};
const matches = (columns: Prisma.Sql, query: AdminFinanceQueryDto) =>
  query.search?.trim()
    ? Prisma.sql`AND strpos(lower(${columns}),lower(${query.search.trim()}))>0`
    : Prisma.empty;

const payoutPositions = Prisma.sql`
  WITH unallocated AS (
    SELECT s.lodge_id,SUM(ROUND(s.amount*100)-COALESCE(a.allocated,0)) AS paise
    FROM active_lodge_revenue_settlements s LEFT JOIN LATERAL (
      SELECT SUM(a.amount_paise) AS allocated FROM lodge_revenue_settlement_allocations a WHERE a.settlement_id=s.id
    ) a ON true GROUP BY s.lodge_id
  ), payout_positions AS (
    SELECT f.lodge_id,
      SUM(f.payable_paise)-COALESCE(u.paise,0) AS payable,
      SUM(${payoutCommission}) AS commission
    FROM lodge_booking_financials f LEFT JOIN unallocated u ON u.lodge_id=f.lodge_id
    GROUP BY f.lodge_id,u.paise
  )`;

@Injectable()
export class AdminFinanceWorkspaceService {
  public constructor(private readonly prisma: PrismaService) {}

  private async readPage<T>(
    query: AdminFinanceQueryDto,
    items: Prisma.Sql,
    count: Prisma.Sql,
  ): Promise<FinancePage<T>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 30;
    const [rows, [total]] = await this.prisma.$transaction(
      [
        this.prisma.$queryRaw<T[]>`${items} LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
        this.prisma.$queryRaw<{ count: number }[]>`${count}`,
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    return { items: rows, page, totalItems: total!.count };
  }

  public async payoutTotal() {
    const [row] = await this.prisma.$queryRaw<{ payable: string }[]>`
      ${payoutPositions}
      SELECT (COALESCE(SUM(p.payable) FILTER(WHERE p.payable>0),0)/100.0)::numeric(18,2)::text AS payable
      FROM payout_positions p JOIN lodges l ON l.id=p.lodge_id WHERE l.deleted_at IS NULL`;
    return row!;
  }

  public pendingPayouts(query: AdminFinanceQueryDto) {
    const from = Prisma.sql`FROM payout_positions p JOIN lodges l ON l.id=p.lodge_id
      LEFT JOIN LATERAL (${payoutOwner}) o ON true
      WHERE l.deleted_at IS NULL AND p.payable>0
      ${matches(Prisma.sql`concat_ws(' ',l.name,o.owner_name)`, query)}`;
    return this.readPage<OwnerPayoutAccount>(
      query,
      Prisma.sql`${payoutPositions}
      SELECT l.id AS "lodgeId",l.name AS "lodgeName",o.owner_name AS "ownerName",
        ((p.payable+p.commission)/100.0)::numeric(18,2)::text AS "beforeCommission",
        (p.commission/100.0)::numeric(18,2)::text AS "commissionApplied",
        (p.payable/100.0)::numeric(18,2)::text AS payable
      ${from} ORDER BY p.payable DESC,l.id`,
      Prisma.sql`${payoutPositions} SELECT COUNT(*)::int AS count ${from}`,
    );
  }

  public completedPayouts(query: AdminFinanceQueryDto) {
    const ownerName = Prisma.sql`COALESCE(NULLIF(owner.display_name,''), recorded_owner.owner_name,
      CASE WHEN s.destination_owner_id IS NULL THEN current_owner.owner_name END)`;
    const from = Prisma.sql`FROM lodge_revenue_settlement_history s JOIN lodges l ON l.id=s.lodge_id
      LEFT JOIN users owner ON owner.id=s.destination_owner_id
      LEFT JOIN lodge_owners recorded_owner ON recorded_owner.lodge_id=l.id AND recorded_owner.user_id=s.destination_owner_id
      LEFT JOIN LATERAL (${payoutOwner}) current_owner ON true
      LEFT JOIN users a ON a.id=s.settled_by_user_id
      WHERE true ${matches(Prisma.sql`concat_ws(' ',l.name,${ownerName},s.reference)`, query)}`;
    return this.readPage<OwnerPayoutRecord>(
      query,
      Prisma.sql`SELECT s.id,l.id AS "lodgeId",l.name AS "lodgeName",
      ${ownerName} AS "ownerName",s.amount::text,
      s.commission_deducted::text AS "commissionDeducted",s.reference,s.settled_at AS "settledAt",
      s.payment_method AS "paymentMethod",s.bank_name AS "bankName",s.account_last4 AS "accountLast4",
      s.notes,a.display_name AS "recordedBy",s.status::text,s.masked_upi_id AS "maskedUpiId",s.provider_payout_id AS "providerPayoutId"
      ${from} ORDER BY s.settled_at DESC,s.id`,
      Prisma.sql`SELECT COUNT(*)::int AS count ${from}`,
    );
  }

  public async trend(query: AdminFinanceQueryDto): Promise<FinanceTrend> {
    const where = Prisma.sql`FROM lodge_booking_financials f JOIN bookings b ON b.id=f.booking_id
      WHERE b.deleted_at IS NULL ${istDateRange(bookingDay, query)}`;
    const [daily, modes] = await this.prisma.$transaction(
      [
        this.prisma.$queryRaw<FinanceTrend['daily']>`
        SELECT ${bookingDay}::text AS date,(SUM(f.eligible_generated_paise)/100.0)::numeric(18,2)::text AS revenue
        ${where} GROUP BY 1 ORDER BY 1`,
        this.prisma.$queryRaw<FinanceTrend['modes']>`
        SELECT ${bookingMode} AS mode,COUNT(*)::int AS bookings,
          (SUM(f.eligible_generated_paise)/100.0)::numeric(18,2)::text AS revenue
        ${where} AND f.eligible_generated_paise>0 GROUP BY 1`,
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    return { daily, modes };
  }

  private bookingWhere(query: AdminFinanceQueryDto, id?: string) {
    return Prisma.sql`FROM lodge_booking_financials f JOIN bookings b ON b.id=f.booking_id
      JOIN lodges lo ON lo.id=f.lodge_id LEFT JOIN lodge_commission_ledger l ON l.booking_id=b.id
      ${cancellationFinanceJoin}
      WHERE (b.deleted_at IS NULL OR (${Boolean(id)} AND EXISTS(SELECT 1 FROM lodge_financial_entries e WHERE e.booking_id=b.id)))
      AND (${id ?? null}::uuid IS NULL OR b.id=${id ?? null}::uuid)
      AND (${query.lodgeId ?? null}::uuid IS NULL OR f.lodge_id=${query.lodgeId ?? null}::uuid)
      AND (${query.mode ?? null}::text IS NULL OR ${bookingMode}=${query.mode ?? null})
      AND (${query.status ?? null}::text IS NULL OR ${financePaymentStatus}=${query.status ?? null})
      AND (${query.bookingStatus ?? null}::text IS NULL OR b.status::text=${query.bookingStatus ?? null})
      AND (${query.settlementStatus ?? null}::text IS NULL OR ${settlementState}=${query.settlementStatus ?? null})
      ${query.receivableOnly ? Prisma.sql`AND f.payable_paise>0` : Prisma.empty}
      ${istDateRange(bookingDay, query)}
      ${matches(Prisma.sql`concat_ws(' ',b.id,b.booking_code,b.guest_name,lo.name)`, query)}`;
  }

  private bookingSelect(detail: boolean) {
    return Prisma.sql`
      SELECT b.id AS "bookingId",b.booking_code AS "bookingCode",b.guest_name AS "guestName",lo.id AS "lodgeId",lo.name AS "lodgeName",
        b.created_at AT TIME ZONE 'UTC' AS "createdAt",b.check_in_date::text AS "checkInDate",b.check_out_date::text AS "checkOutDate",
        ${financePaymentStatus} AS "paymentStatus",b.status::text AS status,${bookingMode} AS "paymentMode",
        ${settlementState} AS "settlementStatus",b.total_amount::text AS "totalAmount",l.base_amount::text AS "commissionBase",
        (f.online_paise/100.0)::numeric(16,2)::text AS gross,
        (f.online_paise/100.0)::numeric(16,2)::text AS "onlineCollected",
        (f.offline_paise/100.0)::numeric(16,2)::text AS "lodgeCollected",
        ((f.online_paise+f.offline_paise)/100.0)::numeric(16,2)::text AS "totalCollected",
        ((f.online_paise+f.offline_paise-f.refund_paise)/100.0)::numeric(16,2)::text AS received,
        ${remainingAtLodge(Prisma.sql`(f.offline_paise/100.0)`)}::text AS "remainingAtLodge",
        ((f.payable_paise+${payoutCommission})/100.0)::numeric(16,2)::text AS "ownerBeforeCommission",
        (f.generated_paise/100.0)::numeric(16,2)::text AS generated,
        (f.adjustment_paise/100.0)::numeric(16,2)::text AS adjustments,
        (CASE WHEN NOT f.eligible THEN ${unallocatedOnlinePaise} ELSE 0 END/100.0)::numeric(16,2)::text AS held,
        (cancellation.retained_paise/100.0)::numeric(16,2)::text AS "cancellationRevenue",
        ((f.deducted_paise-f.offset_paise-f.partial_set_off_paise)/100.0)::numeric(16,2)::text AS "commissionPaidSeparately",
        (f.offset_paise/100.0)::numeric(16,2)::text AS "commissionOffset",
        (f.partial_set_off_paise/100.0)::numeric(16,2)::text AS "commissionSetOff",
        (CASE WHEN f.eligible THEN f.online_paise+f.offline_paise-f.refund_paise ELSE 0 END/100.0)::numeric(16,2)::text AS "eligibleReceived",
        (f.eligible_generated_paise/100.0)::numeric(16,2)::text AS "eligibleGenerated",
        ((f.commission_paise-f.reversal_paise)/100.0)::numeric(16,2)::text AS "commissionEarned",
        l.commission_type AS "commissionType",l.commission_rate_percent::text AS "commissionRate",l.commission_fixed_amount::text AS "commissionFixed",
        (f.commission_paise/100.0)::numeric(16,2)::text AS commission,
        (f.deducted_paise/100.0)::numeric(16,2)::text AS deducted,
        (f.pending_paise/100.0)::numeric(16,2)::text AS pending,
        (f.refund_paise/100.0)::numeric(16,2)::text AS refunds,
        (f.reversal_paise/100.0)::numeric(16,2)::text AS reversals,
        (f.settled_paise/100.0)::numeric(16,2)::text AS settled,
        (f.payable_paise/100.0)::numeric(16,2)::text AS payable, '[]'::jsonb AS "ownerIds",
        ${
          detail
            ? Prisma.sql`
          COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'reference',s.reference,'amountPaise',a.amount_paise::text,'settledAt',s.settled_at) ORDER BY s.settled_at,s.id)
            FROM lodge_revenue_settlement_allocations a JOIN active_lodge_revenue_settlements s ON s.id=a.settlement_id WHERE a.booking_id=b.id),'[]')
          `
            : Prisma.sql`'[]'::jsonb`
        } AS "settlementReferences",
        ${
          detail
            ? Prisma.sql`
          COALESCE((SELECT jsonb_agg(jsonb_build_object('id',e.id,'kind',e.kind,'amountPaise',e.amount_paise::text,'sourceType',e.source_type,
            'sourceId',e.source_id,'originalEntryId',e.original_entry_id,'occurredAt',e.occurred_at) ORDER BY e.occurred_at,e.id)
            FROM lodge_financial_entries e WHERE e.booking_id=b.id),'[]')
          `
            : Prisma.sql`'[]'::jsonb`
        } AS entries`;
  }

  public bookings(query: AdminFinanceQueryDto) {
    const where = this.bookingWhere(query);
    return this.readPage<AdminFinanceBooking>(
      query,
      Prisma.sql`${this.bookingSelect(false)}
      ${where} ORDER BY b.created_at DESC,b.id DESC`,
      Prisma.sql`SELECT COUNT(*)::int AS count ${where}`,
    );
  }

  public async booking(id: string): Promise<AdminFinanceBookingDetail> {
    return this.prisma.$transaction(
      async (tx) => {
        const [booking] = await tx.$queryRaw<AdminFinanceBooking[]>`${this.bookingSelect(true)}
        ${this.bookingWhere(new AdminFinanceQueryDto(), id)}`;
        if (!booking) throw new NotFoundException('Booking financial records were not found.');
        const [timeline, payments, refundRecords] = await Promise.all([
          tx.$queryRaw<
            AdminFinanceBookingDetail['timeline']
          >`SELECT id,action,from_status::text AS "from",
          to_status::text AS "to",created_at AT TIME ZONE 'UTC' AS date FROM booking_history
          WHERE booking_id=${id}::uuid ORDER BY created_at,id`,
          tx.$queryRaw<AdminFinanceBookingDetail['payments']>`SELECT id,
          COALESCE(provider_payment_id,provider_reference) AS reference,provider_order_id AS "orderId",
          COALESCE(paid_at,created_at) AS date,method,status,amount::text FROM payment_collections
          WHERE booking_id=${id}::uuid ORDER BY date,id`,
          tx.$queryRaw<AdminFinanceBookingDetail['refundRecords']>`SELECT id,reference,status::text,
          amount AS "amountPaise",COALESCE(processed_at,initiated_at,created_at) AS date FROM booking_refunds
          WHERE booking_id=${id}::uuid ORDER BY date,id`,
        ]);
        return { ...booking, timeline, payments, refundRecords };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  public journal(query: AdminFinanceQueryDto) {
    const journal = Prisma.sql`WITH journal AS (
      SELECT e.id,e.booking_id,b.booking_code,b.lodge_id,l.name AS lodge_name,b.guest_name,
        CASE WHEN e.kind='COMMISSION_RECEIVED' AND c.payment_method='REVENUE_OFFSET' THEN 'COMMISSION_OFFSET' ELSE e.kind END AS kind,e.amount_paise,
        ${bookingMode} AS mode,COALESCE(p.provider_payment_id,p.provider_reference,r.reference,s.reference,c.reference,a.reference) AS reference,
        e.source_id,e.source_type,e.original_entry_id,e.occurred_at
      FROM lodge_financial_entries e JOIN bookings b ON b.id=e.booking_id JOIN lodges l ON l.id=b.lodge_id
      LEFT JOIN payment_collections p ON e.source_type='payment_collection' AND e.source_id=p.id
      LEFT JOIN booking_refunds r ON e.source_type='booking_refund' AND e.source_id=r.id
      LEFT JOIN lodge_revenue_settlement_allocations sa ON e.source_type='revenue_allocation' AND e.source_id=sa.id
      LEFT JOIN active_lodge_revenue_settlements s ON s.id=sa.settlement_id
      LEFT JOIN lodge_commission_settlement_allocations ca ON e.source_type='commission_allocation' AND e.source_id=ca.id
      LEFT JOIN lodge_commission_settlements c ON c.id=ca.settlement_id
      LEFT JOIN lodge_financial_adjustments a ON e.source_type='financial_adjustment' AND e.source_id=a.id
      WHERE NOT EXISTS(SELECT 1 FROM finance_trash t WHERE t.booking_id=b.id AND t.restored_at IS NULL)
      UNION ALL
      SELECT s.id,NULL,NULL,s.lodge_id,l.name,NULL,'UNALLOCATED_OWNER_TRANSFER',
        ROUND(s.amount*100)::bigint-COALESCE(a.allocated,0),NULL,s.reference,s.id,'revenue_settlement',NULL,s.settled_at
      FROM active_lodge_revenue_settlements s JOIN lodges l ON l.id=s.lodge_id LEFT JOIN LATERAL (
        SELECT SUM(amount_paise)::bigint AS allocated FROM lodge_revenue_settlement_allocations WHERE settlement_id=s.id
      ) a ON true WHERE ROUND(s.amount*100)>COALESCE(a.allocated,0)
      UNION ALL
      SELECT s.id,NULL,NULL,s.lodge_id,l.name,NULL,'UNALLOCATED_COMMISSION_PAYMENT',
        ROUND(s.amount*100)::bigint-COALESCE(a.allocated,0),NULL,s.reference,s.id,'commission_settlement',NULL,s.settled_at
      FROM lodge_commission_settlements s JOIN lodges l ON l.id=s.lodge_id LEFT JOIN LATERAL (
        SELECT SUM(ROUND(amount*100))::bigint AS allocated FROM lodge_commission_settlement_allocations WHERE settlement_id=s.id
      ) a ON true WHERE ROUND(s.amount*100)>COALESCE(a.allocated,0)
    )`;
    const where = Prisma.sql`FROM journal WHERE (${query.lodgeId ?? null}::uuid IS NULL OR lodge_id=${query.lodgeId ?? null}::uuid)
      AND (${query.mode ?? null}::text IS NULL OR mode=${query.mode ?? null})
      AND (${query.status ?? null}::text IS NULL OR ${entryStatus}=${query.status ?? null})
      AND (${query.kind ?? null}::text IS NULL OR kind=${query.kind ?? null})
      ${istDateRange(eventDay, query)}
      ${matches(Prisma.sql`concat_ws(' ',id,booking_code,guest_name,lodge_name,reference,source_id)`, query)}`;
    return this.readPage<FinanceJournalEntry>(
      query,
      Prisma.sql`${journal}
      SELECT id,booking_id AS "bookingId",booking_code AS "bookingCode",lodge_id AS "lodgeId",
        lodge_name AS "lodgeName",guest_name AS "guestName",kind,${entryStatus} AS status,amount_paise::text AS "amountPaise",
        mode,reference,source_id AS "sourceId",source_type AS "sourceType",original_entry_id AS "originalEntryId",
        occurred_at AS "occurredAt" ${where} ORDER BY occurred_at DESC,id DESC`,
      Prisma.sql`${journal} SELECT COUNT(*)::int AS count ${where}`,
    );
  }
}
