import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '@tuljai/types';

import { PrismaService } from '../prisma/prisma.service';
import { RealtimeEventsService } from '../realtime/realtime-events.service';

import { FinancialQueryDto } from './dto/financial-query.dto';
import { LodgeAccessService } from './lodge-access.service';

@Injectable()
export class FinanceTrashService {
  public constructor(
    private readonly prisma: PrismaService,
    private readonly access: LodgeAccessService,
    private readonly realtime: RealtimeEventsService,
  ) {}

  public async list(user: AuthenticatedUser, query: FinancialQueryDto) {
    if (!this.access.isAdmin(user)) throw new ForbiddenException('Administrator required.');
    const where = Prisma.sql`WHERE t.restored_at IS NULL AND (${query.lodgeId ?? null}::uuid IS NULL OR t.lodge_id=${query.lodgeId ?? null}::uuid)`;
    const [items, counts] = await Promise.all([
      this.prisma.$queryRaw(Prisma.sql`
        SELECT t.id,t.lodge_id AS "lodgeId",l.name AS "lodgeName",t.reason,t.archived_at AS "archivedAt",
          CASE WHEN t.booking_id IS NOT NULL THEN 'BOOKING' ELSE 'PAYOUT' END AS type,
          COALESCE(b.booking_code,s.reference,'Recorded payout') AS reference,
          COALESCE(b.total_amount,s.amount)::text AS amount
        FROM finance_trash t JOIN lodges l ON l.id=t.lodge_id
        LEFT JOIN bookings b ON b.id=t.booking_id LEFT JOIN lodge_revenue_settlements s ON s.id=t.revenue_settlement_id
        ${where} ORDER BY t.archived_at DESC,t.id LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}`),
      this.prisma.$queryRaw<{ count: number }[]>(
        Prisma.sql`SELECT COUNT(*)::int AS count FROM finance_trash t ${where}`,
      ),
    ]);
    return { items, totalItems: counts[0]!.count, page: query.page };
  }

  public async restore(id: string, user: AuthenticatedUser) {
    if (!this.access.isAdmin(user)) throw new ForbiddenException('Administrator required.');
    const lodgeId = await this.prisma.$transaction(async (tx) => {
      const [identity] = await tx.$queryRaw<{ lodgeId: string; bookingId: string | null }[]>`
        SELECT lodge_id AS "lodgeId",booking_id AS "bookingId" FROM finance_trash WHERE id=${id}::uuid`;
      if (!identity) throw new NotFoundException('Trash record not found.');
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`lodge-finance:${identity.lodgeId}`}::text,0))::text`;
      if (identity.bookingId)
        await tx.$queryRaw`SELECT id FROM bookings WHERE id=${identity.bookingId}::uuid FOR UPDATE`;
      const [row] = await tx.$queryRaw<
        { restoredAt: Date | null; previousDeletedAt: Date | null }[]
      >`
        SELECT restored_at AS "restoredAt",previous_deleted_at AS "previousDeletedAt" FROM finance_trash WHERE id=${id}::uuid FOR UPDATE`;
      if (row!.restoredAt) return identity.lodgeId;
      if (identity.bookingId)
        await tx.$executeRaw`
        UPDATE bookings SET deleted_at=${row!.previousDeletedAt}::timestamp,updated_at=CURRENT_TIMESTAMP WHERE id=${identity.bookingId}::uuid`;
      await tx.$executeRaw`UPDATE finance_trash SET restored_at=CURRENT_TIMESTAMP,restored_by_user_id=${user.id}::uuid WHERE id=${id}::uuid`;
      await tx.auditLog.create({
        data: {
          action: 'TEST_FINANCE_RESTORED',
          actorUserId: user.id,
          entityType: 'finance_trash',
          entityId: id,
          metadata: { lodgeId: identity.lodgeId, bookingId: identity.bookingId },
        },
      });
      return identity.lodgeId;
    });
    this.realtime.publishToLodge(lodgeId, 'dashboard:update', {
      lodgeId,
      financialUpdated: true,
      updatedAt: new Date().toISOString(),
    });
    return { restored: true };
  }
}
