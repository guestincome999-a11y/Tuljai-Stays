import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

export class MarkAttemptPaidDto {
  /** Bank reference / UTR / transaction ID confirming the money was received. */
  @IsString()
  @MinLength(6)
  @MaxLength(60)
  @Matches(/^[A-Za-z0-9][A-Za-z0-9 _./:-]*$/, {
    message: 'Reference may only contain letters, numbers and - _ . / :',
  })
  public reference!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  public notes?: string;
}

export class MarkAttemptFailedDto {
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  public reason!: string;
}

export class KeepAttemptPendingDto {
  /** How long the attempt may stay "pending from bank" before it is flagged overdue. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(336)
  public hours?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  public note?: string;
}
