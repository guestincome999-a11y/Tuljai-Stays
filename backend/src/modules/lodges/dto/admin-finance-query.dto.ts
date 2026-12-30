import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

import { FinancialQueryDto } from './financial-query.dto';

export class AdminFinanceQueryDto extends FinancialQueryDto {
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @IsIn(['ONLINE', 'PARTIAL', 'PAY_AT_LODGE']) mode?: string;
  @IsOptional() @IsString() @MaxLength(40) status?: string;
  @IsOptional() @IsString() @MaxLength(40) bookingStatus?: string;
  @IsOptional() @IsString() @MaxLength(40) kind?: string;
  @IsOptional() @IsString() @MaxLength(40) settlementStatus?: string;
  @IsOptional() @IsIn(['PENDING', 'COMPLETED']) tab?: string;
}
