import { randomUUID } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { OwnerSettlementAccount, Prisma } from '@prisma/client';
import type {
  ManualSettlementMethod,
  SettlementAccount,
  UpdateSettlementAccount,
} from '@tuljai/types';

import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';

import { decryptSettlementDetails, encryptSettlementDetails } from './settlement-encryption';

type AccountDetails = {
  bank?: Omit<NonNullable<SettlementAccount['bank']>, 'accountLast4'> & { accountNumber: string };
  upiId?: string;
};

type LodgePayee = { lodgeName: string; owner: { id: string; name: string } | null };
type LockedPayee = NonNullable<LodgePayee['owner']>;

function normalizeDetails(
  input: UpdateSettlementAccount,
  previous: AccountDetails,
): AccountDetails {
  if (!input.bank && input.upiId == null) {
    throw new BadRequestException('Enter bank account or UPI details.');
  }
  const details = { ...previous };
  if (input.bank) {
    const accountHolderName = input.bank.accountHolderName.trim();
    const bankName = input.bank.bankName.trim();
    const ifsc = input.bank.ifsc.trim().toUpperCase();
    if (!accountHolderName || !bankName) {
      throw new BadRequestException('Enter the account holder name and bank name.');
    }
    if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) {
      throw new BadRequestException('Enter a valid IFSC code, such as SBIN0001234.');
    }
    const number = input.bank.accountNumber?.replace(/\s/g, '') ?? '';
    const confirmation = input.bank.confirmAccountNumber?.replace(/\s/g, '') ?? '';
    const accountNumber = number || confirmation ? number : previous.bank?.accountNumber;
    if (!accountNumber || !/^\d{6,18}$/.test(accountNumber)) {
      throw new BadRequestException('Enter a bank account number with 6 to 18 digits.');
    }
    if ((number || confirmation) && number !== confirmation) {
      throw new BadRequestException('Bank account numbers must match.');
    }
    details.bank = {
      accountHolderName,
      bankName,
      ifsc,
      accountNumber,
      accountType: input.bank.accountType,
    };
  }

  if (input.upiId != null) {
    const upiId = input.upiId.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{1,127}@[a-z][a-z0-9]{1,63}$/.test(upiId) || upiId.length > 150) {
      throw new BadRequestException('Enter a valid UPI ID, such as name@bank.');
    }
    details.upiId = upiId;
  }
  return details;
}

@Injectable()
export class SettlementAccountService {
  public constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  public async getOwnerAccount(ownerId: string): Promise<SettlementAccount | null> {
    return this.prisma.$transaction((tx) => this.viewAccount(tx, ownerId));
  }

  public async updateOwnerAccount(ownerId: string, input: UpdateSettlementAccount) {
    return this.prisma.$transaction(async (tx) => {
      const current = await this.lockAccount(tx, ownerId);
      if ((current?.revision ?? null) !== input.revision) {
        throw new ConflictException(
          'Settlement account changed. Reload your details and try again.',
        );
      }
      const details = normalizeDetails(input, current ? this.decrypt(current) : {});
      const revision = randomUUID();
      const data = {
        revision,
        encryptedDetails: encryptSettlementDetails(details, this.accountContext(ownerId, revision)),
        updatedAt: new Date(),
      };
      const saved = await tx.ownerSettlementAccount.upsert({
        where: { ownerUserId: ownerId },
        create: { ownerUserId: ownerId, ...data },
        update: data,
      });
      await tx.auditLog.create({
        data: {
          action: 'OWNER_SETTLEMENT_ACCOUNT_UPDATED',
          entityType: 'owner_settlement_account',
          entityId: ownerId,
          actorUserId: ownerId,
          metadata: { revision, hasBank: !!details.bank, hasUpi: !!details.upiId },
        },
      });
      return this.accountView(tx, saved, details);
    });
  }

  public async adminAccount(lodgeId: string) {
    return this.prisma.$transaction(async (tx) => {
      const payee = await this.lodgePayee(tx, lodgeId);
      const account = payee.owner ? await this.viewAccount(tx, payee.owner.id) : null;
      return { lodgeName: payee.lodgeName, ownerName: payee.owner?.name ?? null, account };
    });
  }

  public async revealAccountNumber(actorId: string, revision: string, lodgeId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const ownerId = lodgeId ? (await this.lodgePayee(tx, lodgeId)).owner?.id : actorId;
      if (!ownerId) throw new NotFoundException('Owner has not added settlement account details.');
      const { bank } = this.requireRevision(await this.lockAccount(tx, ownerId), revision);
      if (!bank) throw new NotFoundException('A bank account has not been added.');
      await tx.auditLog.create({
        data: {
          action: 'SETTLEMENT_ACCOUNT_NUMBER_REVEALED',
          entityType: 'owner_settlement_account',
          actorUserId: actorId,
          entityId: ownerId,
          metadata: { revision, lodgeId: lodgeId ?? null },
        },
      });
      return { accountNumber: bank.accountNumber };
    });
  }

  public async remindOwner(lodgeId: string) {
    const reminder = await this.prisma.$transaction(async (tx) => {
      const payee = await this.lodgePayee(tx, lodgeId);
      if (!payee.owner)
        throw new BadRequestException('Assign a primary lodge owner before sending a reminder.');
      if (await this.lockAccount(tx, payee.owner.id)) {
        throw new ConflictException(
          'The owner has already added settlement account details. Refresh the settlement details.',
        );
      }
      const notice = {
        recipientUserId: payee.owner.id,
        lodgeId,
        type: 'SYSTEM' as const,
        title: 'Add settlement account',
        body: 'Please add your bank account or UPI details to receive lodge settlements.',
        dedupeKey: `settlement-account-reminder:${lodgeId}:${payee.owner.id}:${new Date().toISOString().slice(0, 10)}`,
      };
      await this.notifications.queueInApp(tx, notice);
      return notice;
    });
    await this.notifications.create(reminder);
    return { notified: true };
  }

  public paidNotification(ownerId: string, lodgeId: string, settlementId: string, amount: number) {
    return {
      recipientUserId: ownerId,
      lodgeId,
      type: 'SYSTEM' as const,
      title: 'Settlement recorded',
      body: `₹${amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })} has been settled to your registered settlement account.`,
      dedupeKey: `owner-settlement-paid:${settlementId}`,
    };
  }

  public enqueuePaid(
    tx: Prisma.TransactionClient,
    notice: ReturnType<SettlementAccountService['paidNotification']>,
  ) {
    return this.notifications.queueInApp(tx, notice);
  }

  public deliverPaid(notice: ReturnType<SettlementAccountService['paidNotification']>) {
    return this.notifications.create(notice);
  }

  public async snapshot(
    tx: Prisma.TransactionClient,
    lodgeId: string,
    settlementId: string,
    revision: string,
    method: ManualSettlementMethod,
  ) {
    const { owner } = await this.lodgePayee(tx, lodgeId);
    if (!owner) throw new BadRequestException('Owner has not added settlement account details.');
    const details = this.requireRevision(await this.lockAccount(tx, owner.id), revision);
    const destination = method === 'BANK_TRANSFER' ? details.bank : details.upiId;
    if (!destination)
      throw new BadRequestException('The owner has not added details for this settlement method.');
    const bank = method === 'BANK_TRANSFER' ? details.bank : undefined;
    return {
      ownerId: owner.id,
      bankName: bank?.bankName ?? null,
      accountLast4: bank?.accountNumber.slice(-4) ?? null,
      maskedUpiId: method === 'UPI' ? this.maskUpi(details.upiId!) : null,
      encrypted: encryptSettlementDetails(
        { method, destination },
        `settlement:${lodgeId}:${settlementId}`,
      ),
    };
  }

  private async lodgePayee(tx: Prisma.TransactionClient, lodgeId: string): Promise<LodgePayee> {
    // Owner assignment administration updates membership before the lodge.
    const owners = await tx.$queryRaw<(LockedPayee & { primary: boolean })[]>`
      SELECT u.id, lo.owner_name AS name, lo.is_primary AS primary
      FROM lodge_owners lo JOIN users u ON u.id=lo.user_id
      WHERE lo.lodge_id=${lodgeId}::uuid AND lo.member_type='OWNER' AND lo.is_active AND lo.deleted_at IS NULL
        AND u.is_active AND u.deleted_at IS NULL AND 'OWNER'=ANY(u.roles)
      ORDER BY lo.id FOR SHARE OF lo,u`;
    const [lodge] = await tx.$queryRaw<{ name: string; ownerId: string | null }[]>`
      SELECT name, owner_user_id AS "ownerId" FROM lodges WHERE id=${lodgeId}::uuid
      AND deleted_at IS NULL FOR SHARE`;
    if (!lodge) throw new NotFoundException('Lodge not found.');
    const primary = owners.filter((owner) => owner.primary);
    const owner = lodge.ownerId
      ? owners.find((candidate) => candidate.id === lodge.ownerId)
      : primary.length === 1
        ? primary[0]
        : owners.length === 1
          ? owners[0]
          : undefined;
    return { lodgeName: lodge.name, owner: owner ?? null };
  }

  private async lockAccount(tx: Prisma.TransactionClient, ownerId: string) {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`settlement-account:${ownerId}`}::text,0))::text`;
    return tx.ownerSettlementAccount.findUnique({ where: { ownerUserId: ownerId } });
  }

  private async viewAccount(tx: Prisma.TransactionClient, ownerId: string) {
    const row = await tx.ownerSettlementAccount.findUnique({ where: { ownerUserId: ownerId } });
    return row ? this.accountView(tx, row, this.decrypt(row)) : null;
  }

  private accountContext(ownerId: string, revision: string) {
    return `owner-settlement-account:${ownerId}:${revision}`;
  }

  private decrypt(row: OwnerSettlementAccount): AccountDetails {
    return decryptSettlementDetails(
      row.encryptedDetails,
      this.accountContext(row.ownerUserId, row.revision),
    );
  }

  private requireRevision(row: OwnerSettlementAccount | null, revision: string) {
    if (!row) throw new BadRequestException('Owner has not added settlement account details.');
    if (row.revision !== revision) {
      throw new ConflictException(
        'The settlement account changed. Reload and confirm the payment destination.',
      );
    }
    return this.decrypt(row);
  }

  private maskUpi(upiId: string) {
    const [name, handle] = upiId.split('@');
    return `••••${name!.length > 2 ? name!.slice(-2) : ''}@${handle}`;
  }

  private async accountView(
    tx: Prisma.TransactionClient,
    row: OwnerSettlementAccount,
    details: AccountDetails,
  ): Promise<SettlementAccount> {
    const [payout] = await tx.$queryRaw<{ processing: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM lodge_revenue_settlement_history
        WHERE destination_owner_id=${row.ownerUserId}::uuid AND status IN ('PENDING','PROCESSING')) AS processing`;
    const bank = details.bank;
    return {
      revision: row.revision,
      updatedAt: row.updatedAt.toISOString(),
      bank: bank
        ? {
            accountHolderName: bank.accountHolderName,
            bankName: bank.bankName,
            accountType: bank.accountType,
            ifsc: bank.ifsc,
            accountLast4: bank.accountNumber.slice(-4),
          }
        : null,
      upiId: details.upiId ?? null,
      hasProcessingPayout: payout?.processing ?? false,
    };
  }
}
