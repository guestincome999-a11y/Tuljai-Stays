import { randomUUID } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthenticatedUser, Booking } from '@tuljai/types';

import { BookingLocksService } from '../bookings/booking-locks.service';
import { BookingsService } from '../bookings/bookings.service';
import { enqueueBookingConfirmation } from '../bookings/confirmation-outbox';
import type { CreateBookingDto, CreateBookingLockDto } from '../bookings/dto/booking.dto';
import { lockInventory } from '../bookings/inventory-lock';
import { CommissionPaymentService } from '../lodges/commission-payment.service';
import { NotificationEventsService } from '../notifications/notification-events.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  assertPaymentMode,
  paymentSnapshot,
  readPaymentConfiguration,
  snapshotPayment,
} from '../settings/payment-configuration';

import { recordUncapturedPaymentOutcome } from './payment-collection-status';
import { PaymentNotificationsService } from './payment-notifications.service';
import { createIdempotentPaymentOrder } from './payment-order-idempotency';
import type { PaymentProvider } from './payment-provider';
import { resolveGatewayPayment, UNRESOLVED_PAYMENT_STATUSES } from './payment-resolution';
import { RazorpayProvider } from './providers/razorpay.provider';
import { RefundsService } from './refunds.service';

const PAYMENT_RECONCILIATION_MAX_DELAY_MS = 5 * 60_000;
const UNPAID_ORDER_EXPIRY_MS = 10 * 60_000;
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  public constructor(
    private readonly bookingLocksService: BookingLocksService,
    private readonly bookingsService: BookingsService,
    private readonly prisma: PrismaService,
    private readonly razorpayProvider: RazorpayProvider,
    private readonly paymentNotificationsService: PaymentNotificationsService,
    private readonly notificationEventsService: NotificationEventsService,
    private readonly refundsService: RefundsService,
    private readonly commissionPayments: CommissionPaymentService,
  ) {}

  public ensureOnlinePaymentsEnabled(enabled: boolean): void {
    if (!enabled) throw new BadRequestException('Online payments are currently unavailable');
  }

  public async createPayment(
    provider: PaymentProvider,
    input: Parameters<PaymentProvider['createPayment']>[0],
  ) {
    return provider.createPayment(input);
  }

  public async verifyPayment(
    provider: PaymentProvider,
    input: Parameters<PaymentProvider['verifyPayment']>[0],
  ) {
    return provider.verifyPayment(input);
  }

  public async refundPayment(provider: PaymentProvider, paymentId: string, amount?: number) {
    return provider.refundPayment(paymentId, amount);
  }

  public async createBookingOrder(bookingId: string, pilgrimUserId: string) {
    const initial = await this.prisma.booking.findFirst({
      where: { id: bookingId, pilgrimUserId, deletedAt: null },
      select: { status: true, totalAmount: true, bookingCode: true, paymentSnapshot: true },
    });
    if (!initial) throw new NotFoundException('Booking not found');
    if (paymentSnapshot(initial.paymentSnapshot)?.mode === 'PAY_AT_LODGE')
      throw new BadRequestException('This booking is payable at the lodge');
    if (initial.status !== 'PENDING_OWNER_APPROVAL')
      throw new BadRequestException('This booking is not waiting for online payment');
    const priorCollections = await this.prisma.$queryRaw<
      Array<{ provider_order_id: string | null }>
    >`
      SELECT provider_order_id FROM payment_collections WHERE booking_id = ${bookingId}::uuid AND method = 'ONLINE' ORDER BY created_at DESC LIMIT 1`;
    const priorOrderId = priorCollections[0]?.provider_order_id ?? null;
    const priorIntent = priorOrderId
      ? await this.prisma.paymentIntent.findUnique({ where: { providerOrderId: priorOrderId } })
      : null;
    if (priorOrderId && priorIntent?.status === 'EXPIRED') {
      const [previousPayments, previousOrder] = await Promise.all([
        this.razorpayProvider.getOrderPayments(priorOrderId),
        this.razorpayProvider.getOrder(priorOrderId),
      ]);
      const remainsUnpaid =
        (previousPayments.length === 0 &&
          previousOrder.status === 'created' &&
          previousOrder.attempts === 0 &&
          previousOrder.amount_paid === 0) ||
        (previousPayments.length > 0 &&
          previousPayments.every((payment) => payment.status === 'failed') &&
          previousOrder.status !== 'paid' &&
          previousOrder.amount_paid === 0);
      if (!remainsUnpaid) {
        await this.reconcileOrder(priorOrderId, previousPayments, previousOrder);
        throw new ConflictException(
          'The previous payment is still being checked. Do not start another payment yet.',
        );
      }
    }
    const preparedOrder =
      priorOrderId && priorIntent?.status !== 'EXPIRED'
        ? null
        : await createIdempotentPaymentOrder(
            this.prisma,
            this.razorpayProvider,
            priorOrderId ? `booking:${bookingId}:after:${priorOrderId}` : `booking:${bookingId}`,
            {
              amount: Math.round(Number(initial.totalAmount) * 100),
              bookingId,
              currency: 'INR',
              receipt: initial.bookingCode,
            },
          );
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${bookingId}::uuid AND pilgrim_user_id = ${pilgrimUserId}::uuid FOR UPDATE`;
        const booking = await tx.booking.findFirst({
          select: { id: true, bookingCode: true, totalAmount: true, status: true, lodgeId: true },
          where: { deletedAt: null, id: bookingId, pilgrimUserId },
        });
        if (!booking) throw new NotFoundException('Booking not found');
        if (booking.status !== 'PENDING_OWNER_APPROVAL') {
          throw new BadRequestException('This booking is not waiting for online payment');
        }

        const existing = await tx.$queryRaw<
          Array<{ id: string; status: string; provider_order_id: string | null }>
        >`
      SELECT id, status, provider_order_id FROM payment_collections
      WHERE booking_id = ${bookingId}::uuid AND method = 'ONLINE'
      ORDER BY created_at DESC LIMIT 1
    `;
        if (existing[0]?.status === 'PAID')
          throw new BadRequestException('This booking is already paid');

        const amountPaise = Math.round(Number(booking.totalAmount) * 100);
        if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
          throw new BadRequestException('Booking has an invalid payment amount');
        }

        if (existing[0]?.provider_order_id) {
          const existingIntent = await tx.paymentIntent.findUnique({
            where: { providerOrderId: existing[0].provider_order_id },
          });
          if (existingIntent?.status !== 'EXPIRED') {
            await tx.paymentIntent.upsert({
              where: { providerOrderId: existing[0].provider_order_id },
              update: {},
              create: {
                lockCode: `legacy:${bookingId}`,
                pilgrimUserId,
                providerOrderId: existing[0].provider_order_id,
                bookingId,
                amount: Number(booking.totalAmount),
              },
            });
            return {
              bookingId,
              keyId: process.env.RAZORPAY_KEY_ID,
              orderId: existing[0].provider_order_id,
              amount: amountPaise,
              currency: 'INR',
            };
          }
        }

        const order = preparedOrder;
        if (!order || order.amount !== amountPaise)
          throw new ConflictException('Booking price changed; refresh checkout before payment');

        if (existing[0]?.id) {
          await tx.$executeRaw`
        UPDATE payment_collections SET provider = 'RAZORPAY', amount = ${Number(booking.totalAmount)},
          status = 'PENDING', provider_order_id = ${order.orderId}, provider_payment_id = NULL,
          provider_reference = NULL, paid_at = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE id = ${existing[0].id}::uuid
      `;
        } else {
          await tx.$executeRaw`
        INSERT INTO payment_collections (booking_id, method, provider, amount, status, provider_order_id)
        VALUES (${bookingId}::uuid, 'ONLINE', 'RAZORPAY', ${Number(booking.totalAmount)}, 'PENDING', ${order.orderId})
      `;
        }

        await tx.paymentIntent.create({
          data: {
            lockCode: `legacy:${bookingId}:${order.orderId}`,
            pilgrimUserId,
            providerOrderId: order.orderId,
            bookingId,
            amount: Number(booking.totalAmount),
          },
        });

        return {
          bookingId,
          keyId: process.env.RAZORPAY_KEY_ID,
          orderId: order.orderId,
          amount: order.amount,
          currency: order.currency,
        };
      },
      { timeout: 25_000 },
    );
  }

  /**
   * One-round-trip version of "lock the room, then create its Razorpay order".
   * The pilgrim app calls this in the background as soon as the guest picks
   * their dates, so the room is held and the order is ready long before they
   * tap Pay. Online payments are checked first so no hold is created when
   * they're disabled, and the hold is released again if order creation fails.
   */
  public async createPrepaidHold(
    dto: CreateBookingLockDto,
    user: AuthenticatedUser,
    idempotencyKey?: string,
  ) {
    const started = performance.now();
    assertPaymentMode(await readPaymentConfiguration(this.prisma), dto.paymentMethod ?? 'ONLINE');
    const authorized = performance.now();
    const earlier = await this.prisma.bookingLock.findMany({
      where: {
        pilgrimUserId: user.id,
        lodgeId: dto.lodgeId,
        roomTypeId: dto.roomTypeId,
        checkInDate: new Date(dto.checkInDate),
        checkOutDate: new Date(dto.checkOutDate),
        paymentProtected: true,
        status: 'ACTIVE',
      },
      select: { providerOrderId: true },
    });
    for (const previous of earlier)
      if (previous.providerOrderId) await this.reconcileOrder(previous.providerOrderId);
    const lock = await this.bookingLocksService.createLock(dto, user, idempotencyKey);
    const held = performance.now();
    try {
      return await this.createPrepaidOrder(lock.lockCode, user, dto.paymentMethod ?? 'ONLINE');
    } catch (error) {
      // Preserve a keyed hold after an unknown gateway result so a retry can recover its order.
      if (!idempotencyKey || error instanceof BadRequestException)
        await this.bookingLocksService.releaseLock(lock.lockCode, user).catch(() => undefined);
      throw error;
    } finally {
      this.logger.log({
        operation: 'prepaid_hold',
        authorizationMs: Math.round(authorized - started),
        holdMs: Math.round(held - authorized),
        orderMs: Math.round(performance.now() - held),
        totalMs: Math.round(performance.now() - started),
      });
    }
  }

  public async releasePrepaidHold(lockCode: string, user: AuthenticatedUser) {
    return { released: await this.bookingLocksService.releaseLock(lockCode, user) };
  }

  /** Freeze validated guest details before opening checkout, so recovery needs no app callback. */
  public async preparePrepaidIntent(dto: CreateBookingDto, user: AuthenticatedUser) {
    const [lock, existing] = await Promise.all([
      this.prisma.bookingLock.findFirst({
        where: { lockCode: dto.lockCode, pilgrimUserId: user.id },
      }),
      this.prisma.paymentIntent.findFirst({
        where: { lockCode: dto.lockCode, pilgrimUserId: user.id },
      }),
    ]);
    if (!lock?.providerOrderId || lock.orderAmount === null)
      throw new BadRequestException('Payment hold not found');
    if (existing?.providerOrderId === lock.providerOrderId && existing.status === 'CONFIRMED')
      return { ready: true };
    if (lock.status !== 'ACTIVE' || lock.expiresAt <= new Date())
      throw new BadRequestException('Payment hold expired; check payment status before retrying');
    if (
      existing?.providerOrderId === lock.providerOrderId &&
      existing.guestDetails &&
      JSON.stringify(existing.guestDetails) === JSON.stringify(dto)
    )
      return { ready: true };
    const storedTerms = paymentSnapshot(lock.paymentSnapshot);
    const terms = storedTerms ? { ...storedTerms } : null;
    if (terms && terms.mode !== dto.paymentMethod)
      throw new BadRequestException('Payment mode does not match this order');
    if (terms?.mode === 'PARTIAL') {
      // Current clients show the policy in Terms & Conditions. Older clients
      // still submit a checkbox result, which must never be inferred or ignored.
      if (
        (dto.partialPolicyAccepted !== undefined && dto.partialPolicyAccepted !== true) ||
        dto.paymentPolicyVersion !== terms.configuration.paymentPolicyVersion
      )
        throw new BadRequestException('Payment terms do not match this order. Refresh checkout.');
      if (dto.partialPolicyAccepted === true && !terms.policyAcceptedAt) {
        terms.policyAcceptedAt = new Date().toISOString();
        terms.policyAcceptedBy = user.id;
        await this.prisma.bookingLock.updateMany({
          where: { id: lock.id, paymentSnapshot: { equals: lock.paymentSnapshot! } },
          data: { paymentSnapshot: terms as unknown as Prisma.InputJsonValue },
        });
      }
    }
    await this.bookingsService.validatePrepaidGuest(dto, user, lock.roomTypeId);
    const details = JSON.parse(JSON.stringify(dto)) as Prisma.InputJsonValue;
    await this.prisma.$transaction(async (tx) => {
      const scope = `payment:${user.id}`;
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${scope}, 0))`;
      await lockInventory(tx, lock.roomTypeId);
      const other = await tx.bookingLock.findFirst({
        where: {
          pilgrimUserId: user.id,
          lodgeId: lock.lodgeId,
          roomTypeId: lock.roomTypeId,
          checkInDate: lock.checkInDate,
          checkOutDate: lock.checkOutDate,
          id: { not: lock.id },
          status: 'ACTIVE',
          paymentProtected: true,
        },
      });
      if (other)
        throw new ConflictException({
          message: 'An earlier payment is unresolved. Do not pay again.',
          orderId: other.providerOrderId,
          newCheckoutAllowed: false,
        });
      const current = await tx.paymentIntent.findUniqueOrThrow({
        where: { providerOrderId: lock.providerOrderId! },
      });
      if (!UNRESOLVED_PAYMENT_STATUSES.includes(current.status))
        throw new ConflictException('This payment session ended. Start a new checkout.');
      const protectedHold = await tx.bookingLock.updateMany({
        where: { id: lock.id, status: 'ACTIVE', expiresAt: { gt: new Date() } },
        data: { paymentProtected: true },
      });
      if (!protectedHold.count) throw new ConflictException('Payment hold expired');
      await tx.paymentIntent.update({ where: { id: current.id }, data: { guestDetails: details } });
    });
    return { ready: true };
  }

  public async recoveryReference(
    user: AuthenticatedUser,
    savedOrderId?: string,
    scope?: Partial<CreateBookingLockDto>,
  ) {
    const scoped = scope && Object.values(scope).some((value) => value !== undefined);
    if (scoped) {
      if (!scope.lodgeId || !scope.roomTypeId || !scope.checkInDate || !scope.checkOutDate)
        throw new BadRequestException(
          'Payment recovery requires the lodge, room type and both stay dates',
        );
      const matches = await this.prisma.$queryRaw<Array<{ orderId: string }>>`
        SELECT i.provider_order_id AS "orderId" FROM payment_intents i
        LEFT JOIN booking_locks h ON h.lock_code=i.lock_code
        LEFT JOIN bookings b ON b.id=i.booking_id
        WHERE i.pilgrim_user_id=${user.id}::uuid
          AND COALESCE(h.lodge_id,b.lodge_id)=${scope.lodgeId}::uuid
          AND COALESCE(h.room_type_id,b.room_type_id)=${scope.roomTypeId}::uuid
          AND COALESCE(h.check_in_date,b.check_in_date)=${scope.checkInDate}::date
          AND COALESCE(h.check_out_date,b.check_out_date)=${scope.checkOutDate}::date
          AND (i.provider_order_id=${savedOrderId ?? ''} OR
            (i.status IN ('PENDING','RECOVERY_REQUIRED') AND
              (i.guest_details IS NOT NULL OR i.booking_id IS NOT NULL OR h.payment_protected)))
        ORDER BY (i.provider_order_id=${savedOrderId ?? ''}) DESC,i.created_at DESC LIMIT 1`;
      if (matches[0]) return { orderId: matches[0].orderId };
      // An unrelated recovery reference stays saved; its original obligation is still protected.
      const owned = savedOrderId
        ? await this.prisma.paymentIntent.findFirst({
            where: { providerOrderId: savedOrderId, pilgrimUserId: user.id },
            select: { id: true },
          })
        : null;
      return { orderId: null, keepSavedReference: Boolean(owned) };
    }
    if (savedOrderId && savedOrderId.length <= 100) {
      const owned = await this.prisma.paymentIntent.findFirst({
        where: { providerOrderId: savedOrderId, pilgrimUserId: user.id },
      });
      if (owned) return { orderId: owned.providerOrderId };
    }
    const pending = await this.prisma.paymentIntent.findFirst({
      where: {
        pilgrimUserId: user.id,
        status: { in: UNRESOLVED_PAYMENT_STATUSES },
        OR: [{ guestDetails: { not: Prisma.DbNull } }, { bookingId: { not: null } }],
      },
      orderBy: { createdAt: 'desc' },
      select: { providerOrderId: true },
    });
    return { orderId: pending?.providerOrderId ?? null };
  }

  public async paymentStatus(orderId: string, user: AuthenticatedUser) {
    const intent = await this.prisma.paymentIntent.findFirst({
      where: { providerOrderId: orderId, pilgrimUserId: user.id },
    });
    if (!intent) throw new NotFoundException('Payment intent not found');
    await this.reconcileOrder(orderId);
    const latest = await this.prisma.paymentIntent.findUniqueOrThrow({ where: { id: intent.id } });
    const newCheckoutAllowed =
      latest.status === 'REFUNDED' ||
      (['FAILED', 'EXPIRED'].includes(latest.status) &&
        latest.lastError === 'GATEWAY_VERIFIED_UNPAID');
    const paymentState =
      latest.status === 'CONFIRMED'
        ? 'SUCCESS'
        : latest.status === 'RECOVERY_REQUIRED'
          ? 'RECONCILIATION_REQUIRED'
          : latest.lastError === 'GATEWAY_CREATED'
            ? 'CREATED'
            : latest.lastError === 'GATEWAY_AUTHORIZED'
              ? 'AUTHORIZED'
              : latest.status;
    return {
      status: latest.status,
      paymentState,
      newCheckoutAllowed,
      gatewayStatus: paymentState.toLowerCase(),
      booking:
        latest.status === 'CONFIRMED' && latest.bookingId
          ? await this.bookingsService.getBookingById(latest.bookingId, user)
          : null,
      bookingId: latest.bookingId,
      recoveryRequired: latest.status === 'RECOVERY_REQUIRED',
      referenceNumber: latest.referenceNumber,
      noPaymentMade: newCheckoutAllowed,
      retryCheckout:
        latest.lastError === 'GATEWAY_CREATED' && latest.guestDetails && latest.lockCode
          ? await this.preparedCheckout(latest.lockCode, latest.guestDetails, user)
          : null,
    };
  }

  private async preparedCheckout(lockCode: string, details: unknown, user: AuthenticatedUser) {
    const hold = await this.prisma.bookingLock.findFirst({
      where: { lockCode, pilgrimUserId: user.id },
      include: { lodge: { select: { name: true } } },
    });
    if (!hold || hold.status !== 'ACTIVE' || !hold.providerOrderId || hold.orderAmount === null)
      return null;
    return {
      lodgeName: hold.lodge.name,
      checkInDate: hold.checkInDate.toISOString().slice(0, 10),
      checkOutDate: hold.checkOutDate.toISOString().slice(0, 10),
      guestDetails: details,
      order: {
        lockCode,
        orderId: hold.providerOrderId,
        amount: Math.round(Number(hold.orderAmount) * 100),
        currency: 'INR',
        keyId: process.env.RAZORPAY_KEY_ID,
      },
    };
  }

  public async listRecoveryRequired() {
    const intents = await this.prisma.paymentIntent.findMany({
      where: { status: 'RECOVERY_REQUIRED' },
      orderBy: { updatedAt: 'desc' },
      take: 100,
      select: {
        id: true,
        providerOrderId: true,
        providerPaymentId: true,
        bookingId: true,
        amount: true,
        currency: true,
        status: true,
        lastError: true,
        attempts: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    const unmatchedEvents = await this.prisma.$queryRaw<
      Array<{
        id: string;
        event_type: string;
        provider_order_id: string;
        provider_payment_id: string;
        created_at: Date;
      }>
    >`
      SELECT e.id, e.event_type, e.provider_order_id, e.provider_payment_id, e.created_at
      FROM payment_webhook_events e LEFT JOIN payment_intents i ON i.provider_order_id=e.provider_order_id
      WHERE i.id IS NULL ORDER BY e.created_at DESC LIMIT 100`;
    const orderRequests = await this.prisma.paymentOrderRequest.findMany({
      where: { status: { in: ['CREATING', 'UNKNOWN'] } },
      orderBy: { updatedAt: 'desc' },
      take: 100,
    });
    return { intents, unmatchedEvents, orderRequests };
  }

  public async receiveWebhook(
    rawBody: Buffer,
    signature: string | undefined,
    eventId: string | undefined,
  ) {
    if (!this.razorpayProvider.verifyWebhook(rawBody, signature))
      throw new BadRequestException('Invalid webhook signature');
    if (!eventId || eventId.length > 200)
      throw new BadRequestException('Webhook event ID is required');
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new BadRequestException('Invalid webhook JSON');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new BadRequestException('Invalid webhook payload');
    }
    const event = parsed as {
      event?: string;
      payload?: {
        payment?: {
          entity?: {
            id?: string;
            order_id?: string;
            status?: string;
            captured?: boolean;
            amount?: number;
            currency?: string;
          };
        };
      };
    };
    if (
      ['refund.created', 'refund.processed', 'refund.failed', 'refund.speed_changed'].includes(
        event.event ?? '',
      )
    ) {
      return this.refundsService.receiveEvent(
        eventId,
        parsed as Parameters<RefundsService['receiveEvent']>[1],
      );
    }
    if (
      !['payment.authorized', 'payment.captured', 'order.paid', 'payment.failed'].includes(
        event.event ?? '',
      )
    )
      return { received: true };
    const payment = event.payload?.payment?.entity;
    if (
      typeof payment?.id !== 'string' ||
      !payment.id ||
      payment.id.length > 100 ||
      typeof payment.order_id !== 'string' ||
      !payment.order_id ||
      payment.order_id.length > 100
    )
      throw new BadRequestException('Missing payment reference');
    this.logger.log({
      operation: 'webhook_received',
      eventId,
      event: event.event,
      orderId: payment.order_id,
    });
    // Store only references, never the full payload (which contains contact/card data).
    const accepted = await this.prisma.$transaction(async (tx) => {
      const inserted = await tx.paymentWebhookEvent.createMany({
        skipDuplicates: true,
        data: {
          id: eventId,
          eventType: event.event!,
          providerOrderId: payment.order_id!,
          providerPaymentId: payment.id!,
        },
      });
      if (inserted?.count === 0) return false;
      await tx.paymentIntent.updateMany({
        where: { providerOrderId: payment.order_id, status: { notIn: ['CONFIRMED', 'REFUNDED'] } },
        data: { status: 'PENDING', nextCheckAt: new Date() },
      });
      if (event.event === 'payment.captured' || event.event === 'order.paid') {
        // A new captured attempt can arrive after an earlier failed payment was resolved as NOT_REQUIRED.
        // Only re-open the durable cancellation request; the refund worker verifies capture itself.
        await tx.$executeRaw`UPDATE booking_refunds r SET status='PENDING', amount=r.eligible_amount, provider_payment_id=${payment.id},
          failure_reason=NULL, next_check_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP
          FROM payment_collections c, bookings b
          WHERE r.collection_id=c.id AND r.booking_id=b.id AND b.status='CANCELLED'
            AND c.provider_order_id=${payment.order_id} AND c.method='ONLINE' AND c.provider='RAZORPAY'
            AND r.status IN ('NOT_REQUIRED','PENDING') AND r.eligible_amount>0 AND r.captured_amount IS NULL
            AND NOT EXISTS (SELECT 1 FROM refund_attempts a WHERE a.refund_id=r.id AND a.requested_at IS NOT NULL)`;
      }
      return true;
    });
    if (accepted)
      void (
        event.event === 'payment.captured' &&
        payment.status === 'captured' &&
        payment.captured === true &&
        Number.isSafeInteger(payment.amount) &&
        payment.currency
          ? this.commitWebhookCapture(
              payment as { id: string; order_id: string; amount: number; currency: string },
            )
          : this.reconcileOrder(payment.order_id)
      ).catch(() => this.logger.warn({ operation: 'webhook_reconciliation_failed', eventId }));
    await this.commissionPayments?.receiveVerifiedWebhook(payment.order_id);
    return { received: true };
  }

  /** Signed captured facts need no second gateway fetch; the atomic commit
   * still validates the stored order/amount/identity and inventory. */
  private async commitWebhookCapture(payment: {
    id: string;
    order_id: string;
    amount: number;
    currency: string;
  }) {
    const intent = await this.prisma.paymentIntent.findUnique({
      where: { providerOrderId: payment.order_id },
    });
    if (
      !intent ||
      intent.bookingId ||
      !intent.guestDetails ||
      intent.status === 'REFUNDED' ||
      intent.lastError === 'LATE_CAPTURE_REFUND_PENDING' ||
      intent.currency !== payment.currency ||
      Math.round(Number(intent.amount) * 100) !== payment.amount
    )
      return this.reconcileOrder(payment.order_id);
    try {
      const booking = await this.bookingsService.createPrepaidBooking(
        intent.guestDetails as unknown as CreateBookingDto,
        { id: intent.pilgrimUserId, isActive: true, phoneNumber: null, roles: ['PILGRIM'] },
        {
          providerOrderId: payment.order_id,
          providerPaymentId: payment.id,
          amount: payment.amount,
          currency: payment.currency,
        },
      );
      this.notificationEventsService.paymentResolved?.(intent.pilgrimUserId, {
        orderId: payment.order_id,
        status: 'CONFIRMED',
        bookingId: booking.id,
        booking,
        recoveryRequired: false,
        newCheckoutAllowed: false,
        retryCheckout: null,
      });
    } catch {
      // Durable event replay and refund handling remain owned by reconciliation.
      await this.reconcileOrder(payment.order_id);
    }
  }

  /** Gateway reads are authoritative; stale/failed webhooks never demote a confirmed payment. */
  public async reconcileOrder(
    orderId: string,
    knownPayments?: Awaited<ReturnType<RazorpayProvider['getOrderPayments']>>,
    knownOrder?: Awaited<ReturnType<RazorpayProvider['getOrder']>>,
  ): Promise<void> {
    const intent = await this.prisma.paymentIntent.findUnique({
      where: { providerOrderId: orderId },
    });
    if (!intent || ['CONFIRMED', 'REFUNDED'].includes(intent.status)) return;
    if (intent.lastError === 'LATE_CAPTURE_REFUND_PENDING') return;
    const token = randomUUID();
    const claim = await this.prisma.paymentIntent.updateMany({
      where: {
        id: intent.id,
        status: { notIn: ['CONFIRMED', 'REFUNDED'] },
        OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }],
      },
      data: {
        leaseToken: token,
        leaseUntil: new Date(Date.now() + 120_000),
        nextCheckAt: new Date(Math.max(intent.nextCheckAt.getTime(), Date.now() + 60_000)),
      },
    });
    if (!claim.count) return;
    let capturedPaymentId: string | undefined;
    try {
      const snapshotStartedAt = new Date();
      const [payments, order] = await Promise.all([
        knownPayments ?? this.razorpayProvider.getOrderPayments(orderId),
        knownOrder ?? this.razorpayProvider.getOrder(orderId),
      ]);
      const decision = resolveGatewayPayment(order, payments, {
        orderId,
        amount: Math.round(Number(intent.amount) * 100),
        currency: intent.currency,
        expired: Date.now() - intent.createdAt.getTime() >= UNPAID_ORDER_EXPIRY_MS,
      });
      if (decision !== 'SUCCESS') {
        if (decision === 'FAILED' || decision === 'EXPIRED') {
          const resolved = await this.prisma.$transaction(async (tx) => {
            const lock = await tx.bookingLock.findUnique({ where: { lockCode: intent.lockCode } });
            if (lock) await lockInventory(tx, lock.roomTypeId);
            await tx.$queryRaw`SELECT id FROM payment_intents WHERE id=${intent.id}::uuid FOR UPDATE`;
            const newerSettlement = await tx.paymentWebhookEvent.findFirst({
              where: {
                providerOrderId: orderId,
                eventType: { in: ['payment.authorized', 'payment.captured', 'order.paid'] },
                createdAt: { gte: snapshotStartedAt },
              },
            });
            if (newerSettlement) {
              await tx.paymentIntent.updateMany({
                where: {
                  id: intent.id,
                  leaseToken: token,
                  status: { notIn: ['CONFIRMED', 'REFUNDED'] },
                },
                data: {
                  status: 'PENDING',
                  lastError: 'NEW_GATEWAY_EVENT_RECHECK_REQUIRED',
                  nextCheckAt: new Date(),
                },
              });
              return;
            }
            const updated = await tx.paymentIntent.updateMany({
              where: {
                id: intent.id,
                leaseToken: token,
                status: { notIn: ['CONFIRMED', 'REFUNDED'] },
              },
              data: { status: decision, lastError: 'GATEWAY_VERIFIED_UNPAID' },
            });
            if (!updated.count) return;
            await tx.bookingLock.updateMany({
              where: { lockCode: intent.lockCode, providerOrderId: orderId, status: 'ACTIVE' },
              data: { paymentProtected: false, status: 'EXPIRED', expiresAt: new Date() },
            });
            if (intent.bookingId) {
              await tx.paymentCollection.updateMany({
                where: {
                  providerOrderId: orderId,
                  status: { in: ['PENDING', 'FAILED', 'CANCELLED'] },
                },
                data: { status: 'FAILED' },
              });
              await tx.booking.updateMany({
                where: {
                  id: intent.bookingId,
                  paymentStatus: { in: ['PENDING', 'FAILED', 'NOT_REQUIRED'] },
                  collections: { none: { method: 'ONLINE', status: { in: ['PAID', 'REFUNDED'] } } },
                },
                data: { paymentStatus: 'FAILED' },
              });
              await tx.booking.updateMany({
                where: {
                  id: intent.bookingId,
                  status: 'PENDING_OWNER_APPROVAL',
                  paymentStatus: { in: ['PENDING', 'FAILED'] },
                },
                data: { status: 'EXPIRED', paymentStatus: 'FAILED' },
              });
            }
            await tx.auditLog.create({
              data: {
                action: 'PAYMENT_GATEWAY_RESOLVED',
                entityType: 'payment_intent',
                entityId: intent.id,
                metadata: { orderId, state: decision, paymentIds: payments.map((p) => p.id) },
              },
            });
            return true;
          });
          if (resolved)
            this.notificationEventsService.paymentResolved?.(intent.pilgrimUserId, {
              orderId,
              status: decision,
              bookingId: intent.bookingId,
              booking: null,
              referenceNumber: intent.referenceNumber,
              recoveryRequired: false,
              newCheckoutAllowed: true,
              retryCheckout: null,
            });
        } else {
          await this.prisma.paymentIntent.updateMany({
            where: {
              id: intent.id,
              leaseToken: token,
              status: { notIn: ['CONFIRMED', 'REFUNDED'] },
            },
            data: {
              status:
                decision === 'REFUNDED'
                  ? 'REFUNDED'
                  : decision === 'RECONCILIATION_REQUIRED'
                    ? 'RECOVERY_REQUIRED'
                    : 'PENDING',
              lastError:
                decision === 'CREATED'
                  ? 'GATEWAY_CREATED'
                  : decision === 'AUTHORIZED'
                    ? 'GATEWAY_AUTHORIZED'
                    : decision === 'RECONCILIATION_REQUIRED'
                      ? 'GATEWAY_STATUS_UNCERTAIN'
                      : null,
            },
          });
          if (intent.bookingId && ['CREATED', 'PENDING', 'AUTHORIZED'].includes(decision))
            await recordUncapturedPaymentOutcome(this.prisma, orderId, 'PENDING');
          if (decision === 'REFUNDED')
            await this.prisma.bookingLock.updateMany({
              where: { lockCode: intent.lockCode, status: 'ACTIVE' },
              data: { status: 'RELEASED', paymentProtected: false, expiresAt: new Date() },
            });
          // Recover protection lost by older app releases/admin actions.
          if (intent.guestDetails && decision !== 'REFUNDED')
            await this.prisma.bookingLock.updateMany({
              where: { lockCode: intent.lockCode, status: { not: 'CONSUMED' } },
              data: { status: 'ACTIVE', paymentProtected: true },
            });
        }
        return;
      }
      const payment = payments.find((item) => item.status === 'captured' && item.captured)!;
      capturedPaymentId = payment.id;
      if (intent.lastError === 'LATE_CAPTURE_REFUND_PENDING') return;
      try {
        if (intent.bookingId) {
          await this.verifyBookingPayment(
            intent.bookingId,
            intent.pilgrimUserId,
            { orderId, paymentId: payment.id, signature: '' },
            true,
          );
        } else if (intent.guestDetails) {
          const booking = await this.bookingsService.createPrepaidBooking(
            intent.guestDetails as unknown as CreateBookingDto,
            { id: intent.pilgrimUserId, isActive: true, phoneNumber: null, roles: ['PILGRIM'] },
            {
              providerOrderId: orderId,
              providerPaymentId: payment.id,
              amount: payment.amount,
              currency: payment.currency,
            },
          );
          this.notificationEventsService.paymentResolved?.(intent.pilgrimUserId, {
            orderId,
            status: 'CONFIRMED',
            bookingId: booking.id,
            booking,
            recoveryRequired: false,
            newCheckoutAllowed: false,
            retryCheckout: null,
          });
        } else {
          throw new ConflictException('GUEST_DETAILS_NOT_PREPARED');
        }
      } catch (error) {
        if (error instanceof BadRequestException || error instanceof ConflictException) {
          await this.refundsService.queueLateCapture(intent.id, payment);
          return;
        }
        await this.prisma.paymentIntent.updateMany({
          where: { id: intent.id, status: { notIn: ['CONFIRMED', 'REFUNDED'] } },
          data: {
            status:
              error instanceof BadRequestException || error instanceof ConflictException
                ? 'RECOVERY_REQUIRED'
                : 'PENDING',
            providerPaymentId: payment.id,
            lastError:
              error instanceof BadRequestException || error instanceof ConflictException
                ? 'PAID_ALLOCATION_REQUIRES_REVIEW'
                : 'CONFIRMATION_RETRY_PENDING',
          },
        });
      }
    } catch {
      await this.prisma.paymentIntent.updateMany({
        where: { id: intent.id, leaseToken: token, status: { notIn: ['CONFIRMED', 'REFUNDED'] } },
        data: {
          status: 'RECOVERY_REQUIRED',
          providerPaymentId: capturedPaymentId,
          lastError: capturedPaymentId ? 'PAID_ALLOCATION_REQUIRES_REVIEW' : 'GATEWAY_UNAVAILABLE',
          nextCheckAt: new Date(Math.max(intent.nextCheckAt.getTime(), Date.now() + 60_000)),
        },
      });
      if (intent.guestDetails)
        await this.prisma.bookingLock.updateMany({
          where: { lockCode: intent.lockCode, status: { not: 'CONSUMED' } },
          data: { status: 'ACTIVE', paymentProtected: true },
        });
    } finally {
      await this.prisma.paymentIntent.updateMany({
        where: { id: intent.id, leaseToken: token },
        data: { leaseToken: null, leaseUntil: null },
      });
    }
  }

  public async reconcilePending(): Promise<boolean> {
    // Unprocessed webhook references survive crashes, including late captures on terminal intents.
    const events = await this.prisma.paymentWebhookEvent.findMany({
      where: { processedAt: null, nextCheckAt: { lte: new Date() } },
      take: 10,
      orderBy: { nextCheckAt: 'asc' },
    });
    for (const event of events) {
      await this.reconcileOrder(event.providerOrderId);
      const current = await this.prisma.paymentIntent.findUnique({
        where: { providerOrderId: event.providerOrderId },
      });
      await this.prisma.paymentWebhookEvent.update({
        where: { id: event.id },
        data: {
          processedAt:
            current && !current.leaseUntil && current.lastError !== 'GATEWAY_UNAVAILABLE'
              ? new Date()
              : null,
          attempts: { increment: 1 },
          nextCheckAt: new Date(Date.now() + 60_000),
        },
      });
    }
    const due = await this.prisma.paymentIntent.findMany({
      where: {
        status: { in: UNRESOLVED_PAYMENT_STATUSES },
        OR: [{ lastError: null }, { lastError: { not: 'LATE_CAPTURE_REFUND_PENDING' } }],
        nextCheckAt: { lte: new Date() },
      },
      orderBy: { nextCheckAt: 'asc' },
      take: 10,
    });
    const checks: Promise<void>[] = [];
    for (const intent of due) {
      // A DB-backed lease avoids duplicate gateway calls across backend instances.
      const claim = await this.prisma.paymentIntent.updateMany({
        where: {
          id: intent.id,
          status: { in: UNRESOLVED_PAYMENT_STATUSES },
          nextCheckAt: intent.nextCheckAt,
        },
        data: {
          attempts: { increment: 1 },
          nextCheckAt: (() => {
            const now = Date.now();
            const nextInterval = Math.min(
              PAYMENT_RECONCILIATION_MAX_DELAY_MS,
              60_000 * 2 ** Math.min(intent.attempts, 6),
            );
            const expiryAt = intent.createdAt.getTime() + UNPAID_ORDER_EXPIRY_MS;
            return new Date(
              now < expiryAt ? Math.min(now + nextInterval, expiryAt) : now + nextInterval,
            );
          })(),
        },
      });
      if (claim.count)
        checks.push(
          this.reconcileOrder(intent.providerOrderId).catch(() =>
            this.logger.warn('Payment reconciliation gateway read failed'),
          ),
        );
    }
    await Promise.all(checks);
    return checks.length > 0;
  }

  /**
   * Creates (or reuses) a Razorpay order for a still-active room hold,
   * before any booking exists. Called as soon as the guest reaches the
   * payment step with "Pay online" selected, so that by the time they
   * actually tap Pay, the order already exists and the checkout sheet can
   * open with no further network wait. The booking itself is only created
   * once the payment this order collects is verified as captured — see
   * confirmPrepaidBooking below.
   */
  public async createPrepaidOrder(
    lockCode: string,
    user: AuthenticatedUser,
    mode: 'ONLINE' | 'PARTIAL' = 'ONLINE',
  ) {
    const initial = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM booking_locks WHERE lock_code=${lockCode} AND pilgrim_user_id=${user.id}::uuid FOR UPDATE`;
      const resolved = await this.bookingsService.resolveLockForPrepay(lockCode, user, tx);
      if (resolved.providerOrderId && !resolved.paymentSnapshot) {
        if (mode !== 'ONLINE')
          throw new ConflictException('Existing full-payment order cannot change mode');
        return resolved;
      }
      const existing = paymentSnapshot(resolved.paymentSnapshot);
      if (existing) {
        if (existing.mode !== mode)
          throw new ConflictException('Payment mode changed; create a new hold');
        return resolved;
      }
      const terms = snapshotPayment(await readPaymentConfiguration(tx), mode, resolved.amount);
      await tx.bookingLock.update({
        where: { id: resolved.lockId },
        data: { paymentSnapshot: terms as unknown as Prisma.InputJsonValue },
      });
      return { ...resolved, paymentSnapshot: terms as unknown as Prisma.JsonValue };
    });

    const initialTerms = paymentSnapshot(initial.paymentSnapshot);
    const preparedOrder = initial.providerOrderId
      ? null
      : await createIdempotentPaymentOrder(this.prisma, this.razorpayProvider, `hold:${lockCode}`, {
          amount: Math.round((initialTerms?.onlineAmount ?? initial.amount) * 100),
          bookingId: lockCode,
          currency: 'INR',
          receipt: lockCode,
        });

    return this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM booking_locks WHERE lock_code = ${lockCode} AND pilgrim_user_id = ${user.id}::uuid FOR UPDATE`;
        const resolved = await this.bookingsService.resolveLockForPrepay(lockCode, user, tx);

        if (resolved.providerOrderId && resolved.orderAmount !== null) {
          const existingIntent = await tx.paymentIntent.findUnique({
            where: { providerOrderId: resolved.providerOrderId },
            select: { referenceNumber: true },
          });
          return {
            lockCode,
            keyId: process.env.RAZORPAY_KEY_ID,
            orderId: resolved.providerOrderId,
            paymentSnapshot: paymentSnapshot(resolved.paymentSnapshot),
            amount: Math.round(resolved.orderAmount * 100),
            currency: 'INR',
            referenceNumber: existingIntent?.referenceNumber,
          };
        }

        const terms = paymentSnapshot(resolved.paymentSnapshot);
        const onlineAmount = terms?.onlineAmount ?? resolved.amount;
        const amountPaise = Math.round(onlineAmount * 100);
        if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
          throw new BadRequestException('This booking has an invalid payment amount');
        }

        const order = preparedOrder;
        if (!order || order.amount !== amountPaise)
          throw new ConflictException('Booking price changed; refresh checkout before payment');

        await tx.bookingLock.update({
          where: { id: resolved.lockId },
          data: {
            providerOrderId: order.orderId,
            orderAmount: onlineAmount,
            expiresAt: this.bookingLocksService.prepaidOrderExpiry(),
          },
        });
        const createdIntent = await tx.paymentIntent.create({
          data: {
            lockCode,
            pilgrimUserId: user.id,
            providerOrderId: order.orderId,
            amount: onlineAmount,
          },
          select: { referenceNumber: true },
        });

        return {
          lockCode,
          keyId: process.env.RAZORPAY_KEY_ID,
          orderId: order.orderId,
          amount: order.amount,
          paymentSnapshot: terms,
          currency: order.currency,
          referenceNumber: createdIntent.referenceNumber,
        };
      },
      { timeout: 25_000 },
    );
  }

  /**
   * Verifies a Razorpay payment made against a pre-created prepaid order and,
   * only once verified as captured, creates the booking directly as paid and
   * accepted. If verification fails, or the payment isn't captured, or a
   * physical room can't be assigned, no booking is ever created — there is
   * nothing to cancel, by design, since booking creation only happens after
   * payment success is confirmed.
   *
   * Safe to call again for the same payment: a repeat (client retry after a
   * timeout, double tap) returns the booking already created for it instead
   * of failing on the now-consumed hold or creating a second booking.
   */
  public async confirmPrepaidBooking(
    dto: CreateBookingDto,
    user: AuthenticatedUser,
    input: { orderId: string; paymentId: string; signature: string },
  ): Promise<Booking> {
    const started = performance.now();
    this.logger.log({ operation: 'payment_verification_started', orderId: input.orderId });
    try {
      if (!['ONLINE', 'PARTIAL'].includes(dto.paymentMethod))
        throw new BadRequestException('This endpoint only confirms prepaid online bookings');
      const verification = await this.razorpayProvider.verifyPayment(input);
      if (!verification.verified)
        throw new BadRequestException('Razorpay payment verification failed');
      let intent = await this.prisma.paymentIntent.findUnique({
        where: { providerOrderId: input.orderId },
      });
      if (!intent || intent.pilgrimUserId !== user.id || intent.lockCode !== dto.lockCode)
        throw new BadRequestException('Payment does not match this hold');
      if (intent.status === 'CONFIRMED' && intent.bookingId) {
        if (intent.providerPaymentId !== input.paymentId)
          throw new BadRequestException('Payment reference does not match');
        return this.bookingsService.getBookingById(intent.bookingId, user);
      }
      if (!intent.guestDetails) {
        await this.preparePrepaidIntent(dto, user);
        intent = await this.prisma.paymentIntent.findUniqueOrThrow({ where: { id: intent.id } });
      }
      const payment = await this.razorpayProvider.getPayment(input.paymentId);
      if (payment.id !== input.paymentId || payment.order_id !== input.orderId)
        throw new BadRequestException('Razorpay payment belongs to a different order');
      if (payment.status === 'failed') {
        void this.reconcileOrder(input.orderId).catch(() => undefined);
        throw new BadRequestException(
          'Payment failed at the bank. No money was taken; you can retry.',
        );
      }
      if (payment.status !== 'captured' || !payment.captured)
        throw new ServiceUnavailableException('Payment verification pending. Do not pay again.');
      if (
        payment.currency !== intent.currency ||
        payment.amount !== Math.round(Number(intent.amount) * 100)
      )
        throw new BadRequestException('Payment amount or currency does not match the stored order');
      if (intent.status === 'CONFIRMED' && intent.bookingId)
        return this.bookingsService.getBookingById(intent.bookingId, user);
      try {
        const booking = await this.bookingsService.createPrepaidBooking(
          intent.guestDetails as unknown as CreateBookingDto,
          user,
          {
            providerOrderId: input.orderId,
            providerPaymentId: input.paymentId,
            amount: payment.amount,
            currency: payment.currency,
          },
        );
        this.notificationEventsService.paymentResolved?.(user.id, {
          orderId: input.orderId,
          status: 'CONFIRMED',
          bookingId: booking.id,
          booking,
          recoveryRequired: false,
          newCheckoutAllowed: false,
          retryCheckout: null,
        });
        return booking;
      } catch (error) {
        await this.prisma.paymentIntent.updateMany({
          where: { id: intent.id, status: { notIn: ['CONFIRMED', 'REFUNDED'] } },
          data: {
            providerPaymentId: input.paymentId,
            status:
              error instanceof BadRequestException || error instanceof ConflictException
                ? 'RECOVERY_REQUIRED'
                : 'PENDING',
            lastError:
              error instanceof BadRequestException || error instanceof ConflictException
                ? 'CONFIRMATION_REQUIRES_REVIEW'
                : 'CONFIRMATION_RETRY_PENDING',
            nextCheckAt: new Date(),
          },
        });
        throw new ServiceUnavailableException(
          'Payment received; booking processing. Do not pay again.',
        );
      }
    } finally {
      this.logger.log({
        operation: 'payment_verification_completed',
        orderId: input.orderId,
        durationMs: Math.round(performance.now() - started),
      });
    }
  }

  public async verifyBookingPayment(
    bookingId: string,
    pilgrimUserId: string,
    input: { orderId: string; paymentId: string; signature: string },
    gatewayReconciliation = false,
  ) {
    const booking = await this.prisma.booking.findFirst({
      select: {
        id: true,
        cityId: true,
        bookingCode: true,
        lodgeId: true,
        roomTypeId: true,
        pilgrimUserId: true,
        checkInDate: true,
        checkOutDate: true,
        status: true,
        totalAmount: true,
      },
      where: { deletedAt: null, id: bookingId, pilgrimUserId },
    });
    if (!booking) throw new NotFoundException('Booking not found');

    const collections = await this.prisma.$queryRaw<
      Array<{ id: string; status: string; provider_order_id: string | null }>
    >`
      SELECT id, status, provider_order_id FROM payment_collections
      WHERE booking_id = ${bookingId}::uuid AND method = 'ONLINE' AND provider_order_id = ${input.orderId}
      ORDER BY created_at DESC LIMIT 1
    `;
    const collection = collections[0];
    if (!collection || collection.provider_order_id !== input.orderId) {
      throw new BadRequestException('Payment order does not match this booking');
    }
    if (!gatewayReconciliation) {
      const verification = await this.razorpayProvider.verifyPayment(input);
      if (!verification.verified)
        throw new BadRequestException('Razorpay payment verification failed');
    }
    const payment = await this.razorpayProvider.getPayment(input.paymentId);
    if (payment.id !== input.paymentId || payment.order_id !== input.orderId) {
      throw new BadRequestException('Razorpay payment belongs to a different order');
    }
    if (payment.status !== 'captured' || !payment.captured) {
      throw new BadRequestException('Payment is pending; check its status before paying again');
    }
    if (
      payment.currency !== 'INR' ||
      payment.amount !== Math.round(Number(booking.totalAmount) * 100)
    ) {
      throw new BadRequestException('Payment amount or currency does not match the stored order');
    }
    let roomId: string;
    let confirmedBookingStatus: string;
    let replayed = false;
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        await lockInventory(tx, booking.roomTypeId);
        await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;
        const fresh = await tx.booking.findUniqueOrThrow({ where: { id: bookingId } });
        if (fresh.paymentStatus === 'FULLY_PAID' && fresh.roomId) {
          replayed = true;
          return { roomId: fresh.roomId, status: fresh.status };
        }
        if (!['PENDING_OWNER_APPROVAL', 'EXPIRED'].includes(fresh.status))
          throw new ConflictException('BOOKING_REQUIRES_REVIEW');
        const rooms = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT r.id FROM rooms r
          WHERE r.lodge_id = ${booking.lodgeId}::uuid
            AND r.room_type_id = ${booking.roomTypeId}::uuid
            AND r.deleted_at IS NULL AND r.is_active = true
            AND r.status NOT IN ('OCCUPIED', 'MAINTENANCE', 'BLOCKED')
            AND NOT EXISTS (SELECT 1 FROM room_availability a WHERE a.room_id = r.id AND a.status <> 'AVAILABLE'
              AND a.date >= ${booking.checkInDate} AND a.date < ${booking.checkOutDate})
            AND NOT EXISTS (
              SELECT 1 FROM bookings b
              WHERE b.room_id = r.id AND b.deleted_at IS NULL
                AND b.id <> ${bookingId}::uuid AND b.status IN ('PENDING_OWNER_APPROVAL', 'ACCEPTED', 'QR_GENERATED', 'CHECKED_IN')
                AND b.check_in_date < ${booking.checkOutDate}
                AND b.check_out_date > ${booking.checkInDate}
            )
          ORDER BY r.id LIMIT 1 FOR UPDATE SKIP LOCKED
        `;
        if (!rooms[0]) throw new ConflictException('ROOM_UNAVAILABLE_AFTER_PAYMENT');

        const selectedRoomId = rooms[0].id;
        await tx.$executeRaw`
          UPDATE payment_collections
          SET status = 'PAID', provider_payment_id = ${input.paymentId}, provider_reference = ${input.orderId},
              paid_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
          WHERE id = ${collection.id}::uuid
        `;
        await tx.booking.update({
          data: {
            roomId: selectedRoomId,
            status: 'ACCEPTED',
            acceptedByUserId: pilgrimUserId,
            paymentStatus: 'FULLY_PAID',
          },
          where: { id: bookingId },
        });
        await tx.room.update({ data: { status: 'CONFIRMED' }, where: { id: selectedRoomId } });
        await tx.bookingHistory.create({
          data: {
            action: 'BOOKING_ACCEPTED',
            actorUserId: pilgrimUserId,
            bookingId,
            fromStatus: booking.status,
            notes: 'Automatically confirmed after successful prepaid Razorpay payment',
            toStatus: 'ACCEPTED',
          },
        });
        await tx.paymentIntent.updateMany({
          where: { providerOrderId: input.orderId },
          data: { status: 'CONFIRMED', providerPaymentId: input.paymentId, lastError: null },
        });
        await enqueueBookingConfirmation(tx, bookingId, fresh.guestEmail);
        return { roomId: selectedRoomId, status: 'ACCEPTED' };
      });
      roomId = result.roomId;
      confirmedBookingStatus = result.status;
    } catch (error) {
      const requiresReview =
        error instanceof ConflictException || error instanceof BadRequestException;
      await this.prisma.paymentIntent.updateMany({
        where: { providerOrderId: input.orderId, status: { notIn: ['CONFIRMED', 'REFUNDED'] } },
        data: {
          status: requiresReview ? 'RECOVERY_REQUIRED' : 'PENDING',
          providerPaymentId: input.paymentId,
          lastError: requiresReview ? 'ALLOCATION_REQUIRES_REVIEW' : 'CONFIRMATION_RETRY_PENDING',
          nextCheckAt: new Date(),
        },
      });
      if (!requiresReview) {
        throw new ServiceUnavailableException(
          'Payment received; confirmation will retry. Do not pay again.',
        );
      }
      throw new ConflictException('Payment received; confirmation needs review. Do not pay again.');
    }
    await this.prisma.paymentIntent.updateMany({
      where: { providerOrderId: input.orderId },
      data: { status: 'CONFIRMED', providerPaymentId: input.paymentId, lastError: null },
    });

    if (replayed)
      return {
        bookingId,
        bookingCode: booking.bookingCode,
        status: confirmedBookingStatus,
        paymentStatus: 'PAID',
        roomId,
      };
    this.notificationEventsService.bookingCommitted({
      ...booking,
      pilgrimUserId,
      cityId: booking.cityId,
      status: 'ACCEPTED',
    });

    return {
      bookingId,
      bookingCode: booking.bookingCode,
      status: 'ACCEPTED',
      paymentStatus: 'PAID',
      roomId,
    };
  }
}
