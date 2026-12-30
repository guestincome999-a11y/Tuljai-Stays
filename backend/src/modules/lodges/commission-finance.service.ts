import { randomUUID } from 'node:crypto';

import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  ForbiddenException,
  Logger,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  AuthenticatedUser,
  LodgeCommissionFinanceReport,
  LodgeCommissionSettlement,
  LodgeCommissionTransaction,
  LodgeRevenueSummary,
  LodgeFinancialPage,
  LodgeFinancialBooking,
  LodgeFinancialSummary,
  OwnerFinancePage,
  OwnerFinanceSummary,
  RevenueSettlementDetail,
  PaymentMonitoring,
} from '@tuljai/types';

import { AuditLogService } from '../../shared/audit/audit-log.service';
import { partialBookingFinance } from '../bookings/partial-booking-finance';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeEventsService } from '../realtime/realtime-events.service';

import { cancellationFinanceJoin, unallocatedOnlinePaise } from './cancellation-finance';
import { CreateCommissionSettlementDto } from './dto/commission-settlement.dto';
import { FinancialAdjustmentDto } from './dto/financial-adjustment.dto';
import { FinancialQueryDto } from './dto/financial-query.dto';
import { CreateRevenueSettlementDto } from './dto/revenue-settlement.dto';
import { paise, rupees } from './finance-money';
import { LodgeAccessService } from './lodge-access.service';
import { SettlementAccountService } from './settlement-account.service';
import { settlementHistoryColumns } from './settlement-history';

@Injectable()
export class LodgeCommissionFinanceService {
  public async paymentMonitoring(page: number, limit: number): Promise<PaymentMonitoring> {
    // Aggregate receipts before joining bookings: one booking never becomes two
    // when an online advance and an offline balance both exist.
    const base = Prisma.sql`WITH receipts AS (
      SELECT booking_id,
        COALESCE(SUM(amount) FILTER (WHERE method='ONLINE' AND status IN ('PAID','REFUNDED')),0) AS online,
        COALESCE(SUM(amount) FILTER (WHERE method='PAY_AT_LODGE' AND status='PAID'),0) AS offline,
        MAX(paid_at) FILTER (WHERE method='PAY_AT_LODGE' AND status='PAID') AS collected_at
      FROM payment_collections GROUP BY booking_id
    ), refunds AS (
      SELECT booking_id, COALESCE(SUM(amount) FILTER (WHERE status='PROCESSED'),0)/100.0 AS refunded,
        string_agg(DISTINCT status::text, ', ') AS refund_status
      FROM booking_refunds GROUP BY booking_id
    ), payments AS (
      SELECT b.*, l.name AS lodge_name,
        COALESCE(b.payment_snapshot->>'mode',CASE WHEN b.payment_status='PAY_AT_LODGE' THEN 'PAY_AT_LODGE' WHEN b.advance_amount>0 THEN 'PARTIAL' ELSE 'ONLINE' END) AS mode,
        COALESCE(r.online,0) AS online, COALESCE(r.offline,0) AS offline, r.collected_at,
        COALESCE(f.refunded,0) AS refunded, f.refund_status,
        CASE WHEN b.status IN ('CANCELLED','REJECTED','EXPIRED','NO_SHOW') THEN 0
          WHEN b.payment_snapshot IS NOT NULL THEN GREATEST(COALESCE((b.payment_snapshot->>'lodgeAmount')::numeric,0)-COALESCE(r.offline,0),0)
          WHEN b.payment_status='PAY_AT_LODGE' THEN GREATEST(COALESCE(b.total_amount,0)-COALESCE(r.offline,0),0)
          ELSE COALESCE(b.balance_amount,0) END AS due,
        CASE WHEN b.status='CANCELLED' AND COALESCE((b.cancellation_policy->>'nonRefundableAdvanceRetained')::numeric,0)>0
          THEN cancellation.retained_paise/100.0 ELSE 0 END AS retained,
        cancellation.retained_paise/100.0 AS cancellation_revenue
      FROM bookings b JOIN lodges l ON l.id=b.lodge_id LEFT JOIN receipts r ON r.booking_id=b.id LEFT JOIN refunds f ON f.booking_id=b.id
      ${cancellationFinanceJoin}
      WHERE b.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM finance_trash ft WHERE ft.booking_id=b.id AND ft.restored_at IS NULL)
    )`;
    return this.prisma.$transaction(
      async (tx) => {
        const [totals] = await tx.$queryRaw<PaymentMonitoring['totals'][]>`${base}
        SELECT COALESCE(SUM(online) FILTER (WHERE mode='ONLINE'),0)::text AS "fullOnlineCollections",
          COALESCE(SUM(online) FILTER (WHERE mode='PARTIAL'),0)::text AS "partialAdvancesReceived",
          COALESCE(SUM(due),0)::text AS "pendingAtLodges",
          COALESCE(SUM(total_amount) FILTER (WHERE mode='PAY_AT_LODGE' AND status NOT IN ('CANCELLED','REJECTED','EXPIRED','NO_SHOW')),0)::text AS "payAtLodgeBookingValue",
          COUNT(*) FILTER (WHERE status NOT IN ('CANCELLED','REJECTED','EXPIRED','NO_SHOW') AND online+offline>=total_amount AND total_amount>0)::int AS "fullyPaidBookings",
          COUNT(*) FILTER (WHERE payment_status='ADVANCE_PAID' AND status NOT IN ('CANCELLED','REJECTED','EXPIRED','NO_SHOW'))::int AS "partiallyPaidBookings",
          COALESCE(SUM(retained),0)::text AS "nonRefundableAdvancesRetained",
          COALESCE(SUM(cancellation_revenue),0)::text AS "cancellationRevenue"
        FROM payments`;
        const bookings = await tx.$queryRaw<PaymentMonitoring['bookings']>`${base}
        SELECT p.id,booking_code AS "bookingCode",lodge_name AS "lodgeName",mode AS "paymentMode",COALESCE(total_amount,0)::text AS "totalAmount",
          online::text AS "onlineReceived", due::text AS "remainingAtLodge",offline::text AS "lodgeCollected",collected_at::text AS "collectionTimestamp",
          a.actor_user_id AS "collectionOwnerId", a.metadata->>'collectorName' AS "collectionOwnerName",p.status::text,p.payment_status::text AS "paymentStatus",
          refunded::text AS "refundedAmount",refund_status AS "refundStatus",retained::text AS "retainedAdvance",
          cancellation_revenue::text AS "cancellationRevenue",
          CASE WHEN p.mode='PARTIAL' AND f.booking_id IS NOT NULL THEN ${partialBookingFinance} END AS "partialFinance",
          i.provider_order_id AS "razorpayOrderId",i.provider_payment_id AS "razorpayPaymentId",i.status::text AS "reconciliationStatus",
          CASE WHEN p.status='CANCELLED' AND online>refunded+cancellation_revenue
            THEN 'Refund or reconciliation outstanding' END AS "allocationStatus"
        FROM payments p LEFT JOIN lodge_booking_financials f ON f.booking_id=p.id
        LEFT JOIN LATERAL (
          SELECT provider_order_id,provider_payment_id,status FROM payment_intents
          WHERE booking_id=p.id ORDER BY created_at DESC LIMIT 1
        ) i ON true
        LEFT JOIN LATERAL (SELECT actor_user_id,metadata FROM audit_logs WHERE entity_id=p.id AND action='PAY_AT_LODGE_COLLECTED' ORDER BY created_at DESC LIMIT 1) a ON true
        ORDER BY p.created_at DESC,p.id LIMIT ${limit} OFFSET ${(page - 1) * limit}`;
        const [count] = await tx.$queryRaw<
          { total: number }[]
        >`SELECT COUNT(*)::int AS total FROM bookings b WHERE b.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM finance_trash ft WHERE ft.booking_id=b.id AND ft.restored_at IS NULL)`;
        const totalItems = count?.total ?? 0;
        if (!totals) throw new InternalServerErrorException('Payment totals unavailable');
        return { totals, bookings, page, totalItems };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  private readonly logger = new Logger(LodgeCommissionFinanceService.name);
  public constructor(
    private readonly auditLogService: AuditLogService,
    private readonly lodgeAccessService: LodgeAccessService,
    private readonly prisma: PrismaService,
    @Optional() private readonly realtimeEventsService: RealtimeEventsService,
    private readonly settlementAccounts: SettlementAccountService,
  ) {}

  private publishFinancialChange(lodgeId: string) {
    try {
      const event = { lodgeId, financialUpdated: true, updatedAt: new Date().toISOString() };
      this.realtimeEventsService?.publishToLodge(lodgeId, 'dashboard:update', event);
      this.realtimeEventsService?.publishToRole('ADMIN', 'dashboard:update', event);
      this.realtimeEventsService?.publishToRole('SUPER_ADMIN', 'dashboard:update', event);
    } catch {
      this.logger.warn(
        'Financial update notification failed; committed ledger state is available on refresh.',
      );
    }
  }

  public async assertReconciled(tx: Prisma.TransactionClient, lodgeId: string) {
    if ((await this.reconciliation(tx, lodgeId)).length)
      throw new BadRequestException(
        'Financial reconciliation requires admin review before a new commission payment.',
      );
  }

  public async revenueSettlementDetail(
    lodgeId: string,
    id: string,
    query: FinancialQueryDto,
    user: AuthenticatedUser,
  ): Promise<RevenueSettlementDetail> {
    await this.lodgeAccessService.assertCanManageLodge(user, lodgeId);
    const result = await this.prisma.$transaction(
      async (tx) => {
        const [settlement] = await tx.$queryRaw<
          Omit<RevenueSettlementDetail, 'bookings' | 'totalItems' | 'page'>[]
        >`
        SELECT id,amount::text,commission_deducted::text AS "commissionDeducted",reference,
          settled_at AS "settledAt",payment_method AS "paymentMethod",${settlementHistoryColumns(user)}
        FROM lodge_revenue_settlement_history WHERE id=${id}::uuid AND lodge_id=${lodgeId}::uuid`;
        if (!settlement) throw new NotFoundException('Revenue settlement not found.');
        const bookings = await tx.$queryRaw<RevenueSettlementDetail['bookings']>`
        SELECT b.id AS "bookingId",b.booking_code AS "bookingCode",a.amount_paise::text AS "amountPaise",
          COALESCE((SELECT SUM(ca.amount) FROM lodge_commission_settlement_allocations ca JOIN lodge_commission_ledger cl ON cl.id=ca.ledger_id
            JOIN active_lodge_revenue_settlements s ON s.commission_settlement_id=ca.settlement_id WHERE s.id=${id}::uuid AND cl.booking_id=b.id),0)::text AS commission
        FROM lodge_revenue_settlement_allocations a JOIN bookings b ON b.id=a.booking_id
        WHERE a.settlement_id=${id}::uuid ORDER BY a.created_at,a.id LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}`;
        const [count] = await tx.$queryRaw<
          { total: number }[]
        >`SELECT COUNT(*)::int AS total FROM lodge_revenue_settlement_allocations WHERE settlement_id=${id}::uuid`;
        return {
          ...settlement,
          bookings,
          totalItems: count!.total,
          page: query.page,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    await this.auditLogService.create({
      action: 'LODGE_REVENUE_SETTLEMENT_VIEWED',
      actorUserId: user.id,
      entityType: 'lodge_revenue_settlement',
      entityId: id,
      metadata: { lodgeId },
    });
    return result;
  }

  public async ownerSummary(
    lodgeId: string,
    user: AuthenticatedUser,
  ): Promise<OwnerFinanceSummary> {
    await this.lodgeAccessService.assertCanManageLodge(user, lodgeId);
    const report = await this.prisma.$transaction(
      async (tx) => {
        const lodge = await tx.lodge.findFirstOrThrow({
          where: { id: lodgeId, deletedAt: null },
          select: { name: true },
        });
        const summary = await this.readFinancialSummary(
          tx,
          Prisma.sql`WHERE f.lodge_id=${lodgeId}::uuid`,
        );
        const issues = await this.reconciliation(tx, lodgeId);
        const [today] = await tx.$queryRaw<
          NonNullable<OwnerFinanceSummary['dashboard']>['todayRevenue'][]
        >`
          WITH day AS (
            SELECT date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AS start
          ), receipts AS (
            SELECT COALESCE(SUM(e.amount_paise) FILTER (WHERE e.kind='ONLINE_RECEIPT'),0) AS online,
              COALESCE(SUM(e.amount_paise) FILTER (WHERE e.kind='OFFLINE_RECEIPT'),0) AS lodge,
              COALESCE(SUM(e.amount_paise) FILTER (WHERE e.kind='REFUND'),0) AS refunds
            FROM bookings b JOIN lodge_financial_entries e ON e.booking_id=b.id CROSS JOIN day
            WHERE b.lodge_id=${lodgeId}::uuid AND b.deleted_at IS NULL
              AND e.kind IN ('ONLINE_RECEIPT','OFFLINE_RECEIPT','REFUND')
              AND e.occurred_at >= (day.start AT TIME ZONE 'Asia/Kolkata')
              AND e.occurred_at < ((day.start + interval '1 day') AT TIME ZONE 'Asia/Kolkata')
              AND NOT EXISTS (
                SELECT 1 FROM finance_trash t WHERE t.booking_id=b.id AND t.restored_at IS NULL
              )
          )
          SELECT (online/100)::numeric(16,2)::text AS online,
            (lodge/100)::numeric(16,2)::text AS "atLodge",
            (refunds/100)::numeric(16,2)::text AS refunds,
            ((online+lodge-refunds)/100)::numeric(16,2)::text AS net
          FROM receipts
        `;
        const [fullOnline] = await tx.$queryRaw<{ amount: string }[]>`
          SELECT (COALESCE(SUM(f.pending_paise),0)/100)::numeric(16,2)::text AS amount
          FROM lodge_booking_financials f JOIN bookings b ON b.id=f.booking_id
          WHERE f.lodge_id=${lodgeId}::uuid AND f.eligible
            AND f.payment_status='FULLY_PAID' AND f.online_paise>=f.generated_paise
            AND f.online_paise>f.refund_paise AND f.offline_paise=0
            AND COALESCE(b.payment_snapshot->>'mode',
              CASE WHEN b.advance_amount>0 THEN 'PARTIAL' ELSE 'ONLINE' END)='ONLINE'
        `;
        const [paid] = await tx.$queryRaw<{ amount: string; lastPaymentAt: string | null }[]>`
        SELECT COALESCE(SUM(a.amount),0)::text AS amount,MAX(s.settled_at)::text AS "lastPaymentAt" FROM lodge_commission_settlements s
        JOIN lodge_commission_settlement_allocations a ON a.settlement_id=s.id JOIN lodge_commission_ledger l ON l.id=a.ledger_id
        JOIN lodge_booking_financials f ON f.booking_id=l.booking_id
        WHERE s.lodge_id=${lodgeId}::uuid AND s.payment_method<>'REVENUE_OFFSET'`;
        return {
          lodgeName: lodge.name,
          dashboard: { todayRevenue: today!, fullOnlineCommissionPending: fullOnline!.amount },
          reconciliation: {
            status: issues.length ? ('REVIEW_REQUIRED' as const) : ('VERIFIED' as const),
            issues,
          },
          summary: {
            bookings: summary.bookings,
            revenue: summary.generated,
            commission: summary.commission,
            onlineReceived: summary.eligibleOnlineReceived,
            offlineReceived: summary.eligibleOfflineReceived,
          },
          balance: {
            payable: summary.pending,
            bookings: summary.bookings,
            previousBalance: '0',
            period: 'All dates',
            deducted: summary.deducted,
            paid: paid!.amount,
            lastPaymentAt: paid!.lastPaymentAt,
            ownerReceived: summary.settled,
            ownerPayable: summary.payable,
            receivableBookings: summary.receivableBookings,
          },
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    await this.auditLogService.create({
      action: 'LODGE_FINANCIAL_SUMMARY_VIEWED',
      actorUserId: user.id,
      entityType: 'lodge_finance',
      entityId: lodgeId,
      metadata: { status: report.reconciliation.status, issues: report.reconciliation.issues },
    });
    return report;
  }

  public async createAdjustment(
    bookingId: string,
    dto: FinancialAdjustmentDto,
    user: AuthenticatedUser,
  ) {
    if (!this.lodgeAccessService.isAdmin(user))
      throw new ForbiddenException('Administrator required.');
    if (!dto.reason.trim() || !dto.reference.trim())
      throw new BadRequestException('A reason and transaction reference are required.');
    let changedLodge: string | null = null;
    const result = await this.prisma.$transaction(async (tx) => {
      const [booking] = await tx.$queryRaw<
        { lodgeId: string }[]
      >`SELECT lodge_id AS "lodgeId" FROM bookings WHERE id=${bookingId}::uuid FOR UPDATE`;
      if (!booking) throw new NotFoundException('Booking not found.');
      changedLodge = booking.lodgeId;
      const previous = await tx.$queryRaw<
        {
          id: string;
          bookingId: string;
          originalEntryId: string;
          direction: string;
          amountPaise: bigint;
          reason: string;
          reference: string;
        }[]
      >`
        SELECT id,booking_id AS "bookingId",original_entry_id AS "originalEntryId",direction,amount_paise AS "amountPaise",reason,reference
        FROM lodge_financial_adjustments WHERE idempotency_key=${dto.idempotencyKey}::uuid`;
      if (previous[0]) {
        const saved = previous[0];
        if (
          saved.bookingId !== bookingId ||
          saved.originalEntryId !== dto.originalEntryId ||
          saved.direction !== dto.direction ||
          BigInt(saved.amountPaise) !== BigInt(dto.amountPaise) ||
          saved.reason !== dto.reason.trim() ||
          saved.reference !== dto.reference.trim()
        )
          throw new BadRequestException(
            'This adjustment request was already used with different details.',
          );
        return { id: saved.id };
      }
      const original = await tx.$queryRaw<
        { id: string; amountPaise: bigint }[]
      >`SELECT id,amount_paise AS "amountPaise" FROM lodge_financial_entries WHERE id=${dto.originalEntryId}::uuid AND booking_id=${bookingId}::uuid`;
      if (!original.length)
        throw new BadRequestException(
          'The original financial entry does not belong to this booking.',
        );
      const [applied] = await tx.$queryRaw<
        { amount: bigint }[]
      >`SELECT COALESCE(SUM(amount_paise),0)::bigint AS amount FROM lodge_financial_adjustments WHERE original_entry_id=${dto.originalEntryId}::uuid AND direction=${dto.direction}`;
      if (BigInt(applied!.amount) + BigInt(dto.amountPaise) > BigInt(original[0]!.amountPaise))
        throw new BadRequestException('Adjustment exceeds the original transaction amount.');
      const [entry] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO lodge_financial_adjustments(booking_id,original_entry_id,idempotency_key,direction,amount_paise,reason,reference,actor_user_id)
        VALUES(${bookingId}::uuid,${dto.originalEntryId}::uuid,${dto.idempotencyKey}::uuid,${dto.direction},${BigInt(dto.amountPaise)},${dto.reason.trim()},${dto.reference.trim()},${user.id}::uuid)
        RETURNING id`;
      await tx.auditLog.create({
        data: {
          action: 'LODGE_FINANCIAL_ADJUSTMENT_CREATED',
          actorUserId: user.id,
          entityType: 'lodge_financial_adjustment',
          entityId: entry!.id,
          metadata: {
            bookingId,
            originalEntryId: dto.originalEntryId,
            direction: dto.direction,
            amountPaise: dto.amountPaise,
            reference: dto.reference,
          },
        },
      });
      return entry!;
    });
    if (changedLodge) this.publishFinancialChange(changedLodge);
    return result;
  }

  /** Shared by owner, admin and settlement validation, within one database snapshot. */
  public async financialPage(
    query: FinancialQueryDto,
    user: AuthenticatedUser,
    lodgeId?: string,
  ): Promise<LodgeFinancialPage> {
    const scope = lodgeId ?? query.lodgeId;
    if (!this.lodgeAccessService.isAdmin(user)) {
      if (!scope) throw new BadRequestException('Choose a lodge.');
      await this.lodgeAccessService.assertCanManageLodge(user, scope);
    }
    if (query.startDate && query.endDate && query.startDate > query.endDate)
      throw new BadRequestException('End date must not precede start date.');
    const from = query.day ?? query.startDate;
    const to = query.day ?? query.endDate;
    // Existing owner reports use booking-created dates in IST, including all subsequent entries.
    const where = Prisma.sql`WHERE (${scope ?? null}::uuid IS NULL OR f.lodge_id=${scope ?? null}::uuid)
      AND (${from ?? null}::date IS NULL OR (f.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date >= ${from ?? null}::date)
      AND (${to ?? null}::date IS NULL OR (f.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date <= ${to ?? null}::date)`;
    const page = query.page ?? 1;
    const limit = query.limit ?? 30;
    const itemsWhere = query.receivableOnly ? Prisma.sql`${where} AND f.payable_paise>0` : where;
    const report = await this.prisma.$transaction(
      async (tx) => {
        const summary = await this.readFinancialSummary(tx, where);
        const items = await tx.$queryRaw<LodgeFinancialBooking[]>(Prisma.sql`
        SELECT b.id AS "bookingId",b.booking_code AS "bookingCode",b.guest_name AS "guestName",b.lodge_id AS "lodgeId",lo.name AS "lodgeName",
          COALESCE((SELECT jsonb_agg(o.user_id::text) FROM lodge_owners o WHERE o.lodge_id=lo.id AND o.is_active AND o.deleted_at IS NULL),'[]') AS "ownerIds",
          to_char(b.created_at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",b.check_in_date::text AS "checkInDate",b.check_out_date::text AS "checkOutDate",
          b.payment_status::text AS "paymentStatus",b.status::text AS status,
          (f.online_paise/100.0)::numeric(14,2)::text AS gross,
          ((f.online_paise+f.offline_paise-f.refund_paise)/100.0)::numeric(14,2)::text AS received,
          (f.adjustment_paise/100.0)::numeric(14,2)::text AS adjustments,
          (f.generated_paise/100.0)::numeric(14,2)::text AS generated,
          (f.eligible_generated_paise/100.0)::numeric(14,2)::text AS "eligibleGenerated",
          (CASE WHEN f.eligible THEN (f.online_paise+f.offline_paise-f.refund_paise)/100.0 ELSE 0 END)::numeric(14,2)::text AS "eligibleReceived",
          (CASE WHEN NOT f.eligible THEN ${unallocatedOnlinePaise} ELSE 0 END/100.0)::numeric(14,2)::text AS held,
          ((f.deducted_paise-f.offset_paise-f.partial_set_off_paise)/100.0)::numeric(14,2)::text AS "commissionPaidSeparately",
          l.commission_type AS "commissionType",l.commission_rate_percent::text AS "commissionRate",l.commission_fixed_amount::text AS "commissionFixed",
          (f.commission_paise/100.0)::numeric(14,2)::text AS commission,
          (f.deducted_paise/100.0)::numeric(14,2)::text AS deducted,
          (f.pending_paise/100.0)::numeric(14,2)::text AS pending,
          (f.refund_paise/100.0)::numeric(14,2)::text AS refunds,
          (f.reversal_paise/100.0)::numeric(14,2)::text AS reversals,
          (f.settled_paise/100.0)::numeric(14,2)::text AS settled,
          (f.payable_paise/100.0)::numeric(14,2)::text AS payable,
          CASE WHEN f.payable_paise<0 THEN 'RECOVERY_REQUIRED' WHEN NOT f.eligible AND ${unallocatedOnlinePaise}>0 THEN 'HELD_FOR_REVIEW'
            WHEN f.partial_set_off_paise>0 AND f.payable_paise=0 THEN 'SETTLED'
            WHEN f.settled_paise>0 AND f.payable_paise>0 THEN 'PARTIALLY_SETTLED' WHEN f.settled_paise>0 THEN 'SETTLED'
            WHEN b.status='CANCELLED' AND f.payable_paise=0 THEN 'NOT_PAYABLE' ELSE 'UNSETTLED' END AS "settlementStatus",
          COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'reference',s.reference,'amountPaise',a.amount_paise::text,'settledAt',s.settled_at) ORDER BY s.settled_at)
            FROM lodge_revenue_settlement_allocations a JOIN active_lodge_revenue_settlements s ON s.id=a.settlement_id WHERE a.booking_id=b.id),'[]') AS "settlementReferences",
          COALESCE((SELECT jsonb_agg(jsonb_build_object('id',e.id,'kind',e.kind,'amountPaise',e.amount_paise::text,'sourceType',e.source_type,'sourceId',e.source_id,'originalEntryId',e.original_entry_id,'occurredAt',e.occurred_at) ORDER BY e.occurred_at,e.id)
            FROM lodge_financial_entries e WHERE e.booking_id=b.id),'[]') AS entries
        FROM lodge_booking_financials f JOIN bookings b ON b.id=f.booking_id JOIN lodges lo ON lo.id=f.lodge_id
        LEFT JOIN lodge_commission_ledger l ON l.booking_id=b.id
          ${cancellationFinanceJoin}
        ${itemsWhere} AND EXISTS(SELECT 1 FROM lodge_financial_entries e WHERE e.booking_id=b.id)
        ORDER BY b.created_at DESC,b.id DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}`);
        const issues = await this.reconciliation(tx, scope);
        const daily = await tx.$queryRaw<LodgeFinancialPage['analytics']['daily']>(Prisma.sql`
        SELECT (f.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date::text AS date,
          (SUM(f.eligible_generated_paise)/100.0)::numeric(16,2)::text AS revenue
        FROM lodge_booking_financials f ${where} GROUP BY 1 ORDER BY 1 DESC LIMIT 12`);
        const lodges = await tx.$queryRaw<LodgeFinancialPage['analytics']['lodges']>(Prisma.sql`
        SELECT f.lodge_id AS "lodgeId",lo.name AS "lodgeName",COUNT(*) FILTER(WHERE f.eligible_generated_paise>0)::int AS bookings,
          (SUM(f.eligible_generated_paise)/100.0)::numeric(16,2)::text AS revenue,
          (SUM(f.commission_paise-f.reversal_paise)/100.0)::numeric(16,2)::text AS commission,
          (COUNT(*) FILTER(WHERE f.eligible_generated_paise>0)*10+SUM(f.eligible_generated_paise)/100000.0+SUM(f.commission_paise-f.reversal_paise)/50000.0)::text AS score
        FROM lodge_booking_financials f JOIN lodges lo ON lo.id=f.lodge_id ${where}
        GROUP BY f.lodge_id,lo.name ORDER BY SUM(f.eligible_generated_paise) DESC,f.lodge_id LIMIT 50`);
        const [periods] = await tx.$queryRaw<
          { today: string; yesterday: string; week: string; month: string }[]
        >(Prisma.sql`
        WITH scoped AS (SELECT f.*,(f.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date AS day FROM lodge_booking_financials f ${where})
        SELECT (COALESCE(SUM(eligible_generated_paise) FILTER(WHERE day=(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date),0)/100.0)::numeric(16,2)::text AS today,
          (COALESCE(SUM(eligible_generated_paise) FILTER(WHERE day=(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date-1),0)/100.0)::numeric(16,2)::text AS yesterday,
          (COALESCE(SUM(eligible_generated_paise) FILTER(WHERE day>=(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date-6 AND day<=(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date),0)/100.0)::numeric(16,2)::text AS week,
          (COALESCE(SUM(eligible_generated_paise) FILTER(WHERE day>=date_trunc('month',CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date AND day<=(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date),0)/100.0)::numeric(16,2)::text AS month
        FROM scoped`);
        const [cancellations] = !scope
          ? await tx.$queryRaw<{ revenue: string }[]>`
            SELECT (COALESCE(SUM(cancellation.retained_paise),0)/100.0)::numeric(16,2)::text AS revenue
            FROM lodge_booking_financials f JOIN bookings b ON b.id=f.booking_id
            ${cancellationFinanceJoin}
            ${where} AND b.status='CANCELLED' AND b.deleted_at IS NULL`
          : [];
        return {
          summary,
          cancellationRevenue: cancellations?.revenue,
          items,
          page,
          totalItems: query.receivableOnly ? summary.receivableBookings : summary.bookings,
          analytics: { daily, lodges, ...periods! },
          period:
            from || to
              ? `${from ?? 'Beginning'} – ${to ?? 'Now'} (IST booking dates)`
              : 'All dates',
          reconciliation: {
            status: issues.length ? ('REVIEW_REQUIRED' as const) : ('VERIFIED' as const),
            issues,
          },
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    await this.auditLogService.create({
      action: 'LODGE_FINANCIAL_REPORT_VIEWED',
      actorUserId: user.id,
      entityType: 'lodge_finance',
      entityId: scope,
      metadata: {
        page,
        from: from ?? null,
        to: to ?? null,
        status: report.reconciliation.status,
        issues: report.reconciliation.issues,
      },
    });
    return report;
  }

  private async readFinancialSummary(
    tx: Prisma.TransactionClient,
    where: Prisma.Sql,
  ): Promise<LodgeFinancialSummary> {
    const [row] = await tx.$queryRaw<LodgeFinancialSummary[]>(Prisma.sql`
      SELECT (COALESCE(SUM(f.gross_paise),0)/100.0)::numeric(16,2)::text AS gross,
        (COALESCE(SUM(f.commission_paise),0)/100.0)::numeric(16,2)::text AS "commissionCalculated",
        COALESCE(SUM(f.eligible_generated_paise)/100.0/NULLIF(COUNT(*) FILTER(WHERE f.eligible_generated_paise>0),0),0)::numeric(16,2)::text AS "averageBookingValue",
        (COALESCE(SUM(f.adjustment_paise),0)/100.0)::numeric(16,2)::text AS adjustments,
        (COALESCE(SUM(f.online_paise-f.refund_paise),0)/100.0)::numeric(16,2)::text AS "onlineReceived",
        (COALESCE(SUM(f.offline_paise),0)/100.0)::numeric(16,2)::text AS "offlineReceived",
        (COALESCE(SUM(f.online_paise-f.refund_paise) FILTER(WHERE f.eligible),0)/100.0)::numeric(16,2)::text AS "eligibleOnlineReceived",
        (COALESCE(SUM(f.offline_paise) FILTER(WHERE f.eligible),0)/100.0)::numeric(16,2)::text AS "eligibleOfflineReceived",
        (COALESCE(SUM(f.eligible_generated_paise),0)/100.0)::numeric(16,2)::text AS generated,
        (COALESCE(SUM(f.commission_paise-f.reversal_paise),0)/100.0)::numeric(16,2)::text AS commission,
        (COALESCE(SUM(f.deducted_paise),0)/100.0)::numeric(16,2)::text AS deducted,
        (COALESCE(SUM(f.offset_paise),0)/100.0)::numeric(16,2)::text AS "commissionOffset",
        (COALESCE(SUM(f.partial_set_off_paise),0)/100.0)::numeric(16,2)::text AS "commissionSetOff",
        (COALESCE(SUM(f.deducted_paise-f.offset_paise-f.partial_set_off_paise),0)/100.0)::numeric(16,2)::text AS "commissionCollectedSeparately",
        (COALESCE(SUM(f.pending_paise),0)/100.0)::numeric(16,2)::text AS pending,
        (COALESCE(SUM(f.refund_paise),0)/100.0)::numeric(16,2)::text AS refunds,
        ((COALESCE(SUM(f.settled_paise),0)+COALESCE((SELECT SUM(ROUND(s.amount*100)-COALESCE((SELECT SUM(a.amount_paise) FROM lodge_revenue_settlement_allocations a WHERE a.settlement_id=s.id),0))
          FROM active_lodge_revenue_settlements s WHERE s.lodge_id IN (SELECT DISTINCT f.lodge_id FROM lodge_booking_financials f ${where})),0))/100.0)::numeric(16,2)::text AS settled,
        ((COALESCE(SUM(f.payable_paise),0)-COALESCE((SELECT SUM(ROUND(s.amount*100)-COALESCE((SELECT SUM(a.amount_paise) FROM lodge_revenue_settlement_allocations a WHERE a.settlement_id=s.id),0))
          FROM active_lodge_revenue_settlements s WHERE s.lodge_id IN (SELECT DISTINCT f.lodge_id FROM lodge_booking_financials f ${where})),0))/100.0)::numeric(16,2)::text AS payable,
        (COALESCE(SUM(GREATEST(-f.payable_paise,0)),0)/100.0)::numeric(16,2)::text AS recovery,
        COUNT(*) FILTER(WHERE f.payable_paise>0)::int AS "receivableBookings",
        COUNT(*) FILTER(WHERE EXISTS(SELECT 1 FROM lodge_financial_entries e WHERE e.booking_id=f.booking_id))::int AS bookings
      FROM lodge_booking_financials f ${where}`);
    return row!;
  }

  private async reconciliation(tx: Prisma.TransactionClient, lodgeId?: string) {
    const rows = await tx.$queryRaw<{ code: string; count: number }[]>(Prisma.sql`
      WITH scoped AS (SELECT * FROM lodge_booking_financials WHERE (${lodgeId ?? null}::uuid IS NULL OR lodge_id=${lodgeId ?? null}::uuid)),
      checks AS (
        SELECT 'MISSING_COMMISSION' AS code,COUNT(*)::int AS count FROM scoped f JOIN bookings b ON b.id=f.booking_id
          WHERE public.tuljai_commission_is_eligible(b.status::text,b.payment_status::text) AND b.deleted_at IS NULL AND b.commission_amount>0 AND f.commission_paise=0
        UNION ALL SELECT 'PAYMENT_AMOUNT_MISMATCH',COUNT(*)::int FROM scoped f WHERE f.online_paise+f.offline_paise>f.generated_paise
          OR (f.payment_status::text='FULLY_PAID' AND f.online_paise+f.offline_paise<>f.generated_paise)
        UNION ALL SELECT 'REFUND_AMOUNT_MISMATCH',COUNT(*)::int FROM scoped f WHERE f.refund_paise>f.online_paise
        UNION ALL SELECT 'COMMISSION_OVER_APPLIED',COUNT(*)::int FROM scoped f WHERE f.deducted_paise>f.commission_paise
        UNION ALL SELECT 'RECOVERY_REQUIRED',COUNT(*)::int FROM scoped f WHERE f.payable_paise<0
        UNION ALL SELECT 'COMMISSION_RULE_DRIFT',COUNT(*)::int FROM scoped f JOIN bookings b ON b.id=f.booking_id
          WHERE f.commission_paise>f.reversal_paise AND f.commission_paise<>ROUND(COALESCE(b.commission_amount,0)*100)
        UNION ALL SELECT 'UNALLOCATED_LEGACY_SETTLEMENT',COUNT(*)::int FROM active_lodge_revenue_settlements s
          WHERE (${lodgeId ?? null}::uuid IS NULL OR s.lodge_id=${lodgeId ?? null}::uuid)
          AND ROUND(s.amount*100)<>COALESCE((SELECT SUM(a.amount_paise) FROM lodge_revenue_settlement_allocations a WHERE a.settlement_id=s.id),0)
        UNION ALL SELECT 'REFUND_REFERENCE_MISSING',COUNT(*)::int FROM booking_refunds r JOIN scoped f ON f.booking_id=r.booking_id
          WHERE r.status='PROCESSED' AND r.amount>0 AND NOT EXISTS(SELECT 1 FROM lodge_financial_entries e WHERE e.idempotency_key='refund:'||r.id)
        UNION ALL SELECT 'PAYMENT_SOURCE_DRIFT',COUNT(*)::int FROM payment_collections pc JOIN scoped f ON f.booking_id=pc.booking_id
          JOIN lodge_financial_entries e ON e.idempotency_key='collection:'||pc.id
          WHERE ROUND(pc.amount*100)<>e.amount_paise OR pc.status NOT IN ('PAID','REFUNDED')
        UNION ALL SELECT 'MISSING_PAYMENT_ENTRY',COUNT(*)::int FROM payment_collections pc JOIN scoped f ON f.booking_id=pc.booking_id
          WHERE (pc.status='PAID' OR (pc.status='REFUNDED' AND (pc.paid_at IS NOT NULL OR pc.provider_payment_id IS NOT NULL)))
            AND NOT EXISTS(SELECT 1 FROM lodge_financial_entries e WHERE e.idempotency_key='collection:'||pc.id)
        UNION ALL SELECT 'REFUND_SOURCE_DRIFT',COUNT(*)::int FROM booking_refunds r JOIN scoped f ON f.booking_id=r.booking_id
          JOIN lodge_financial_entries e ON e.idempotency_key='refund:'||r.id
          WHERE r.amount<>e.amount_paise OR r.status<>'PROCESSED'
        UNION ALL SELECT 'INELIGIBLE_COMMISSION',COUNT(*)::int FROM scoped f JOIN bookings b ON b.id=f.booking_id
          WHERE (NOT public.tuljai_commission_is_eligible(b.status::text,b.payment_status::text) OR b.deleted_at IS NOT NULL)
            AND f.commission_paise>f.reversal_paise
        UNION ALL SELECT 'CANCELLED_FUNDS_HELD',COUNT(*)::int
          FROM scoped f JOIN bookings b ON b.id=f.booking_id
          ${cancellationFinanceJoin}
          WHERE f.status IN ('CANCELLED','REJECTED','EXPIRED') AND ${unallocatedOnlinePaise}>0
      ) SELECT * FROM checks WHERE count>0`);
    return rows;
  }

  public async ownerFinance(
    lodgeId: string,
    query: FinancialQueryDto,
    user: AuthenticatedUser,
  ): Promise<OwnerFinancePage> {
    const report = await this.financialPage(query, user, lodgeId);
    const lodge = await this.prisma.lodge.findFirstOrThrow({
      where: { id: lodgeId, deletedAt: null },
      select: { name: true },
    });
    const settlementPageSize = 30;
    const settlements = await this.prisma.$queryRaw<OwnerFinancePage['settlements']>`
      SELECT id,amount::text,reference,to_char(settled_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "settledAt",
        payment_method AS "paymentMethod",commission_deducted::text AS "commissionDeducted",${settlementHistoryColumns(user)}
      FROM lodge_revenue_settlement_history WHERE lodge_id=${lodgeId}::uuid
        AND (${query.startDate ?? null}::date IS NULL OR settled_at>=(${query.startDate ?? null}::date::timestamp AT TIME ZONE 'Asia/Kolkata'))
        AND (${query.endDate ?? null}::date IS NULL OR settled_at<(( ${query.endDate ?? null}::date+1)::timestamp AT TIME ZONE 'Asia/Kolkata'))
      ORDER BY settled_at DESC,created_at DESC,id DESC LIMIT ${settlementPageSize + 1}
      OFFSET ${((query.settlementPage ?? 1) - 1) * settlementPageSize}`;
    const from = query.day ?? query.startDate;
    const to = query.day ?? query.endDate;
    const dayWhere = Prisma.sql`WHERE f.lodge_id=${lodgeId}::uuid
        AND EXISTS(SELECT 1 FROM lodge_financial_entries e WHERE e.booking_id=f.booking_id)
        AND (${query.receivableOnly}::boolean=false OR f.payable_paise>0)
        AND (${from ?? null}::date IS NULL OR (f.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date>=${from ?? null}::date)
        AND (${to ?? null}::date IS NULL OR (f.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date<=${to ?? null}::date)`;
    const [days, dayCounts] = await Promise.all([
      this.prisma.$queryRaw<OwnerFinancePage['days']>(Prisma.sql`
      SELECT (f.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date::text AS date,COUNT(*)::int AS bookings,
        (COALESCE(SUM(CASE WHEN ${query.receivableOnly}::boolean THEN f.payable_paise ELSE f.eligible_generated_paise END),0)/100.0)::numeric(16,2)::text AS revenue,
        (SUM(f.commission_paise-f.reversal_paise)/100.0)::numeric(16,2)::text AS commission
      FROM lodge_booking_financials f ${dayWhere}
      GROUP BY 1 ORDER BY 1 DESC LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}`),
      this.prisma.$queryRaw<{ count: number }[]>(
        Prisma.sql`SELECT COUNT(DISTINCT (f.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date)::int AS count FROM lodge_booking_financials f ${dayWhere}`,
      ),
    ]);
    const [previous] = await this.prisma.$queryRaw<{ amount: string }[]>`
      SELECT (COALESCE(SUM(pending_paise),0)/100.0)::numeric(16,2)::text AS amount FROM lodge_booking_financials
      WHERE lodge_id=${lodgeId}::uuid AND (created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date<${from ?? null}::date`;
    const commissionSettlements = await this.prisma.$queryRaw<
      NonNullable<OwnerFinancePage['commissionSettlements']>
    >`
      SELECT id,amount::text,reference,payment_method AS "paymentMethod",to_char(settled_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "settledAt"
      FROM lodge_commission_settlements WHERE lodge_id=${lodgeId}::uuid AND payment_method NOT IN ('REVENUE_OFFSET','RAZORPAY')
      ORDER BY settled_at DESC,id DESC LIMIT 100`;
    const [commissionPaid] = await this.prisma.$queryRaw<
      { amount: string; lastPaymentAt: string | null }[]
    >`
      SELECT COALESCE(SUM(a.amount),0)::text AS amount,MAX(s.settled_at)::text AS "lastPaymentAt" FROM lodge_commission_settlements s
      JOIN lodge_commission_settlement_allocations a ON a.settlement_id=s.id JOIN lodge_commission_ledger l ON l.id=a.ledger_id
      JOIN lodge_booking_financials f ON f.booking_id=l.booking_id
      WHERE s.lodge_id=${lodgeId}::uuid AND s.payment_method<>'REVENUE_OFFSET'`;
    return {
      lodgeName: lodge.name,
      commissionCheckoutAvailable: false,
      commissionSettlements,
      reconciliation: report.reconciliation,
      days,
      bookings: report.items.map((b) => ({
        id: b.bookingId,
        bookingCode: b.bookingCode,
        guestName: b.guestName,
        createdAt: b.createdAt,
        paymentStatus: b.paymentStatus,
        status: b.status,
        amount: b.generated,
        revenue: b.eligibleGenerated,
        receivedAmount: b.eligibleReceived,
        payableAmount: b.payable,
        settledAmount: b.settled,
        settlementStatus: b.settlementStatus,
        commission: rupees(paise(b.commission) - paise(b.reversals)),
        rate: b.commissionRate ?? '0',
        thumbnail: null,
      })),
      totalItems: report.totalItems,
      dayTotalItems: dayCounts[0]!.count,
      page: report.page,
      summary: {
        bookings: report.summary.bookings,
        revenue: report.summary.generated,
        commission: report.summary.commission,
        onlineReceived: report.summary.eligibleOnlineReceived,
        offlineReceived: report.summary.eligibleOfflineReceived,
      },
      balance: {
        payable: report.summary.pending,
        bookings: report.summary.bookings,
        previousBalance: previous!.amount,
        period: report.period,
        deducted: report.summary.deducted,
        paid: commissionPaid!.amount,
        lastPaymentAt: commissionPaid!.lastPaymentAt,
        ownerReceived: report.summary.settled,
        ownerPayable: report.summary.payable,
        receivableBookings: report.summary.receivableBookings,
      },
      payments: [],
      paymentTotalItems: 0,
      settlements: settlements.slice(0, settlementPageSize),
      settlementHasMore: settlements.length > settlementPageSize,
    };
  }

  public async getReport(
    lodgeId: string,
    user?: AuthenticatedUser,
  ): Promise<LodgeCommissionFinanceReport> {
    if (user && !this.lodgeAccessService.isAdmin(user)) {
      await this.lodgeAccessService.assertCanManageLodge(user, lodgeId);
    } else {
      await this.assertLodge(lodgeId);
    }

    const result: LodgeCommissionFinanceReport = await this.prisma.$transaction(
      async (tx) => {
        const [
          lodgeRows,
          settingRows,
          transactionRows,
          settlementRows,
          summaryRows,
          revenue,
          revenueSettlements,
          issues,
        ] = await Promise.all([
          tx.$queryRaw<Array<{ id: string; name: string }>>(Prisma.sql`
          SELECT id, name FROM lodges WHERE id = ${lodgeId}::uuid AND deleted_at IS NULL LIMIT 1
        `),
          tx.$queryRaw<
            Array<{
              commissionEnabled: boolean;
              commissionFixedAmount: string;
              commissionRatePercent: string;
              commissionType: 'PERCENTAGE' | 'FIXED_PER_BOOKING';
              effectiveFrom: string;
            }>
          >(Prisma.sql`
          SELECT
            commission_enabled AS "commissionEnabled",
            commission_fixed_amount::text AS "commissionFixedAmount",
            commission_rate_percent::text AS "commissionRatePercent",
            commission_type AS "commissionType",
            effective_from::text AS "effectiveFrom"
          FROM lodge_commission_settings
          WHERE lodge_id = ${lodgeId}::uuid
          LIMIT 1
        `),
          tx.$queryRaw<LodgeCommissionTransaction[]>(Prisma.sql`
          SELECT
            l.id,
            l.booking_id AS "bookingId",
            b.booking_code AS "bookingCode",
            COALESCE(b.total_amount, 0)::text AS "baseAmount",
            l.commission_type AS "commissionType",
            l.commission_rate_percent::text AS "commissionRatePercent",
            l.commission_fixed_amount::text AS "commissionFixedAmount",
            l.commission_amount::text AS "commissionAmount",
            (f.deducted_paise/100.0)::numeric(14,2)::text AS "allocatedAmount",
            (f.pending_paise/100.0)::numeric(14,2)::text AS "outstandingAmount",
            CASE WHEN l.status='OUTSTANDING' AND f.partial_set_off_paise>0 AND f.pending_paise=0
              THEN 'SETTLED' ELSE l.status END AS status,
            l.eligible_at::text AS "eligibleAt",
            l.settled_at::text AS "settledAt",
            l.voided_at::text AS "voidedAt",
            l.notes,
            b.check_in_date::text AS "checkInDate",
            b.check_out_date::text AS "checkOutDate"
          FROM lodge_commission_ledger l
          INNER JOIN bookings b ON b.id = l.booking_id
          INNER JOIN lodge_booking_financials f ON f.booking_id = b.id
          WHERE l.lodge_id = ${lodgeId}::uuid
          ORDER BY l.created_at DESC
        `),
          tx.$queryRaw<LodgeCommissionSettlement[]>(Prisma.sql`
          SELECT
            id,
            amount::text AS amount,
            payment_method AS "paymentMethod",
            reference,
            notes,
            settled_by_user_id AS "settledByUserId",
            settled_at::text AS "settledAt",
            created_at::text AS "createdAt"
          FROM lodge_commission_settlements
          WHERE lodge_id = ${lodgeId}::uuid
          ORDER BY settled_at DESC
        `),
          this.getCommissionSummary(lodgeId, tx),
          this.getRevenueSummary(lodgeId, tx),
          tx.$queryRaw<NonNullable<LodgeCommissionFinanceReport['revenueSettlements']>>(Prisma.sql`
          SELECT id, amount::text, payment_method AS "paymentMethod", reference,
            settled_by_user_id AS "settledByUserId",
            to_char(settled_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "settledAt",
            created_at::text AS "createdAt", ${settlementHistoryColumns(user)}
          FROM lodge_revenue_settlement_history WHERE lodge_id = ${lodgeId}::uuid
          ORDER BY settled_at DESC, created_at DESC, id DESC
        `),
          this.reconciliation(tx, lodgeId),
        ]);

        const lodge = lodgeRows[0];
        if (!lodge) throw new NotFoundException('Lodge not found');

        return {
          lodgeId: lodge.id,
          lodgeName: lodge.name,
          revenue,
          revenueSettlements,
          reconciliation: { status: issues.length ? 'REVIEW_REQUIRED' : 'VERIFIED', issues },
          setting: settingRows[0] ?? {
            commissionEnabled: false,
            commissionFixedAmount: '0',
            commissionRatePercent: '0',
            commissionType: 'PERCENTAGE',
            effectiveFrom: new Date().toISOString(),
          },
          summary: summaryRows[0] ?? {
            bookingRevenue: '0',
            commissionReceivable: '0',
            outstanding: '0',
            settled: '0',
            voided: '0',
            totalSettlements: '0',
          },
          transactions: transactionRows,
          settlements: settlementRows,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    if (user)
      await this.auditLogService.create({
        action: 'LODGE_COMMISSION_REPORT_VIEWED',
        actorUserId: user.id,
        entityType: 'lodge_finance',
        entityId: lodgeId,
        metadata: { status: result.reconciliation?.status },
      });
    return result;
  }

  public listOverview(): Promise<
    Array<{
      commissionEnabled: boolean;
      commissionFixedAmount: string;
      commissionRatePercent: string;
      commissionType: 'PERCENTAGE' | 'FIXED_PER_BOOKING';
      lodgeId: string;
      lodgeName: string;
      outstanding: string;
      receivable: string;
      settled: string;
    }>
  > {
    return this.prisma.$queryRaw(Prisma.sql`
      SELECT l.id AS "lodgeId",l.name AS "lodgeName",COALESCE(s.commission_enabled,false) AS "commissionEnabled",
        COALESCE(s.commission_type,'PERCENTAGE') AS "commissionType",COALESCE(s.commission_rate_percent,0)::text AS "commissionRatePercent",
        COALESCE(s.commission_fixed_amount,0)::text AS "commissionFixedAmount",
        (COALESCE(SUM(f.commission_paise-f.reversal_paise),0)/100.0)::numeric(16,2)::text AS receivable,
        (COALESCE(SUM(f.pending_paise),0)/100.0)::numeric(16,2)::text AS outstanding,
        (COALESCE(SUM(f.deducted_paise),0)/100.0)::numeric(16,2)::text AS settled
      FROM lodges l LEFT JOIN lodge_commission_settings s ON s.lodge_id=l.id
      LEFT JOIN lodge_booking_financials f ON f.lodge_id=l.id WHERE l.deleted_at IS NULL
      GROUP BY l.id,l.name,s.commission_enabled,s.commission_type,s.commission_rate_percent,s.commission_fixed_amount ORDER BY l.name
    `);
  }

  private async getCommissionSummary(lodgeId: string, tx: Prisma.TransactionClient) {
    const summary = await this.readFinancialSummary(
      tx,
      Prisma.sql`WHERE f.lodge_id=${lodgeId}::uuid`,
    );
    const [extra] = await tx.$queryRaw<{ voided: string; totalSettlements: string }[]>`
      SELECT (COALESCE((SELECT SUM(reversal_paise) FROM lodge_booking_financials WHERE lodge_id=${lodgeId}::uuid),0)/100.0)::numeric(16,2)::text AS voided,
        COALESCE((SELECT SUM(a.amount) FROM lodge_commission_settlement_allocations a
          JOIN lodge_commission_ledger l ON l.id=a.ledger_id JOIN lodge_booking_financials f ON f.booking_id=l.booking_id
          WHERE l.lodge_id=${lodgeId}::uuid),0)::text AS "totalSettlements"`;
    return [
      {
        bookingRevenue: summary.generated,
        commissionReceivable: summary.commission,
        outstanding: summary.pending,
        settled: summary.deducted,
        ...extra!,
      },
    ];
  }

  private async getRevenueSummary(
    lodgeId: string,
    tx: Prisma.TransactionClient,
  ): Promise<LodgeRevenueSummary> {
    const summary = await this.readFinancialSummary(
      tx,
      Prisma.sql`WHERE f.lodge_id=${lodgeId}::uuid`,
    );
    const [offset] = await tx.$queryRaw<
      { amount: string }[]
    >`SELECT (COALESCE(SUM(commission_deducted),0)+COALESCE((
  SELECT SUM(partial_set_off_paise)/100.0 FROM lodge_booking_financials WHERE lodge_id=${lodgeId}::uuid
),0))::text AS amount FROM active_lodge_revenue_settlements WHERE lodge_id=${lodgeId}::uuid`;
    const [onlinePending] = await tx.$queryRaw<{ amount: string }[]>`
      SELECT (COALESCE(SUM(pending_paise),0)/100.0)::numeric(16,2)::text AS amount FROM lodge_booking_financials
      WHERE lodge_id=${lodgeId}::uuid AND gross_paise>0 AND NOT separate_partial_commission`;
    return {
      onlinePayments: summary.gross,
      commissionToDeduct: onlinePending!.amount,
      commissionDeducted: offset!.amount,
      revenueSettled: summary.settled,
      balancePayable: summary.payable,
    };
  }

  public async revenueSettlementPosition(lodgeId: string) {
    return this.prisma.$transaction(async (tx) => ({
      revenue: await this.getRevenueSummary(lodgeId, tx),
      requiresReview: (await this.reconciliation(tx, lodgeId)).length > 0,
    }), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  public async createRevenueSettlement(
    lodgeId: string,
    dto: CreateRevenueSettlementDto,
    actorUserId: string,
  ): Promise<LodgeCommissionFinanceReport> {
    await this.assertLodge(lodgeId);
    if (
      !Number.isFinite(dto.amount) ||
      dto.amount <= 0 ||
      dto.amount > 9_999_999_999.99 ||
      !new Prisma.Decimal(dto.amount).mul(100).isInteger()
    )
      throw new BadRequestException(
        'Enter a positive settlement amount with at most two decimals.',
      );
    if (dto.transferConfirmed !== true || !['BANK_TRANSFER', 'UPI'].includes(dto.paymentMethod)) {
      throw new BadRequestException('Confirm a completed bank or UPI transfer before recording it.');
    }
    const amountPaise = paise(dto.amount);
    const reference = dto.reference?.trim();
    if (!reference || !/^[a-z0-9][a-z0-9._/-]{2,79}$/i.test(reference)) {
      throw new BadRequestException('Enter a valid transaction reference or UTR (3 to 80 characters).');
    }
    const notes = dto.notes?.trim() || null;
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const settlementDate = dto.settlementDate;
    const utc = new Date(`${settlementDate}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(settlementDate) || !Number.isFinite(utc.getTime()) ||
        utc.toISOString().slice(0, 10) !== settlementDate || settlementDate > today) {
      throw new BadRequestException('Enter a valid settlement date no later than today (India time).');
    }
    if (!dto.idempotencyKey || !dto.accountRevision)
      throw new BadRequestException('A settlement request and registered account revision are required.');

    const notice = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`settlement-request:${dto.idempotencyKey}`}::text,0))::text`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`lodge-finance:${lodgeId}`}::text,0))::text`;
      // Booking-before-ledger order also serializes against cancellation and commission receipts.
      await tx.$queryRaw`SELECT id FROM bookings WHERE lodge_id = ${lodgeId}::uuid ORDER BY id FOR UPDATE`;
      const previous = await tx.$queryRaw<
        Array<{
          lodgeId: string;
          amount: string;
          paymentMethod: string;
          reference: string | null;
          notes: string | null;
          accountRevision: string | null;
          settlementDate: string;
        }>
      >`SELECT lodge_id AS "lodgeId", amount::text, payment_method AS "paymentMethod", reference, notes,
          account_revision AS "accountRevision",
          (settled_at AT TIME ZONE 'Asia/Kolkata')::date::text AS "settlementDate"
        FROM lodge_revenue_settlements WHERE idempotency_key = ${dto.idempotencyKey}::uuid`;
      if (previous[0]) {
        const saved = previous[0];
        if (
          saved.lodgeId !== lodgeId ||
          paise(saved.amount) !== amountPaise ||
          saved.paymentMethod !== dto.paymentMethod ||
          saved.reference?.toUpperCase() !== reference.toUpperCase() ||
          saved.notes !== notes ||
          saved.accountRevision !== dto.accountRevision ||
          saved.settlementDate !== settlementDate
        )
          throw new BadRequestException(
            'This settlement request was already used with different details.',
          );
        return null;
      }
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`settlement-reference:${reference.toUpperCase()}`}::text,0))::text`;
      const duplicates = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM lodge_revenue_settlements WHERE upper(btrim(reference))=${reference.toUpperCase()} LIMIT 1`;
      if (duplicates.length)
        throw new BadRequestException('This transaction reference or UTR has already been recorded.');

      const id = randomUUID();
      const destination = await this.settlementAccounts.snapshot(tx, lodgeId, id, dto.accountRevision, dto.paymentMethod);
      const summary = await this.getRevenueSummary(lodgeId, tx);
      const issues = await this.reconciliation(tx, lodgeId);
      if (issues.length)
        throw new BadRequestException(
          'Financial reconciliation requires admin review before settlement.',
        );
      if (
        new Prisma.Decimal(summary.balancePayable).isNegative() ||
        amountPaise > paise(summary.balancePayable)
      )
        throw new BadRequestException(
          `Settlement exceeds balance payable of Rs. ${Number(summary.balancePayable).toFixed(2)}.`,
        );

      const commission = await tx.$queryRaw<Array<{ id: string; due: string }>>`
        SELECT l.id, (f.pending_paise/100.0)::numeric(14,2)::text AS due
        FROM lodge_commission_ledger l JOIN lodge_booking_financials f ON f.booking_id=l.booking_id
        WHERE l.lodge_id = ${lodgeId}::uuid AND l.status = 'OUTSTANDING'
          AND f.eligible AND f.gross_paise>0 AND NOT f.separate_partial_commission
          AND f.pending_paise>0
        ORDER BY l.eligible_at, l.id FOR UPDATE OF l`;
      const deductedPaise = commission.reduce((sum, row) => sum + paise(row.due), 0n);
      const deducted = rupees(deductedPaise);
      let commissionSettlementId: string | null = null;
      if (deductedPaise > 0n) {
        const entries = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO lodge_commission_settlements (lodge_id, amount, payment_method, reference, notes, settled_by_user_id)
          VALUES (${lodgeId}::uuid, ${deducted}, 'REVENUE_OFFSET', ${reference},
            'Commission deducted from online revenue payment to lodge', ${actorUserId}::uuid) RETURNING id`;
        commissionSettlementId = entries[0]!.id;
        for (const row of commission) {
          if (paise(row.due) <= 0n) continue;
          await tx.$executeRaw`INSERT INTO lodge_commission_settlement_allocations (settlement_id, ledger_id, amount)
            VALUES (${commissionSettlementId}::uuid, ${row.id}::uuid, ${row.due}::numeric)`;
          await tx.$executeRaw`UPDATE lodge_commission_ledger SET status = 'SETTLED', settled_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP WHERE id = ${row.id}::uuid`;
        }
      }
      await tx.$executeRaw`
        INSERT INTO lodge_revenue_settlements (id, lodge_id, amount, commission_deducted, commission_settlement_id,
          idempotency_key, payment_method, reference, notes, settled_by_user_id, settled_at, status,
          bank_name, account_last4, destination_owner_id, account_revision, destination_snapshot, masked_upi_id)
        VALUES (${id}::uuid, ${lodgeId}::uuid, ${dto.amount}, ${deducted}, ${commissionSettlementId}::uuid,
          ${dto.idempotencyKey}::uuid, ${dto.paymentMethod}, ${reference}, ${notes}, ${actorUserId}::uuid,
          (${settlementDate}::date::timestamp AT TIME ZONE 'Asia/Kolkata'), 'PAID',
          ${destination.bankName}, ${destination.accountLast4}, ${destination.ownerId}::uuid,
          ${dto.accountRevision}::uuid, ${destination.encrypted}, ${destination.maskedUpiId})`;
      const balances = await tx.$queryRaw<{ bookingId: string; payable: bigint }[]>`
        SELECT booking_id AS "bookingId",payable_paise AS payable FROM lodge_booking_financials
        WHERE lodge_id=${lodgeId}::uuid AND payable_paise>0 ORDER BY created_at,booking_id`;
      let remaining = amountPaise;
      for (const booking of balances) {
        if (remaining === 0n) break;
        const allocation =
          remaining < BigInt(booking.payable) ? remaining : BigInt(booking.payable);
        await tx.$executeRaw`INSERT INTO lodge_revenue_settlement_allocations(settlement_id,booking_id,amount_paise)
          VALUES(${id}::uuid,${booking.bookingId}::uuid,${allocation})`;
        remaining -= allocation;
      }
      if (remaining !== 0n)
        throw new BadRequestException(
          'Settlement could not be fully allocated to verified bookings.',
        );
      await tx.auditLog.create({
        data: {
          action: 'LODGE_REVENUE_SETTLEMENT_CREATED',
          actorUserId,
          entityId: id,
          entityType: 'lodge_revenue_settlement',
          metadata: {
            lodgeId,
            amount: dto.amount,
            commissionDeducted: deducted,
            paymentMethod: dto.paymentMethod,
            accountRevision: dto.accountRevision,
          },
        },
      });
      const paid = this.settlementAccounts.paidNotification(destination.ownerId, lodgeId, id, dto.amount);
      await this.settlementAccounts.enqueuePaid(tx, paid);
      return paid;
    }, { timeout: 30_000 });
    this.publishFinancialChange(lodgeId);
    if (notice) {
      try {
        await this.settlementAccounts.deliverPaid(notice);
      } catch {
        this.logger.warn('The settlement notification is available in the owner inbox.');
      }
    }
    return this.getReport(lodgeId);
  }

  public async createSettlement(
    lodgeId: string,
    dto: CreateCommissionSettlementDto,
    actorUserId: string,
  ): Promise<LodgeCommissionFinanceReport> {
    await this.assertLodge(lodgeId);
    if (dto.amount <= 0)
      throw new BadRequestException('Settlement amount must be greater than zero.');
    if (!dto.paymentMethod.trim()) throw new BadRequestException('Payment method is required.');

    if (
      !['BANK_TRANSFER', 'UPI', 'CASH', 'OTHER'].includes(dto.paymentMethod) ||
      !dto.reference?.trim() ||
      !dto.notes?.trim()
    )
      throw new BadRequestException(
        'Offline commission receipts require an approved method, receipt reference and accounting explanation. Razorpay payments must be reconciled with the gateway.',
      );
    if (!dto.idempotencyKey)
      throw new BadRequestException('A settlement request UUID is required.');
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`lodge-finance:${lodgeId}`}::text,0))::text`;
      // Use the same booking-before-ledger lock order as cancellation and its commission trigger.
      await tx.$queryRaw`SELECT b.id FROM bookings b INNER JOIN lodge_commission_ledger l ON l.booking_id=b.id
        WHERE l.lodge_id=${lodgeId}::uuid AND l.status='OUTSTANDING' ORDER BY b.id FOR UPDATE OF b`;
      const previous = await tx.$queryRaw<
        {
          lodgeId: string;
          amount: string;
          paymentMethod: string;
          reference: string | null;
          notes: string | null;
        }[]
      >`
        SELECT lodge_id AS "lodgeId",amount::text,payment_method AS "paymentMethod",reference,notes
        FROM lodge_commission_settlements WHERE idempotency_key=${dto.idempotencyKey}::uuid`;
      if (previous[0]) {
        const saved = previous[0];
        if (
          saved.lodgeId !== lodgeId ||
          paise(saved.amount) !== paise(dto.amount) ||
          saved.paymentMethod !== dto.paymentMethod.trim() ||
          saved.reference !== (dto.reference ?? null) ||
          saved.notes !== (dto.notes ?? null)
        )
          throw new BadRequestException(
            'This settlement request was already used with different details.',
          );
        return;
      }
      const reserved = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM commission_payments WHERE lodge_id=${lodgeId}::uuid AND status IN ('PENDING','FAILED','CANCELLED','RECOVERY_REQUIRED') LIMIT 1`;
      if (reserved.length)
        throw new BadRequestException(
          'A gateway commission payment is pending. Reconcile it before recording an offline adjustment.',
        );
      const issues = await this.reconciliation(tx, lodgeId);
      if (issues.length)
        throw new BadRequestException(
          'Financial reconciliation requires admin review before settlement.',
        );
      const outstanding = await tx.$queryRaw<
        Array<{
          id: string;
          commissionAmount: string;
          allocated: string;
        }>
      >(Prisma.sql`
        SELECT
          l.id,
          l.commission_amount::text AS "commissionAmount",
          (f.deducted_paise/100.0)::numeric(14,2)::text AS allocated
        FROM lodge_commission_ledger l JOIN lodge_booking_financials f ON f.booking_id=l.booking_id
        WHERE l.lodge_id = ${lodgeId}::uuid AND l.status = 'OUTSTANDING'
          AND f.eligible AND f.pending_paise>0
        ORDER BY l.eligible_at ASC, l.created_at ASC
        FOR UPDATE OF l
      `);

      const totalOutstanding = outstanding.reduce(
        (sum, row) => sum + paise(row.commissionAmount) - paise(row.allocated),
        0n,
      );
      if (paise(dto.amount) > totalOutstanding)
        throw new BadRequestException(
          `Settlement exceeds outstanding commission of Rs. ${rupees(totalOutstanding)}.`,
        );

      const settlementRows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        INSERT INTO lodge_commission_settlements (lodge_id, amount, payment_method, reference, notes, settled_by_user_id, idempotency_key)
        VALUES (${lodgeId}::uuid, ${dto.amount}, ${dto.paymentMethod.trim()}, ${dto.reference ?? null}, ${dto.notes ?? null}, ${actorUserId}::uuid, ${dto.idempotencyKey}::uuid)
        RETURNING id
      `);
      const settlementId = settlementRows[0]?.id;

      if (!settlementId) {
        throw new InternalServerErrorException('Commission settlement could not be created.');
      }

      let remaining = paise(dto.amount);
      for (const row of outstanding) {
        if (remaining === 0n) break;
        const due = paise(row.commissionAmount) - paise(row.allocated);
        if (due <= 0n) continue;
        const allocation = remaining < due ? remaining : due;

        await tx.$executeRaw(Prisma.sql`
          INSERT INTO lodge_commission_settlement_allocations (settlement_id, ledger_id, amount)
          VALUES (${settlementId}::uuid, ${row.id}::uuid, ${rupees(allocation)}::numeric)
        `);

        const newAllocated = paise(row.allocated) + allocation;
        if (newAllocated >= paise(row.commissionAmount)) {
          await tx.$executeRaw(Prisma.sql`
            UPDATE lodge_commission_ledger
            SET status = 'SETTLED', settled_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
            WHERE id = ${row.id}::uuid
          `);
        }
        remaining -= allocation;
      }
      await tx.auditLog.create({
        data: {
          action: 'LODGE_COMMISSION_SETTLEMENT_CREATED',
          actorUserId,
          entityId: settlementId,
          entityType: 'lodge_commission_settlement',
          metadata: {
            lodgeId,
            amount: dto.amount,
            paymentMethod: dto.paymentMethod,
            reference: dto.reference ?? null,
          },
        },
      });
    });

    this.publishFinancialChange(lodgeId);
    return this.getReport(lodgeId);
  }

  public async voidTransaction(ledgerId: string, actorUserId: string): Promise<void> {
    let changedLodge: string | null = null;
    await this.prisma.$transaction(async (tx) => {
      const [identity] = await tx.$queryRaw<
        { bookingId: string; lodgeId: string }[]
      >`SELECT booking_id AS "bookingId",lodge_id AS "lodgeId" FROM lodge_commission_ledger WHERE id=${ledgerId}::uuid`;
      if (!identity) throw new NotFoundException('Commission transaction not found.');
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`lodge-finance:${identity.lodgeId}`}::text,0))::text`;
      await tx.$queryRaw`SELECT id FROM bookings WHERE id=${identity.bookingId}::uuid FOR UPDATE`;
      const reserved = await tx.$queryRaw<
        { id: string }[]
      >`SELECT p.id FROM commission_payments p JOIN commission_payment_items i ON i.payment_id=p.id WHERE i.ledger_id=${ledgerId}::uuid AND p.status IN ('PENDING','FAILED','CANCELLED','RECOVERY_REQUIRED') LIMIT 1`;
      if (reserved.length)
        throw new BadRequestException(
          'Reconcile the reserved gateway payment before adjusting this commission.',
        );
      const [row] = await tx.$queryRaw<
        { lodgeId: string; status: string; allocated: string; setOff: string }[]
      >`
        SELECT l.lodge_id AS "lodgeId",l.status,
          COALESCE((SELECT SUM(amount) FROM lodge_commission_settlement_allocations WHERE ledger_id=l.id),0)::text AS allocated,
          COALESCE((SELECT f.partial_set_off_paise/100.0 FROM lodge_booking_financials f WHERE f.booking_id=l.booking_id),0)::text AS "setOff"
        FROM lodge_commission_ledger l WHERE l.id=${ledgerId}::uuid FOR UPDATE OF l`;
      if (!row) throw new NotFoundException('Commission transaction not found.');
      changedLodge = row.lodgeId;
      if (row.status === 'VOIDED')
        throw new BadRequestException('This commission transaction is already voided.');
      if (row.status === 'SETTLED')
        throw new BadRequestException('A settled commission cannot be voided.');
      if (paise(row.allocated) > 0n || paise(row.setOff) > 0n)
        throw new BadRequestException(
          'Settlement payments are already applied to this commission, so it cannot be voided.',
        );
      await tx.$executeRaw`UPDATE lodge_commission_ledger SET status='VOIDED',voided_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=${ledgerId}::uuid`;
      await tx.auditLog.create({
        data: {
          action: 'LODGE_COMMISSION_TRANSACTION_VOIDED',
          actorUserId,
          entityId: ledgerId,
          entityType: 'lodge_commission_ledger',
          metadata: { lodgeId: row.lodgeId },
        },
      });
    });
    if (changedLodge) this.publishFinancialChange(changedLodge);
  }

  private async assertLodge(lodgeId: string): Promise<void> {
    await this.lodgeAccessService.assertLodgeExists(lodgeId);
  }
}
