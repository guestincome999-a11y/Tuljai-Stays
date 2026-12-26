import { randomBytes } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AuthenticatedUser, BookingLock } from '@tuljai/types';

import { PrismaService } from '../prisma/prisma.service';

import { BookingAvailabilityService } from './booking-availability.service';
import type { CreateBookingLockDto } from './dto/booking.dto';

@Injectable()
export class BookingLocksService {
  private readonly logger = new Logger(BookingLocksService.name);

  public constructor(
    private readonly availabilityService: BookingAvailabilityService,
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  public async createLock(
    dto: CreateBookingLockDto,
    user: AuthenticatedUser,
    checkoutAttemptKey?: string,
  ): Promise<BookingLock> {
    if (checkoutAttemptKey !== undefined && !/^[a-zA-Z0-9_-]{16,128}$/.test(checkoutAttemptKey)) {
      throw new BadRequestException(
        'Idempotency-Key must contain 16â€“128 letters, numbers, hyphens or underscores',
      );
    }
    const { checkInDate, checkOutDate } = this.availabilityService.parseDateRange(
      dto.checkInDate,
      dto.checkOutDate,
    );
    const ttlSeconds = this.configService.get<number>('api.booking.lockTtlSeconds', 300);
    const started = performance.now();
    try {
      const [result] = await this.prisma.$queryRaw<
        Array<{
          hold: {
            check_in_date: string;
            check_out_date: string;
            expires_at: string;
            id: string;
            lock_code: string;
            lodge_id: string;
            room_id: string | null;
            room_type_id: string;
            status: BookingLock['status'];
          } | null;
          inventory_ms: number;
          error_code: string | null;
        }>
      >`SELECT * FROM acquire_checkout_hold(
        ${user.id}::uuid,${dto.lodgeId}::uuid,${dto.roomTypeId}::uuid,
        ${checkInDate}::date,${checkOutDate}::date,${checkoutAttemptKey ?? null}::text,
        ${this.generateLockCode()}::text,${ttlSeconds}::integer)`;
      this.logger.log(
        JSON.stringify({
          operation: 'checkout_inventory',
          correlationId: checkoutAttemptKey,
          durationMs: Math.round(result?.inventory_ms ?? 0),
          outcome: result?.error_code,
        }),
      );
      switch (result?.error_code) {
        case 'KEY_MISMATCH':
          throw new ConflictException('Checkout request was already used for a different stay');
        case 'EXPIRED':
          throw new ConflictException('Checkout expired. Start a new checkout.');
        case 'ALREADY_BOOKED':
          throw new ConflictException(
            'You already have a booking for this stay. Open My Bookings.',
          );
        case 'ROOM_UNAVAILABLE':
          throw new ConflictException('Room type is no longer available for booking');
        case 'INVENTORY_CONFLICT':
          throw new ConflictException({
            code: 'INVENTORY_CONFLICT',
            message: 'Room type is not available for the selected dates',
          });
      }
      const lock = result?.hold;
      if (!lock)
        throw new ServiceUnavailableException('Could not prepare the room hold. Please retry.');
      return {
        checkInDate: lock.check_in_date,
        checkOutDate: lock.check_out_date,
        expiresAt: new Date(lock.expires_at + 'Z').toISOString(),
        id: lock.id,
        lockCode: lock.lock_code,
        lodgeId: lock.lodge_id,
        roomId: lock.room_id,
        roomTypeId: lock.room_type_id,
        status: lock.status,
      };
    } finally {
      this.logger.log(
        JSON.stringify({
          operation: 'checkout_hold_transaction',
          correlationId: checkoutAttemptKey,
          durationMs: Math.round(performance.now() - started),
        }),
      );
    }
  }

  /** Legacy callers can explicitly release their own hold before opening payment. */
  public async releaseLock(lockCode: string, user: AuthenticatedUser): Promise<boolean> {
    const result = await this.prisma.bookingLock.updateMany({
      data: { expiresAt: new Date(), status: 'RELEASED' },
      where: { lockCode, pilgrimUserId: user.id, status: 'ACTIVE', paymentProtected: false },
    });
    return result.count > 0;
  }

  public async expireLocks(): Promise<number> {
    const result = await this.prisma.bookingLock.updateMany({
      data: { status: 'EXPIRED', paymentProtected: false },
      where: {
        expiresAt: { lte: new Date() },
        status: 'ACTIVE',
      },
    });

    return result.count;
  }

  public prepaidHoldSeconds(): number {
    return this.configService.get<number>('api.booking.prepaidOrderHoldSeconds', 900);
  }

  private generateLockCode(): string {
    return `TJS-LOCK-${randomBytes(16).toString('hex').toUpperCase()}`;
  }
}
