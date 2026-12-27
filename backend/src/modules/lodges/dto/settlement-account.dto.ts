import type { SettlementBankAccountType, UpdateSettlementAccount } from '@tuljai/types';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export class SettlementBankDto {
  @IsString()
  @MaxLength(120)
  accountHolderName!: string;

  @IsString()
  @MaxLength(100)
  bankName!: string;

  @IsString()
  @MaxLength(30)
  ifsc!: string;

  @IsIn(['SAVINGS', 'CURRENT', 'OTHER'])
  accountType!: SettlementBankAccountType;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  accountNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  confirmAccountNumber?: string;
}

export class UpdateSettlementAccountDto implements UpdateSettlementAccount {
  @ValidateIf((_object, value) => value !== null)
  @IsUUID('4')
  revision!: string | null;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => SettlementBankDto)
  bank?: SettlementBankDto;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  upiId?: string;
}

export class RevealSettlementAccountDto {
  @IsUUID('4')
  accountRevision!: string;
}
