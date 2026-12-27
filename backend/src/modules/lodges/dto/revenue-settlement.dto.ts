import type { ManualSettlementMethod, RecordOwnerSettlement } from '@tuljai/types';
import { Type } from 'class-transformer';
import {
  Equals,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateRevenueSettlementDto implements RecordOwnerSettlement {
  @IsUUID('4')
  idempotencyKey!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(9_999_999_999.99)
  amount!: number;

  @IsIn(['BANK_TRANSFER', 'UPI'])
  paymentMethod!: ManualSettlementMethod;

  @IsString()
  @MaxLength(100)
  reference!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  @IsUUID('4')
  accountRevision!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  settlementDate!: string;

  @Equals(true, { message: 'Confirm that the transfer has already been made.' })
  transferConfirmed!: true;
}
