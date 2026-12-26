import { Injectable, Logger } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { RealtimeEventsService } from '../realtime/realtime-events.service';

import { NotificationsService } from './notifications.service';

@Injectable()
export class NotificationEventsService {
  private readonly logger = new Logger(NotificationEventsService.name);
  public paymentResolved(userId: string, payload: Record<string, unknown>): void {
    try {
      this.realtimeEventsService.publishToUser(userId, 'payment:resolved', payload);
    } catch {
      this.logger.warn({ operation: 'payment_realtime_hint_failed', orderId: payload.orderId });
    }
  }
  /** Lightweight post-commit hints. Disconnected clients refetch on reconnect/focus. */
  public bookingCommitted(booking: {
    id: string;
    lodgeId: string;
    pilgrimUserId: string;
    cityId: string;
    roomTypeId: string;
    status: string;
  }): void {
    const payload = {
      bookingId: booking.id,
      lodgeId: booking.lodgeId,
      roomTypeId: booking.roomTypeId,
      status: booking.status,
    };
    try {
      this.realtimeEventsService.publishToRole('PILGRIM', 'room:availability-updated', {
        lodgeId: booking.lodgeId,
        roomTypeId: booking.roomTypeId,
      });
      this.realtimeEventsService.publishToUser(booking.pilgrimUserId, 'booking:updated', payload);
      this.realtimeEventsService.publishToLodge(booking.lodgeId, 'booking:updated', payload);
      this.realtimeEventsService.publishToLodge(
        booking.lodgeId,
        'room:availability-updated',
        payload,
      );
      this.realtimeEventsService.publishToCity(booking.cityId, 'room:availability-updated', {
        lodgeId: booking.lodgeId,
        roomTypeId: booking.roomTypeId,
      });
      this.realtimeEventsService.publishToRole('ADMIN', 'dashboard:update', payload);
    } catch {
      this.logger.warn({ operation: 'booking_realtime_hint_failed', bookingId: booking.id });
    }
  }
  public paymentCollected(bookingId: string, lodgeId: string): void {
    const payload = { bookingId, lodgeId };
    this.realtimeEventsService.publishToLodge(lodgeId, 'booking:updated', payload);
    this.realtimeEventsService.publishToLodge(lodgeId, 'dashboard:update', payload);
    this.realtimeEventsService.publishToRole('ADMIN', 'dashboard:update', payload);
  }
  public constructor(
    private readonly notificationsService: NotificationsService,
    private readonly prisma: PrismaService,
    private readonly realtimeEventsService: RealtimeEventsService,
  ) {}

  public async bookingCreated(bookingId: string): Promise<void> {
    const booking = await this.prisma.booking.findUnique({
      include: { lodge: { include: { owners: { where: { deletedAt: null, isActive: true } } } } },
      where: { id: bookingId },
    });

    if (!booking) {
      return;
    }

    const payload = {
      bookingCode: booking.bookingCode,
      bookingId: booking.id,
      checkInDate: booking.checkInDate.toISOString().slice(0, 10),
      checkOutDate: booking.checkOutDate.toISOString().slice(0, 10),
      checkoutDateFlexible: booking.checkoutDateFlexible,
      guestName: booking.guestName,
      lodgeId: booking.lodgeId,
      ownerResponseDeadline: booking.ownerResponseDeadline?.toISOString() ?? null,
      roomTypeId: booking.roomTypeId,
      specialRequest: booking.specialRequest,
      totalGuests: booking.totalGuests,
    };

    for (const owner of booking.lodge.owners) {
      this.realtimeEventsService.publishToUser(owner.userId, 'booking:new', payload);
      this.realtimeEventsService.publishToUser(owner.userId, 'owner:alert', payload);
      await this.notificationsService.create({
        body: `New booking request ${booking.bookingCode}`,
        bookingId: booking.id,
        dedupeKey: ['booking-request', booking.id, owner.userId].join(':'),
        data: payload,
        lodgeId: booking.lodgeId,
        priority: 'HIGH',
        recipientRole: 'OWNER',
        recipientUserId: owner.userId,
        title: 'New booking request',
        type: 'BOOKING_REQUEST',
      });
    }

    // Pay-at-lodge bookings are still pending owner approval at this point, but the
    // pilgrim expects an immediate acknowledgement that their request went through.
    // Online-payment bookings must NOT get this notification here: no payment has
    // happened yet, and the payment flow (payments.service.ts) sends its own
    // "Payment ready" -> "Payment successful"/"failed" pushes driven by the actual
    // Razorpay verification result, not by the tap that created the booking.
    if (booking.paymentStatus !== 'PENDING') {
      await this.notificationsService.create({
        body: `Your booking request ${booking.bookingCode} has been sent to the lodge owner.`,
        bookingId: booking.id,
        dedupeKey: ['booking-request', booking.id, booking.pilgrimUserId].join(':'),
        data: payload,
        lodgeId: booking.lodgeId,
        priority: 'NORMAL',
        recipientRole: 'PILGRIM',
        recipientUserId: booking.pilgrimUserId,
        title: 'Booking request sent',
        type: 'BOOKING_CONFIRMED',
      });
    }

    this.realtimeEventsService.publishToRole('ADMIN', 'dashboard:update', {
      bookingId: booking.id,
      type: 'booking:new',
    });
  }

  public async bookingAccepted(bookingId: string): Promise<void> {
    await this.notifyPilgrimBookingStatus(
      bookingId,
      'booking:accepted',
      'BOOKING_ACCEPTED',
      'Booking accepted',
    );
  }

  public async bookingPaymentConfirmed(bookingId: string): Promise<void> {
    const booking = await this.prisma.booking.findUnique({ where: { id: bookingId } });
    if (
      !booking ||
      booking.paymentStatus !== 'FULLY_PAID' ||
      !['ACCEPTED', 'QR_GENERATED'].includes(booking.status)
    )
      return;
    const intent = await this.prisma.paymentIntent.findFirst({
      where: { bookingId, status: 'CONFIRMED' },
      orderBy: { createdAt: 'desc' },
    });
    await this.notificationsService.create({
      bookingId,
      lodgeId: booking.lodgeId,
      recipientRole: 'PILGRIM',
      recipientUserId: booking.pilgrimUserId,
      title: 'Payment successful',
      body: `Payment verified. Booking ${booking.bookingCode} is confirmed and your room is reserved.`,
      type: 'SYSTEM',
      priority: 'HIGH',
      dedupeKey: `confirmation:payment:${bookingId}`,
      data: {
        context: 'PAYMENT',
        operationallyImportant: true,
        paymentStatus: 'PAID',
        paymentId: intent?.providerPaymentId,
        roomId: booking.roomId,
      },
    });
  }

  /**
   * Informs lodge owners that a room was just booked and paid for online —
   * no approval needed. Deliberately does NOT use bookingCreated()'s
   * 'booking:new'/'owner:alert' events or the BOOKING_REQUEST notification
   * type: those are exactly what the owner app's IncomingBookingAlertHost
   * listens for to pop the Accept/Reject sheet, and a prepaid booking is
   * already ACCEPTED by the time this fires — there is nothing to approve.
   * This is a plain heads-up so the guest doesn't just silently appear in
   * the owner's upcoming check-ins list with no warning.
   */
  public async prepaidBookingConfirmed(bookingId: string): Promise<void> {
    const booking = await this.prisma.booking.findUnique({
      include: { lodge: { include: { owners: { where: { deletedAt: null, isActive: true } } } } },
      where: { id: bookingId },
    });

    if (!booking || !['ACCEPTED', 'QR_GENERATED'].includes(booking.status)) {
      return;
    }

    const payload = {
      bookingCode: booking.bookingCode,
      bookingId: booking.id,
      checkInDate: booking.checkInDate.toISOString().slice(0, 10),
      checkOutDate: booking.checkOutDate.toISOString().slice(0, 10),
      guestName: booking.guestName,
      lodgeId: booking.lodgeId,
    };

    for (const owner of booking.lodge.owners) {
      this.realtimeEventsService.publishToUser(owner.userId, 'booking:confirmed', payload);
      await this.notificationsService.create({
        body: `${booking.guestName} paid online for booking ${booking.bookingCode}. Check-in on ${payload.checkInDate}.`,
        bookingId: booking.id,
        data: payload,
        lodgeId: booking.lodgeId,
        priority: 'NORMAL',
        recipientRole: 'OWNER',
        recipientUserId: owner.userId,
        title: 'New confirmed booking',
        type: 'BOOKING_CONFIRMED',
        dedupeKey: `confirmation:owner:${booking.id}:${owner.userId}`,
      });
    }

    this.realtimeEventsService.publishToRole('ADMIN', 'dashboard:update', {
      bookingId: booking.id,
      type: 'booking:confirmed',
    });
  }

  public async bookingRejected(bookingId: string): Promise<void> {
    await this.notifyPilgrimBookingStatus(
      bookingId,
      'booking:rejected',
      'BOOKING_REJECTED',
      'Booking rejected',
    );
  }

  public async bookingCancelled(bookingId: string): Promise<void> {
    const booking = await this.prisma.booking.findUnique({
      include: { lodge: { include: { owners: { where: { deletedAt: null, isActive: true } } } } },
      where: { id: bookingId },
    });
    if (!booking) return;
    this.realtimeEventsService.publishToRole('PILGRIM', 'room:availability-updated', {
      lodgeId: booking.lodgeId,
      roomTypeId: booking.roomTypeId,
    });

    const payload = {
      bookingCode: booking.bookingCode,
      bookingId: booking.id,
      lodgeId: booking.lodgeId,
      status: booking.status,
    };
    this.realtimeEventsService.publishToUser(booking.pilgrimUserId, 'booking:cancelled', payload);
    await this.notificationsService.create({
      body: `Booking ${booking.bookingCode} was cancelled.`,
      bookingId: booking.id,
      data: payload,
      lodgeId: booking.lodgeId,
      priority: 'HIGH',
      recipientRole: 'PILGRIM',
      recipientUserId: booking.pilgrimUserId,
      title: 'Booking cancelled',
      dedupeKey: `cancel:${booking.id}:${booking.pilgrimUserId}`,
      type: 'BOOKING_CANCELLED',
    });
    for (const owner of booking.lodge.owners) {
      this.realtimeEventsService.publishToUser(owner.userId, 'booking:cancelled', payload);
      await this.notificationsService.create({
        body: `Booking ${booking.bookingCode} was cancelled.`,
        bookingId: booking.id,
        data: payload,
        lodgeId: booking.lodgeId,
        priority: 'HIGH',
        recipientRole: 'OWNER',
        recipientUserId: owner.userId,
        title: 'Booking cancelled',
        dedupeKey: `cancel:${booking.id}:${owner.userId}`,
        type: 'BOOKING_CANCELLED',
      });
    }
    this.realtimeEventsService.publishToRole('ADMIN', 'dashboard:update', {
      bookingId: booking.id,
      type: 'booking:cancelled',
    });
  }

  public async bookingExpired(bookingId: string): Promise<void> {
    await this.notifyPilgrimBookingStatus(
      bookingId,
      'booking:expired',
      'SYSTEM',
      'Booking expired',
    );
    this.realtimeEventsService.publishToRole('ADMIN', 'booking:expired', { bookingId });
  }

  public async qrGenerated(bookingId: string): Promise<void> {
    await this.notifyPilgrimBookingStatus(
      bookingId,
      'qr:generated',
      'QR_GENERATED',
      'QR generated',
    );
  }

  public async checkinCompleted(
    bookingId: string,
    lodgeId: string,
    scannedByUserId?: string,
  ): Promise<void> {
    await this.notifyPilgrimBookingStatus(
      bookingId,
      'checkin:completed',
      'CHECKIN_COMPLETED',
      'Check-in completed',
    );
    const payload = { bookingId, lodgeId };
    this.realtimeEventsService.publishToLodge(lodgeId, 'checkin:completed', payload);
    if (scannedByUserId) {
      this.realtimeEventsService.publishToUser(scannedByUserId, 'qr:scan-success', payload);
    }
    this.realtimeEventsService.publishToRole('ADMIN', 'qr:scan-success', payload);
  }

  public qrScanFailed(userId: string, bookingId?: string): void {
    const payload = { bookingId, scannedByUserId: userId };
    this.realtimeEventsService.publishToUser(userId, 'qr:scan-failed', payload);
    this.realtimeEventsService.publishToRole('ADMIN', 'qr:scan-failed', payload);
  }

  public async checkoutCompleted(bookingId: string, lodgeId: string): Promise<void> {
    const booking = await this.prisma.booking.findUnique({ where: { id: bookingId } });
    if (!booking) return;
    this.realtimeEventsService.publishToRole('PILGRIM', 'room:availability-updated', {
      lodgeId: booking.lodgeId,
      roomTypeId: booking.roomTypeId,
    });

    const reviewPayload = {
      action: 'RATE_AND_REVIEW',
      bookingCode: booking.bookingCode,
      bookingId: booking.id,
      lodgeId: booking.lodgeId,
      status: booking.status,
      updatedAt: booking.updatedAt.toISOString(),
    };
    this.realtimeEventsService.publishToUser(
      booking.pilgrimUserId,
      'checkout:completed',
      reviewPayload,
    );
    this.realtimeEventsService.publishToRole('ADMIN', 'dashboard:update', {
      bookingId: booking.id,
      type: 'checkout:completed',
    });
    await this.notificationsService.create({
      body: 'Your stay is complete. Tap to rate and review your lodge.',
      bookingId: booking.id,
      data: reviewPayload,
      lodgeId: booking.lodgeId,
      priority: 'NORMAL',
      recipientRole: 'PILGRIM',
      recipientUserId: booking.pilgrimUserId,
      title: 'Rate & review your lodge',
      type: 'CHECKOUT_COMPLETED',
    });
    const payload = {
      bookingId,
      lodgeId,
    };
    this.realtimeEventsService.publishToLodge(lodgeId, 'checkout:completed', payload);
    this.realtimeEventsService.publishToLodge(lodgeId, 'room:availability-updated', payload);
  }

  public async photoReviewed(lodgeId: string, photoId: string, approved: boolean): Promise<void> {
    const owners = await this.prisma.lodgeOwner.findMany({
      where: { deletedAt: null, isActive: true, lodgeId },
    });
    const type = approved ? 'PHOTO_APPROVED' : 'PHOTO_REJECTED';

    for (const owner of owners) {
      await this.notificationsService.create({
        body: approved ? 'A lodge photo was approved.' : 'A lodge photo was rejected.',
        data: { lodgeId, photoId },
        lodgeId,
        priority: 'NORMAL',
        recipientRole: 'OWNER',
        recipientUserId: owner.userId,
        title: approved ? 'Photo approved' : 'Photo rejected',
        type,
      });
    }
    this.realtimeEventsService.publishToRole('ADMIN', 'dashboard:update', {
      photoId,
      type: approved ? 'photo:approved' : 'photo:rejected',
    });
  }

  private async notifyPilgrimBookingStatus(
    bookingId: string,
    event: string,
    type:
      | 'BOOKING_ACCEPTED'
      | 'BOOKING_REJECTED'
      | 'QR_GENERATED'
      | 'CHECKIN_COMPLETED'
      | 'CHECKOUT_COMPLETED'
      | 'SYSTEM',
    title: string,
  ): Promise<void> {
    const booking = await this.prisma.booking.findUnique({ where: { id: bookingId } });

    if (!booking) {
      return;
    }

    if (type === 'BOOKING_ACCEPTED' && !['ACCEPTED', 'QR_GENERATED'].includes(booking.status))
      return;

    const payload = {
      bookingCode: booking.bookingCode,
      bookingId: booking.id,
      lodgeId: booking.lodgeId,
      qrReady: booking.status === 'ACCEPTED' || booking.status === 'QR_GENERATED',
      status: booking.status,
      updatedAt: booking.updatedAt.toISOString(),
    };
    this.realtimeEventsService.publishToUser(booking.pilgrimUserId, event, payload);
    this.realtimeEventsService.publishToRole('ADMIN', 'dashboard:update', {
      bookingId: booking.id,
      type: event,
    });
    await this.notificationsService.create({
      body: `${title}: ${booking.bookingCode}`,
      bookingId: booking.id,
      data: payload,
      lodgeId: booking.lodgeId,
      priority: 'NORMAL',
      recipientRole: 'PILGRIM',
      recipientUserId: booking.pilgrimUserId,
      title,
      type,
      ...(type === 'BOOKING_ACCEPTED' ? { dedupeKey: `confirmation:pilgrim:${booking.id}` } : {}),
    });
  }
}
