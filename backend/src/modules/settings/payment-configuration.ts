import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type {
  BookingPaymentMode,
  BookingPaymentSnapshot,
  PaymentConfiguration,
} from '@tuljai/types';

export const PAYMENT_CONFIGURATION_KEY = 'payment_configuration';

// Always read the database for transaction admission; process-local caches cannot
// enforce an immediate disable across multiple backend instances.
export async function readPaymentConfiguration(
  db: Pick<Prisma.TransactionClient, 'systemSetting'>,
): Promise<PaymentConfiguration> {
  const setting = await db.systemSetting.findUnique({
    where: { key: PAYMENT_CONFIGURATION_KEY },
    select: { value: true },
  });
  if (!setting) throw new ServiceUnavailableException('Payment configuration is unavailable');
  return setting.value as unknown as PaymentConfiguration;
}

export function assertPaymentMode(
  configuration: PaymentConfiguration,
  mode: BookingPaymentMode,
): void {
  const enabled =
    mode === 'ONLINE'
      ? configuration.fullOnlineEnabled
      : mode === 'PARTIAL'
        ? configuration.partialBookingEnabled
        : mode === 'PAY_AT_LODGE' && configuration.payAtLodgeEnabled;
  if (!enabled)
    throw new BadRequestException('This payment mode is currently unavailable. Refresh checkout.');
}

export function snapshotPayment(
  configuration: PaymentConfiguration,
  mode: BookingPaymentMode,
  totalAmount: number,
): BookingPaymentSnapshot {
  assertPaymentMode(configuration, mode);
  const totalPaise = Math.round(totalAmount * 100);
  const advancePaise = Math.round(configuration.partialBookingAdvanceAmount * 100);
  if (!Number.isSafeInteger(totalPaise) || totalPaise <= 0)
    throw new BadRequestException('Invalid booking amount');
  if (
    mode === 'PARTIAL' &&
    (!Number.isSafeInteger(advancePaise) || advancePaise <= 0 || advancePaise >= totalPaise)
  )
    throw new BadRequestException(
      'Partial booking advance must be greater than zero and less than the booking total',
    );
  const onlinePaise = mode === 'ONLINE' ? totalPaise : mode === 'PARTIAL' ? advancePaise : 0;
  return {
    mode,
    configuration,
    totalAmount: totalPaise / 100,
    onlineAmount: onlinePaise / 100,
    lodgeAmount: (totalPaise - onlinePaise) / 100,
  };
}

export function paymentSnapshot(value: unknown): BookingPaymentSnapshot | null {
  if (!value || typeof value !== 'object' || !('mode' in value)) return null;
  return value as BookingPaymentSnapshot;
}

export function retainsPartialAdvance(value: unknown, pilgrimCancellation: boolean): boolean {
  const snapshot = paymentSnapshot(value);
  return (
    pilgrimCancellation &&
    snapshot?.mode === 'PARTIAL' &&
    snapshot.configuration.partialBookingNonRefundable === true &&
    (snapshot.policySource === 'TERMS_AND_CONDITIONS' || Boolean(snapshot.policyAcceptedAt))
  );
}
