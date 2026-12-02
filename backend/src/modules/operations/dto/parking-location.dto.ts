import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  Matches,
  Min,
  Max,
} from 'class-validator';

export enum ParkingStatusDto {
  AVAILABLE = 'AVAILABLE',
  SLIGHTLY_BUSY = 'SLIGHTLY_BUSY',
  BUSY = 'BUSY',
  FULL = 'FULL',
}

export class ParkingLocationDto {
  @IsString() @MaxLength(120) name!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() @MaxLength(300) address?: string;
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @Matches(
    /^https:\/\/(maps\.app\.goo\.gl\/|maps\.google\.com\/|(?:www\.)?google\.com\/maps(?:\/|\?|$))/i,
  )
  @MaxLength(1000)
  googleMapsLink!: string;
  @IsOptional() @IsNumber() @Min(-90) @Max(90) latitude?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) longitude?: number;
  @IsOptional() @IsString() @MaxLength(60) type?: string;
  @IsEnum(ParkingStatusDto) status!: ParkingStatusDto;
  @IsBoolean() isActive!: boolean;
  @IsBoolean() isFestivalSpecific!: boolean;
  @IsInt() @Min(0) displayOrder!: number;
}
