import { IsIn, IsInt, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';

export class FinancialAdjustmentDto {
  @IsUUID()
  originalEntryId!: string;

  @IsUUID()
  idempotencyKey!: string;

  @IsIn(['DEBIT', 'CREDIT'])
  direction!: 'DEBIT' | 'CREDIT';

  @IsInt()
  @Min(1)
  @Max(2147483647)
  amountPaise!: number;

  @IsString()
  @MinLength(5)
  @MaxLength(1000)
  reason!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  reference!: string;
}
