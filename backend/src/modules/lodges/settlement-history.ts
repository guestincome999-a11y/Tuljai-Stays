import { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '@tuljai/types';

export function settlementHistoryColumns(user?: AuthenticatedUser) {
  const canSeeDestination =
    !user || user.roles.includes('ADMIN') || user.roles.includes('SUPER_ADMIN')
      ? Prisma.sql`TRUE`
      : Prisma.sql`${user.roles.includes('OWNER')}::boolean
        AND (destination_owner_id IS NULL OR destination_owner_id=${user.id}::uuid)`;
  return Prisma.sql`status::text AS status,
    CASE WHEN ${canSeeDestination} THEN bank_name END AS "bankName",
    CASE WHEN ${canSeeDestination} THEN account_last4 END AS "accountLast4",
    CASE WHEN ${canSeeDestination} THEN masked_upi_id END AS "maskedUpiId",
    CASE WHEN ${canSeeDestination} THEN provider_payout_id END AS "providerPayoutId",
    CASE WHEN ${canSeeDestination} THEN notes END AS notes`;
}
