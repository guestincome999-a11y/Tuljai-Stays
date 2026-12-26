import { BookingStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Equals,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateBookingLockDto {
  @IsOptional() @IsIn(['ONLINE', 'PARTIAL']) paymentMethod?: 'ONLINE' | 'PARTIAL';
  @IsUUID() lodgeId!: string;
  @IsUUID() roomTypeId!: string;
  @IsOptional() @IsInt() @Equals(1) roomQuantity?: 1;
  @IsDateString() checkInDate!: string;
  @IsDateString() checkOutDate!: string;
}

export class CreateBookingDto {
  @IsString() lockCode!: string;
  @Type(() => Boolean) @IsBoolean() checkoutDateFlexible!: boolean;
  @IsString() @IsIn(['ONLINE', 'PAY_AT_LODGE', 'PARTIAL']) paymentMethod!:
    'ONLINE' | 'PAY_AT_LODGE' | 'PARTIAL';
  @IsOptional() @IsBoolean() partialPolicyAccepted?: boolean;
  @IsOptional() @IsInt() @Min(1) paymentPolicyVersion?: number;
  @IsString() @MaxLength(120) guestName!: string;
  @Matches(/^\+[1-9]\d{7,14}$/) guestPhone!: string;
  @IsOptional() @Matches(/^\+[1-9]\d{7,14}$/) alternatePhone?: string;
  @IsEmail() @IsOptional() guestEmail?: string;
  @IsOptional() @IsString() @MaxLength(500) guestAddress?: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(50) numberOfAdults!: number;
  @Type(() => Number) @IsInt() @Min(0) @Max(50) numberOfChildren!: number;
  @IsOptional() @IsString() @MaxLength(500) specialRequest?: string;
  @IsString() @MaxLength(500) guestIdProofStoragePath!: string;
  @IsString() @MaxLength(255) guestIdProofOriginalName!: string;
  @IsString()
  @IsIn(['application/pdf', 'image/jpeg', 'image/png'])
  @MaxLength(100)
  guestIdProofMimeType!: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(5 * 1024 * 1024) guestIdProofSizeBytes!: number;
}

export class CancelBookingDto {
  @IsString() @MaxLength(500) reason!: string;
  @IsOptional() @IsBoolean() @Equals(true) confirmed?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(999999999) deductionPaise?: number;
  @IsOptional() @IsUUID() supportTicketId?: string;
  @IsOptional() @IsString() @MaxLength(500) deductionReason?: string;
}
export class CollectPayAtLodgeDto {
  @IsString()
  @MaxLength(24)
  @Matches(/^\d+(?:\.\d{1,2})?$/)
  expectedAmount!: string;
}
export class RejectBookingDto {
  @IsString() @MaxLength(500) reason!: string;
}
export class UpdateBookingStatusDto {
  @IsEnum(BookingStatus) status!: BookingStatus;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsOptional() @IsBoolean() confirmed?: boolean;
}
export class BookingAvailabilityQueryDto {
  @IsDateString() checkInDate!: string;
  @IsDateString() checkOutDate!: string;
}
export class OwnerBookingsQueryDto {
  @IsOptional() @IsString() @MaxLength(120) search?: string;
  @IsEnum(BookingStatus) @IsOptional() status?: BookingStatus;
  @IsOptional() @IsString() lodgeId?: string;
  @IsDateString() @IsOptional() date?: string;
  @IsDateString() @IsOptional() createdOn?: string;
  @IsDateString() @IsOptional() checkInFrom?: string;
  @IsDateString() @IsOptional() checkInTo?: string;
  @IsDateString() @IsOptional() checkOutFrom?: string;
  @IsDateString() @IsOptional() checkOutTo?: string;
  @IsIn(['PAY_AT_LODGE', 'PREPAID']) @IsOptional() payment?: 'PAY_AT_LODGE' | 'PREPAID';
  @IsIn(['asc', 'desc']) @IsOptional() order?: 'asc' | 'desc';
  @Type(() => Number) @IsInt() @IsOptional() @Min(1) page?: number;
  @Type(() => Number) @IsInt() @IsOptional() @Min(1) @Max(100) limit?: number;
}
export class AdminBookingsQueryDto {
  @IsEnum(BookingStatus) @IsOptional() status?: BookingStatus;
  @IsOptional() @IsString() cityId?: string;
  @IsOptional() @IsString() lodgeId?: string;
  @IsDateString() @IsOptional() fromDate?: string;
  @IsDateString() @IsOptional() toDate?: string;
  @Type(() => Number) @IsInt() @IsOptional() @Min(1) page?: number;
  @Type(() => Number) @IsInt() @IsOptional() @Min(1) @Max(100) limit?: number;
}
