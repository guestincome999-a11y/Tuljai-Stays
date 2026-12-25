import {
  Allow,
  Equals,
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class UpdatePaymentConfigurationDto {
  @IsBoolean() fullOnlineEnabled!: boolean;
  @IsBoolean() payAtLodgeEnabled!: boolean;
  @IsBoolean() partialBookingEnabled!: boolean;
  @IsOptional() @IsBoolean() partialCommissionSetOffEnabled?: boolean;
  @Equals(true) partialBookingNonRefundable!: true;
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(99999999.99)
  partialBookingAdvanceAmount!: number;
  @IsString() @MinLength(30) @MaxLength(4000) paymentPolicyText!: string;
  @IsInt() @Min(1) configurationVersion!: number;
  @IsString() @MinLength(3) @MaxLength(500) changeDescription!: string;
}

export class UpdateSystemSettingDto {
  @Allow()
  value!: unknown;

  @IsOptional()
  @IsString()
  description?: string;

  @IsBoolean()
  @IsOptional()
  isPublic?: boolean;
}

export class UpdateFeatureFlagDto {
  @IsBoolean()
  enabled!: boolean;

  @IsOptional()
  @IsString()
  description?: string;

  @IsInt()
  @IsOptional()
  @Min(0)
  @Max(100)
  rolloutPercentage?: number;
}
