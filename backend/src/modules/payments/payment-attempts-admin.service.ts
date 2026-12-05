import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  AdminPaymentAttemptActionResult,
  AdminPaymentAttemptDetail,
  AdminPaymentAttemptHistoryItem,
  AdminPaymentAttemptRow,
  AdminPaymentAttemptsPage,
  AdminPaymentAttemptStatus,
  AdminPaymentAttemptStatusCount,
  AuthenticatedUser,
} from '@tuljai/types';

import { AuditLogService } from '../../shared/audit/audit-log.service';
import { BookingsService } from '../bookings/bookings.service';
import type { CreateBookingDto } from '../bookings/dto/booking.dto';
import { PrismaService } from '../prisma/prisma.service';

import { recordUncapturedPaymentOutcome } from './payment-collection-status';
import { RazorpayProvider } from './providers/razorpay.provider';

export const ATTEMPT_STATUSES: AdminPaymentAttemptStatus[] = [
  'PENDING',
  'BANK_PENDING',
  'PAID',
  'FAILED',
  'EXPIRED',
  'NEEDS_REVIEW',
];

/** Default time an attempt may stay "pending from bank" before it is flagged overdue. */
export const BANK_PENDING_DEFAULT_HOURS = 72;
const REVIVED_HOLD_MS = 3 * 60_000;
const AUDIT_ENTITY = 'payment_attempt';

/** One projection shared by rows, filters, pagination and totals. */
const ATTEMPT_STATUS_SQL = Prisma.sql`CASE
  WHEN pi.status = 'CONFIRMED' THEN 'PAID'
  WHEN pi.status = 'PENDING' AND pi.resolution = 'BANK_PENDING' THEN 'BANK_PENDING'
  WHEN pi.status = 'RECOVERY_REQUIRED' THEN 'NEEDS_REVIEW'
  ELSE pi.status END`;

const NAME_SQL = Prisma.sql`COALESCE(NULLIF(b.guest_name, ''), pi.guest_details->>'guestName', u.display_name, 'Pilgrim')`;
const PHONE_SQL = Prisma.sql`COALESCE(NULLIF(b.guest_phone, ''), pi.guest_details->>'guestPhone', u.phone_number)`;

const FROM_SQL = Prisma.sql`FROM payment_intents pi
  LEFT JOIN booking_locks bl ON bl.lock_code = pi.lock_code
  LEFT JOIN bookings b ON b.id = pi.booking_id
  LEFT JOIN users u ON u.id = pi.pilgrim_user_id
  LEFT JOIN users ru ON ru.id = pi.resolved_by_user_id
  LEFT JOIN lodges l ON l.id = COALESCE(b.lodge_id, bl.lodge_id)`;

const SELECT_SQL = Prisma.sql`SELECT
  pi.id,
  pi.amount::text AS amount,
  pi.attempts,
  pi.bank_pending_until AS "bankPendingUntil",
  b.booking_code AS "bookingCode",
  pi.booking_id AS "bookingId",
  COALESCE(b.check_in_date, bl.check_in_date)::text AS "checkInDate",
  COALESCE(b.check_out_date, bl.check_out_date)::text AS "checkOutDate",
  pi.created_at AS "createdAt",
  pi.last_error AS "lastError",
  l.name AS "lodgeName",
  ${NAME_SQL} AS "pilgrimName",
  ${PHONE_SQL} AS "pilgrimPhone",
  pi.provider_order_id AS "providerOrderId",
  pi.provider_payment_id AS "providerPaymentId",
  pi.reference_number AS "referenceNumber",
  pi.resolution,
  pi.resolution_reason AS "resolutionReason",
  pi.resolution_reference AS "resolutionReference",
  pi.resolved_at AS "resolvedAt",
  ru.display_name AS "resolvedByName",
  ${ATTEMPT_STATUS_SQL} AS status,
  pi.guest_details AS "guestDetails"`;

interface AttemptDbRow {
  amount: string;
  attempts: number;
  bankPendingUntil: Date | null;
  bookingCode: string | null;
  bookingId: string | null;
  checkInDate: string | null;
  checkOutDate: string | null;
  createdAt: Date;
  guestDetails: Record<string, unknown> | null;
  id: string;
  lastError: string | null;
  lodgeName: string | null;
  pilgrimName: string;
  pilgrimPhone: string | null;
  providerOrderId: string;
  providerPaymentId: string | null;
  referenceNumber: string;
  resolution: AdminPaymentAttemptRow['resolution'];
  resolutionReason: string | null;
  resolutionReference: string | null;
  resolvedAt: Date | null;
  resolvedByName: string | null;
  status: AdminPaymentAttemptStatus;
}

function toRow(row: AttemptDbRow): AdminPaymentAttemptRow {
  return {
    amount: row.amount,
    attempts: row.attempts,
    bankPendingUntil: row.bankPendingUntil ? row.bankPendingUntil.toISOString() : null,
    bookingCode: row.bookingCode,
    bookingId: row.bookingId,
    checkInDate: row.checkInDate,
    checkOutDate: row.checkOutDate,
    createdAt: row.createdAt.toISOString(),
    id: row.id,
    lastError: row.lastError,
    lodgeName: row.lodgeName,
    pilgrimName: row.pilgrimName,
    pilgrimPhone: row.pilgrimPhone,
    providerOrderId: row.providerOrderId,
    providerPaymentId: row.providerPaymentId,
    referenceNumber: row.referenceNumber,
    resolution: row.resolution,
    resolutionReason: row.resolutionReason,
    resolutionReference: row.resolutionReference,
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    resolvedByName: row.resolvedByName,
    status: row.status,
  };
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function toE164(value: string | null): string | null {
  const digits = (value ?? '').replace(/[\s-]/g, '');
  if (/^\+[1-9]\d{7,14}$/.test(digits)) return digits;
  if (/^[6-9]\d{9}$/.test(digits)) return `+91${digits}`;
  return null;
}

@Injectable()
export class PaymentAttemptsAdminService {
  private readonly logger = new Logger(PaymentAttemptsAdminService.name);

  public constructor(
    private readonly prisma: PrismaService,
    private readonly bookingsService: BookingsService,
    private readonly razorpayProvider: RazorpayProvider,
    private readonly auditLogService: AuditLogService,
  ) {}

  /** Every online checkout attempt, paid or not, newest first. */
  public async list(input: {
    page: number;
    pageSize: number;
    search?: string;
    status?: AdminPaymentAttemptStatus;
  }): Promise<AdminPaymentAttemptsPage> {
    const base: Prisma.Sql[] = [];
    if (input.search) {
      const like = `%${input.search.replace(/^#/u, '')}%`;
      base.push(
        Prisma.sql`(pi.reference_number ILIKE ${like} OR b.booking_code ILIKE ${like} OR pi.provider_order_id ILIKE ${like}
          OR pi.provider_payment_id ILIKE ${like} OR pi.resolution_reference ILIKE ${like}
          OR ${NAME_SQL} ILIKE ${like} OR ${PHONE_SQL} ILIKE ${like} OR l.name ILIKE ${like})`,
      );
    }
    const filtered = input.status
      ? [...base, Prisma.sql`(${ATTEMPT_STATUS_SQL}) = ${input.status}`]
      : base;
    const whereBase = base.length ? Prisma.sql`WHERE ${Prisma.join(base, ' AND ')}` : Prisma.empty;
    const whereFiltered = filtered.length
      ? Prisma.sql`WHERE ${Prisma.join(filtered, ' AND ')}`
      : Prisma.empty;
    const offset = (input.page - 1) * input.pageSize;

    const [rows, totals, counts] = await Promise.all([
      this.prisma.$queryRaw<AttemptDbRow[]>(Prisma.sql`
        ${SELECT_SQL}
        ${FROM_SQL}
        ${whereFiltered}
        ORDER BY pi.created_at DESC
        LIMIT ${input.pageSize} OFFSET ${offset}
      `),
      this.prisma.$queryRaw<Array<{ total: number }>>(Prisma.sql`
        SELECT COUNT(*)::int AS total ${FROM_SQL} ${whereFiltered}
      `),
      this.prisma.$queryRaw<Array<{ amount: string; count: number; status: AdminPaymentAttemptStatus }>>(
        Prisma.sql`
        SELECT ${ATTEMPT_STATUS_SQL} AS status, COUNT(*)::int AS count,
          COALESCE(SUM(pi.amount), 0)::text AS amount
        ${FROM_SQL}
        ${whereBase}
        GROUP BY ${ATTEMPT_STATUS_SQL}
      `,
      ),
    ]);

    const totalItems = totals[0]?.total ?? 0;
    const statusCounts: AdminPaymentAttemptStatusCount[] = ATTEMPT_STATUSES.map((status) => {
      const found = counts.find((row) => row.status === status);
      return { amount: found?.amount ?? '0', count: found?.count ?? 0, status };
    });
    return {
      items: rows.map(toRow),
      page: input.page,
      pageSize: input.pageSize,
      statusCounts,
      totalItems,
      totalPages: Math.max(1, Math.ceil(totalItems / input.pageSize)),
    };
  }

  public async detail(id: string): Promise<AdminPaymentAttemptDetail> {
    const rows = await this.prisma.$queryRaw<AttemptDbRow[]>(Prisma.sql`
      ${SELECT_SQL} ${FROM_SQL} WHERE pi.id = ${id}::uuid LIMIT 1
    `);
    const row = rows[0];
    if (!row) throw new NotFoundException('Payment attempt not found');

    const [gatewayPayments, history] = await Promise.all([
      this.readGatewayPayments(row.providerOrderId),
      this.readHistory(id),
    ]);
    const guest = row.guestDetails
      ? {
          adults: count(row.guestDetails.numberOfAdults),
          children: count(row.guestDetails.numberOfChildren),
          email: text(row.guestDetails.guestEmail),
          name: text(row.guestDetails.guestName),
          phone: text(row.guestDetails.guestPhone),
        }
      : null;
    return {
      ...toRow(row),
      canKeepPending: row.status === 'PENDING' || row.status === 'EXPIRED' || row.status === 'BANK_PENDING',
      canMarkFailed: row.status === 'PENDING' || row.status === 'BANK_PENDING' || row.status === 'EXPIRED',
      // Older booking-first payments are resolved from their booking, not from here.
      canMarkPaid: row.status !== 'PAID' && !row.bookingId,
      gatewayPayments,
      guest,
      history,
    };
  }

  /**
   * Admin confirms the money arrived (bank / UTR). Creates the booking from the saved
   * checkout details exactly like a gateway-confirmed payment. If the booking cannot be
   * created (room gone, no saved details) the payment is still recorded as NEEDS_REVIEW so
   * the confirmation is never lost and the money can be refunded or re-allocated.
   */
  public async markPaid(
    id: string,
    admin: AuthenticatedUser,
    input: { notes?: string; reference: string },
  ): Promise<AdminPaymentAttemptActionResult> {
    const reference = input.reference.trim();
    const intent = await this.prisma.paymentIntent.findUnique({ where: { id } });
    if (!intent) throw new NotFoundException('Payment attempt not found');
    if (intent.status === 'CONFIRMED') throw new ConflictException('This payment is already marked paid');
    if (intent.bookingId) {
      throw new BadRequestException(
        'This is an older booking-first payment. Resolve it from the booking page instead.',
      );
    }
    const duplicate = await this.prisma.paymentIntent.findFirst({
      where: { id: { not: id }, resolutionReference: reference },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictException('This reference is already recorded against another attempt');
    }

    const resolved = {
      bankPendingUntil: null,
      resolution: 'MANUAL_PAID',
      resolutionReason: input.notes?.trim() || null,
      resolutionReference: reference,
      resolvedAt: new Date(),
      resolvedByUserId: admin.id,
    } as const;
    const lock = await this.prisma.bookingLock.findUnique({ where: { lockCode: intent.lockCode } });

    let failure: string | null = null;
    let usedAccountDetails = false;
    let guestDto: CreateBookingDto | null = null;
    if (!lock || lock.providerOrderId !== intent.providerOrderId) {
      failure = 'The room hold for this attempt no longer exists, so no booking could be created.';
    } else if (intent.guestDetails) {
      guestDto = intent.guestDetails as unknown as CreateBookingDto;
    } else {
      // The pilgrim never reached the Pay tap, so no checkout details were saved. Fall back to
      // the pilgrim's account details and their latest uploaded ID proof.
      const fallback = await this.guestFromAccount(intent.pilgrimUserId, intent.lockCode);
      if (typeof fallback === 'string') failure = fallback;
      else {
        guestDto = fallback;
        usedAccountDetails = true;
      }
    }

    if (!failure && lock && guestDto) {
      const snapshot = { expiresAt: lock.expiresAt, status: lock.status };
      let revived = false;
      try {
        if (lock.status !== 'CONSUMED') {
          const revive = await this.prisma.bookingLock.updateMany({
            data: { expiresAt: new Date(Date.now() + REVIVED_HOLD_MS), status: 'ACTIVE' },
            where: { id: lock.id, status: { in: ['ACTIVE', 'EXPIRED', 'RELEASED'] } },
          });
          revived = revive.count === 1;
        }
        await this.bookingsService.createPrepaidBooking(
          guestDto,
          { id: intent.pilgrimUserId, isActive: true, phoneNumber: null, roles: ['PILGRIM'] },
          {
            amount: Math.round(Number(intent.amount) * 100),
            currency: 'INR',
            providerOrderId: intent.providerOrderId,
            providerPaymentId: `manual:${reference}`,
          },
        );
      } catch (error) {
        if (revived) {
          await this.prisma.bookingLock
            .updateMany({ data: snapshot, where: { id: lock.id, status: 'ACTIVE' } })
            .catch(() => undefined);
        }
        if (!(error instanceof BadRequestException || error instanceof ConflictException)) throw error;
        failure =
          error.message === 'ROOM_UNAVAILABLE_AFTER_PAYMENT'
            ? 'The room is no longer available for these dates.'
            : error.message;
      }
    }

    if (failure) {
      await this.prisma.paymentIntent.update({
        data: { ...resolved, lastError: 'MANUAL_PAID_BOOKING_NOT_CREATED', status: 'RECOVERY_REQUIRED' },
        where: { id },
      });
    } else {
      await this.prisma.paymentIntent.update({
        data: { ...resolved, lastError: null, status: 'CONFIRMED' },
        where: { id },
      });
      await this.prisma.$executeRaw`UPDATE payment_collections
        SET notes = ${`Marked paid manually by admin. Bank reference / UTR: ${reference}`},
            updated_at = CURRENT_TIMESTAMP
        WHERE provider_order_id = ${intent.providerOrderId} AND method = 'ONLINE'`;
    }
    await this.audit(admin, id, 'PAYMENT_ATTEMPT_MARKED_PAID', {
      bookingCreated: !failure,
      failure,
      from: intent.status,
      usedAccountDetails,
      notes: input.notes?.trim() || null,
      reference,
    });
    return {
      attempt: await this.detail(id),
      bookingCreated: !failure,
      message: failure
        ? `Payment recorded, but the booking was not created: ${failure} Refund the pilgrim or rebook them manually.`
        : usedAccountDetails
          ? "Marked as paid and the booking has been confirmed. No checkout details were saved, so it uses the pilgrim's account name and phone and their latest ID proof."
          : 'Marked as paid and the booking has been confirmed.',
    };
  }

  /** Admin confirms the payment did not go through. Frees the room and the pilgrim to retry. */
  public async markFailed(
    id: string,
    admin: AuthenticatedUser,
    input: { reason: string },
  ): Promise<AdminPaymentAttemptActionResult> {
    const reason = input.reason.trim();
    const intent = await this.prisma.paymentIntent.findUnique({ where: { id } });
    if (!intent) throw new NotFoundException('Payment attempt not found');
    if (intent.status === 'CONFIRMED') throw new ConflictException('A paid attempt cannot be marked failed');
    if (intent.status === 'RECOVERY_REQUIRED') {
      throw new BadRequestException(
        'Money was captured for this attempt. Refund it from Refunds, or mark it paid.',
      );
    }
    if (intent.status === 'FAILED') throw new ConflictException('This attempt is already marked failed');

    await this.prisma.paymentIntent.update({
      data: {
        bankPendingUntil: null,
        lastError: 'ADMIN_MARKED_FAILED',
        resolution: 'MANUAL_FAILED',
        resolutionReason: reason,
        resolvedAt: new Date(),
        resolvedByUserId: admin.id,
        status: 'FAILED',
      },
      where: { id },
    });
    // Plain sequential writes: the decision is recorded first, and a held room expires by itself.
    await this.releaseHold(intent.lockCode);
    if (intent.bookingId) {
      await recordUncapturedPaymentOutcome(this.prisma, intent.providerOrderId, 'FAILED');
    }
    await this.audit(admin, id, 'PAYMENT_ATTEMPT_MARKED_FAILED', { from: intent.status, reason });
    return { attempt: await this.detail(id), message: 'Marked as failed. The pilgrim can book again.' };
  }

  /**
   * The bank has not confirmed yet. The attempt stays pending for a defined window and is
   * flagged overdue afterwards. The room hold is released so the pilgrim is free to start
   * a new payment and booking meanwhile; a late bank success is picked up by the reconciler.
   */
  public async keepPending(
    id: string,
    admin: AuthenticatedUser,
    input: { hours?: number; note?: string },
  ): Promise<AdminPaymentAttemptActionResult> {
    const intent = await this.prisma.paymentIntent.findUnique({ where: { id } });
    if (!intent) throw new NotFoundException('Payment attempt not found');
    if (intent.status !== 'PENDING' && intent.status !== 'EXPIRED') {
      throw new BadRequestException('Only pending or expired attempts can be kept pending from the bank');
    }
    const hours = input.hours ?? BANK_PENDING_DEFAULT_HOURS;
    const until = new Date(Date.now() + hours * 3_600_000);
    await this.prisma.paymentIntent.update({
      data: {
        bankPendingUntil: until,
        lastError: null,
        nextCheckAt: new Date(),
        resolution: 'BANK_PENDING',
        resolutionReason: input.note?.trim() || null,
        resolvedAt: new Date(),
        resolvedByUserId: admin.id,
        status: 'PENDING',
      },
      where: { id },
    });
    await this.releaseHold(intent.lockCode);
    await this.audit(admin, id, 'PAYMENT_ATTEMPT_KEPT_PENDING', {
      from: intent.status,
      hours,
      note: input.note?.trim() || null,
      until: until.toISOString(),
    });
    return {
      attempt: await this.detail(id),
      message: `Kept pending from the bank for ${hours} hours. The pilgrim can book again meanwhile.`,
    };
  }

  /** Guest details from the pilgrim's account when checkout details were never saved. */
  private async guestFromAccount(userId: string, lockCode: string): Promise<CreateBookingDto | string> {
    const [user, proof] = await Promise.all([
      this.prisma.user.findUnique({
        select: { displayName: true, phoneNumber: true },
        where: { id: userId },
      }),
      this.prisma.guestIdProofUpload.findFirst({
        orderBy: { createdAt: 'desc' },
        select: { mimeType: true, originalName: true, sizeBytes: true, storagePath: true },
        where: { deletedAt: null, userId },
      }),
    ]);
    const name = user?.displayName?.trim();
    const phone = toE164(user?.phoneNumber ?? null);
    if (!name || !phone) {
      return "No checkout details were saved and the pilgrim's account has no name or phone number to use, so no booking could be created.";
    }
    if (!proof) {
      return 'No checkout details or ID proof were saved for this pilgrim, so no booking could be created.';
    }
    return {
      checkoutDateFlexible: false,
      guestIdProofMimeType: proof.mimeType,
      guestIdProofOriginalName: proof.originalName,
      guestIdProofSizeBytes: proof.sizeBytes,
      guestIdProofStoragePath: proof.storagePath,
      guestName: name.slice(0, 120),
      guestPhone: phone,
      lockCode,
      numberOfAdults: 1,
      numberOfChildren: 0,
      paymentMethod: 'ONLINE',
    };
  }

  /** Frees the room hold so the pilgrim can book again. A failure here is harmless: holds expire. */
  private async releaseHold(lockCode: string): Promise<void> {
    await this.prisma.bookingLock
      .updateMany({
        data: { expiresAt: new Date(), status: 'RELEASED' },
        where: { lockCode, status: 'ACTIVE' },
      })
      .catch(() => this.logger.warn('Could not release a room hold after a payment decision'));
  }

  private async readGatewayPayments(orderId: string): Promise<AdminPaymentAttemptDetail['gatewayPayments']> {
    try {
      const payments = await this.razorpayProvider.getOrderPayments(orderId);
      return payments.map((payment) => ({
        amount: (payment.amount / 100).toFixed(2),
        id: payment.id,
        method: payment.method ?? null,
        status: payment.status,
      }));
    } catch {
      this.logger.warn('Gateway payment read failed for a payment attempt detail');
      return null;
    }
  }

  private async readHistory(id: string): Promise<AdminPaymentAttemptHistoryItem[]> {
    const logs = await this.prisma.auditLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: 30,
      where: { entityId: id, entityType: AUDIT_ENTITY },
    });
    const actorIds = [...new Set(logs.map((log) => log.actorUserId).filter((v): v is string => !!v))];
    const actors = actorIds.length
      ? await this.prisma.user.findMany({
          select: { displayName: true, id: true },
          where: { id: { in: actorIds } },
        })
      : [];
    const names = new Map(actors.map((actor) => [actor.id, actor.displayName]));
    return logs.map((log) => {
      const meta = (log.metadata ?? {}) as Record<string, unknown>;
      const detail =
        text(meta.reference) ?? text(meta.reason) ?? text(meta.note) ?? text(meta.failure) ?? null;
      return {
        action: log.action,
        actorName: log.actorUserId ? (names.get(log.actorUserId) ?? null) : null,
        createdAt: log.createdAt.toISOString(),
        detail,
      };
    });
  }

  private async audit(
    admin: AuthenticatedUser,
    id: string,
    action: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await this.auditLogService.create({
      action,
      actorUserId: admin.id,
      entityId: id,
      entityType: AUDIT_ENTITY,
      metadata,
    });
  }
}
