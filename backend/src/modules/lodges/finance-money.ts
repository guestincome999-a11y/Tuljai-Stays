import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export function paise(value: string | number): bigint {
  const amount = new Prisma.Decimal(value).mul(100);
  if (!amount.isInteger() || amount.isNegative())
    throw new BadRequestException('Enter a non-negative amount with at most two decimals.');
  return BigInt(amount.toFixed(0));
}

export function rupees(value: bigint): string {
  return new Prisma.Decimal(value.toString()).div(100).toFixed(2);
}
