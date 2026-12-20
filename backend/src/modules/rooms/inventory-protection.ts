import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/** Run after an inventory mutation while holding the shared booking room-type lock. */
export async function assertInventoryCommitments(tx: Prisma.TransactionClient, roomTypeId: string) {
  const violations = await tx.$queryRaw<{ invalid: boolean }[]>(Prisma.sql`
    SELECT public.tuljai_inventory_commitment_violation(${roomTypeId}::uuid) AS invalid`);
  if (violations[0]?.invalid)
    throw new ConflictException(
      'Inventory is committed to Tuljai Stays bookings or active payment holds. View the booking before changing availability.',
    );
}

export function inventoryConflict(error: unknown): never {
  if (error instanceof Error && error.message.includes('Inventory is committed'))
    throw new ConflictException(
      'Inventory is committed to Tuljai Stays bookings or active payment holds. View the booking before changing availability.',
    );
  throw error;
}
