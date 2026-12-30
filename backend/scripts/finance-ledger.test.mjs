import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

import { exampleBank, manualSettlement, settlementServices } from './settlement-test-fixture.mjs';

const require = createRequire(import.meta.url);
require('ts-node').register({
  project: fileURLToPath(new URL('../tsconfig.json', import.meta.url)),
  transpileOnly: true,
});
const { PrismaPg } = require('@prisma/adapter-pg');
const { PrismaClient } = require('@prisma/client');

const {
  BookingAvailabilityService,
} = require('../src/modules/bookings/booking-availability.service.ts');
const {
  AdminFinanceWorkspaceService,
} = require('../src/modules/lodges/admin-finance-workspace.service.ts');
const { FinancialQueryDto } = require('../src/modules/lodges/dto/financial-query.dto.ts');
const { paise, rupees } = require('../src/modules/lodges/finance-money.ts');
const { FinanceTrashService } = require('../src/modules/lodges/finance-trash.service.ts');
const { LodgeAccessService } = require('../src/modules/lodges/lodge-access.service.ts');
const { RoomsService } = require('../src/modules/rooms/rooms.service.ts');
const { AuditLogService } = require('../src/shared/audit/audit-log.service.ts');

test('money conversion has exact minor units', () => {
  assert.equal(paise('1000000000.01'), 100000000001n);
  assert.equal(rupees(100000000001n), '1000000000.01');
  assert.throws(() => paise('1.001'));
});

test(
  'migrations and authoritative financial services on isolated PostgreSQL WASM',
  { timeout: 180000 },
  async (t) => {
    const pg = await PGlite.create();
    const server = new PGLiteSocketServer({
      db: pg,
      host: '127.0.0.1',
      port: 0,
      maxConnections: 1,
    });
    let db;
    try {
      const root = new URL('../prisma/migrations/', import.meta.url);
      for (const dir of readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .sort((a, b) => a.name.localeCompare(b.name))) {
        // Known historical fixture requirements, shared with booking-integration.test.mjs.
        if (dir.name === '20260821123000_add_review_owner_responses') continue;
        if (dir.name === '20260819090000_sync_online_payment_setting')
          await pg.exec(
            "INSERT INTO system_settings(id,key,value,updated_at) VALUES(gen_random_uuid(),'enable_online_payments','false'::jsonb,CURRENT_TIMESTAMP)",
          );
        try {
          await pg.exec(readFileSync(new URL(`${dir.name}/migration.sql`, root), 'utf8'));
        } catch (error) {
          throw new Error(`Migration ${dir.name}: ${error.message}`, { cause: error });
        }
      }
      await server.start();
      db = new PrismaClient({
        adapter: new PrismaPg({
          connectionString: `postgresql://postgres:postgres@${server.getServerConn()}/postgres`,
          max: 1,
        }),
      });
      const audit = new AuditLogService(db);
      const access = new LodgeAccessService(db);
      const { accounts, finance } = settlementServices(db, access, audit);
      const notifications = new Proxy({}, { get: () => async () => undefined });
      const rooms = new RoomsService(
        audit,
        new BookingAvailabilityService(db),
        { invalidate() {} },
        access,
        notifications,
        db,
        { publishToRole() {}, publishToLodge() {} },
      );
      async function fixture({
        amount = '1000.00',
        rate = 10,
        method = 'ONLINE',
        partialSetOff,
      } = {}) {
        const owner = await db.user.create({ data: { roles: ['OWNER'] } });
        const account = await accounts.updateOwnerAccount(owner.id, {
          revision: null,
          bank: exampleBank,
        });
        const admin = await db.user.create({ data: {} });
        const pilgrim = await db.user.create({ data: {} });
        const city = await db.city.create({
          data: { name: 'Ledger test', slug: randomUUID(), state: 'MH', country: 'IN' },
        });
        const lodge = await db.lodge.create({
          data: {
            name: 'Ledger test lodge',
            slug: randomUUID(),
            cityId: city.id,
            propertyType: 'LODGE',
            primaryPhone: '+919999999999',
            status: 'VERIFIED',
            verificationStatus: 'VERIFIED',
          },
        });
        await db.lodgeOwner.create({
          data: {
            lodgeId: lodge.id,
            userId: owner.id,
            ownerName: 'Test owner',
            ownerPhone: '+919999999999',
          },
        });
        const type = await db.roomType.create({
          data: {
            lodgeId: lodge.id,
            name: 'Test room',
            slug: randomUUID(),
            basePrice: amount,
            capacityAdults: 2,
            capacityChildren: 0,
            totalRooms: 1,
          },
        });
        const room = await db.room.create({
          data: { lodgeId: lodge.id, roomTypeId: type.id, roomNumber: '1' },
        });
        await db.$executeRaw`INSERT INTO lodge_commission_settings(lodge_id,commission_enabled,commission_rate_percent,effective_from) VALUES(${lodge.id}::uuid,true,${rate},CURRENT_TIMESTAMP-interval '1 day')`;
        if (partialSetOff !== undefined) {
          await db.$executeRaw`UPDATE system_settings SET value=jsonb_set(value,'{partialCommissionSetOffEnabled}',to_jsonb(${partialSetOff}::boolean)) WHERE key='payment_configuration'`;
        }
        const booking = await db.booking.create({
          data: {
            bookingCode: randomUUID(),
            pilgrimUserId: pilgrim.id,
            lodgeId: lodge.id,
            roomTypeId: type.id,
            roomId: room.id,
            cityId: city.id,
            status: method === 'ONLINE' ? 'ACCEPTED' : 'CHECKED_IN',
            paymentStatus:
              partialSetOff !== undefined
                ? 'ADVANCE_PAID'
                : method === 'ONLINE'
                  ? 'FULLY_PAID'
                  : 'PAY_AT_LODGE',
            ...(partialSetOff !== undefined
              ? {
                  advanceAmount: 300,
                  balanceAmount: Number(amount) - 300,
                  paymentSnapshot: {
                    mode: 'PARTIAL',
                    onlineAmount: 300,
                    lodgeAmount: Number(amount) - 300,
                  },
                }
              : {}),
            guestName: 'Synthetic guest',
            guestPhone: '+919999999999',
            numberOfAdults: 1,
            numberOfChildren: 0,
            totalGuests: 1,
            totalAmount: amount,
            checkInDate: new Date('2099-01-01'),
            checkOutDate: new Date('2099-01-03'),
          },
        });
        const collection = await db.paymentCollection.create({
          data: {
            bookingId: booking.id,
            method,
            provider: method === 'ONLINE' ? 'RAZORPAY' : null,
            amount: partialSetOff !== undefined ? 300 : amount,
            status: 'PAID',
            providerPaymentId: method === 'ONLINE' ? `pay_${randomUUID()}` : null,
            paidAt: new Date(),
          },
        });
        return {
          owner: { id: owner.id, roles: ['OWNER'] },
          account,
          admin: { id: admin.id, roles: ['ADMIN'] },
          lodge,
          type,
          room,
          booking,
          collection,
        };
      }
      const query = () => new FinancialQueryDto();
      const report = (f) => finance.financialPage({ ...query(), lodgeId: f.lodge.id }, f.admin);
      await t.test(
        'cancelled payments separate Tuljai Stays revenue from lodge revenue and refunds',
        async () => {
          const workspace = new AdminFinanceWorkspaceService(db);
          const partial = await fixture({ partialSetOff: false });
          const full = await fixture();
          const waived = await fixture();
          async function cancel(f, amount) {
            await db.booking.update({
              where: { id: f.booking.id },
              data: { status: 'CANCELLED', cancelledAt: new Date() },
            });
            return db.bookingRefund.create({
              data: {
                bookingId: f.booking.id,
                collectionId: f.collection.id,
                reference: randomUUID(),
                providerPaymentId: f.collection.providerPaymentId,
                amount,
                eligibleAmount: amount,
                reason: 'Synthetic cancellation',
                status: amount ? 'PENDING' : 'NOT_REQUIRED',
              },
            });
          }
          async function complete(refund) {
            await db.bookingRefund.update({
              where: { id: refund.id },
              data: { status: 'PROCESSED', processedAt: new Date() },
            });
          }

          await cancel(partial, 0);
          const fullRefund = await cancel(full, 80000);
          const waivedRefund = await cancel(waived, 100000);
          const pending = await workspace.booking(full.booking.id);
          assert.equal(pending.status, 'CANCELLED');
          assert.equal(pending.paymentStatus, 'REFUND_PENDING');
          assert.equal(pending.cancellationRevenue, '0.00');
          assert.equal(pending.eligibleGenerated, '0.00');
          assert.equal(pending.held, '1000.00');
          assert.ok(
            (await report(full)).reconciliation.issues.some(
              (issue) => issue.code === 'CANCELLED_FUNDS_HELD',
            ),
          );
          await complete(fullRefund);
          await complete(waivedRefund);

          for (const [bookingFixture, paymentStatus, refund, retained] of [
            [partial, 'CANCELLATION_CHARGE_RETAINED', '0.00', '300.00'],
            [full, 'REFUNDED', '800.00', '200.00'],
            [waived, 'REFUNDED', '1000.00', '0.00'],
          ]) {
            const { items, totalItems } = await workspace.bookings({
              ...query(),
              lodgeId: bookingFixture.lodge.id,
              bookingStatus: 'CANCELLED',
              status: paymentStatus,
            });
            assert.equal(totalItems, 1);
            const [row] = items;
            assert.equal(row.status, 'CANCELLED');
            assert.equal(row.paymentStatus, paymentStatus);
            assert.equal(row.refunds, refund);
            assert.equal(row.cancellationRevenue, retained);
            assert.equal(row.eligibleGenerated, '0.00');
            assert.equal(row.eligibleReceived, '0.00');
            assert.equal(row.settlementStatus, 'NOT_PAYABLE');
            assert.equal(row.payable, '0.00');
            assert.equal(row.held, '0.00');
            const lodgeReport = await report(bookingFixture);
            assert.equal(lodgeReport.summary.generated, '0.00');
            assert.equal(lodgeReport.summary.eligibleOnlineReceived, '0.00');
            assert.equal(lodgeReport.reconciliation.status, 'VERIFIED');
          }
          const overview = await finance.financialPage(query(), partial.admin);
          assert.equal(overview.cancellationRevenue, '500.00');
          assert.equal(overview.summary.generated, '0.00');
        },
      );
      await t.test(
        'admin records use the active ledger, stored partial terms, and masked settlement history',
        async () => {
          const workspace = new AdminFinanceWorkspaceService(db);
          const setOff = await fixture({ partialSetOff: true });
          const separate = await fixture({ partialSetOff: false });
          for (const [fixtureData, advanceCommission, pending, payable] of [
            [setOff, '100.00', '0.00', '200.00'],
            [separate, '0.00', '100.00', '300.00'],
          ]) {
            const filters = {
              ...query(),
              lodgeId: fixtureData.lodge.id,
              mode: 'PARTIAL',
              search: 'Synthetic guest',
              limit: 1,
            };
            const bookings = await workspace.bookings(filters);
            assert.equal(bookings.totalItems, 1);
            assert.equal((await workspace.bookings({ ...filters, page: 2 })).items.length, 0);
            assert.equal((await workspace.bookings({ ...filters, mode: 'ONLINE' })).totalItems, 0);
            assert.equal(bookings.items[0].totalCollected, '300.00');
            assert.equal(Number(bookings.items[0].remainingAtLodge), 700);
            assert.equal(bookings.items[0].commissionSetOff, advanceCommission);
            assert.equal(bookings.items[0].pending, pending);
            assert.equal(bookings.items[0].payable, payable);
            assert.equal((await report(fixtureData)).summary.payable, payable);
          }
          const trend = await workspace.trend(query());
          assert.deepEqual(
            trend.modes.find((mode) => mode.mode === 'PARTIAL'),
            {
              mode: 'PARTIAL',
              bookings: 2,
              revenue: '2000.00',
            },
          );
          const pending = (
            await workspace.pendingPayouts({ ...query(), search: 'Test owner' })
          ).items.find((row) => row.lodgeId === separate.lodge.id);
          assert.equal(pending.beforeCommission, '300.00');
          assert.equal(pending.commissionApplied, '0.00');
          assert.equal((await workspace.payoutTotal()).payable, '500.00');
          const transfer = manualSettlement(setOff.account.revision, { amount: 100 });
          await finance.createRevenueSettlement(setOff.lodge.id, transfer, setOff.admin.id);
          await finance.createRevenueSettlement(setOff.lodge.id, transfer, setOff.admin.id);
          const history = await workspace.completedPayouts({
            ...query(),
            search: transfer.reference,
          });
          assert.equal(history.totalItems, 1);
          const [receipt] = history.items;
          assert.equal(receipt.status, 'PAID');
          assert.equal(receipt.accountLast4, exampleBank.accountNumber.slice(-4));
          assert.equal(receipt.amount, '100.00');
          assert.equal(receipt.destinationSnapshot, undefined);
          assert.equal((await workspace.payoutTotal()).payable, '400.00');
          const detail = await workspace.booking(setOff.booking.id);
          assert.equal(detail.payments[0].reference, setOff.collection.providerPaymentId);
          assert.equal(detail.settlementReferences[0].reference, transfer.reference);
          const journal = await workspace.journal({
            ...query(),
            search: transfer.reference,
            kind: 'REVENUE_SETTLEMENT',
            status: 'POSTED',
          });
          assert.equal(journal.totalItems, 1);
          assert.equal(journal.items[0].amountPaise, '10000');
        },
      );
      await t.test(
        'receivable count and booking list track partial and completed settlements',
        async () => {
          const f = await fixture();
          const filters = { ...query(), receivableOnly: true };
          const before = await finance.ownerFinance(f.lodge.id, filters, f.owner);
          assert.equal(before.balance.ownerPayable, '900.00');
          assert.equal(before.balance.receivableBookings, 1);
          assert.equal(before.totalItems, 1);
          assert.equal(before.bookings[0].payableAmount, '900.00');
          await finance.createRevenueSettlement(
            f.lodge.id,
            manualSettlement(f.account.revision, { amount: 400 }),
            f.admin.id,
          );
          const partial = await finance.ownerFinance(f.lodge.id, filters, f.owner);
          assert.equal(partial.balance.ownerPayable, '500.00');
          assert.equal(partial.balance.receivableBookings, 1);
          assert.equal(partial.bookings[0].payableAmount, '500.00');
          assert.equal(partial.bookings[0].settledAmount, '400.00');
          assert.equal(partial.days[0].revenue, '500.00');
          await finance.createRevenueSettlement(
            f.lodge.id,
            manualSettlement(f.account.revision, { amount: 500 }),
            f.admin.id,
          );
          const complete = await finance.ownerFinance(f.lodge.id, filters, f.owner);
          assert.equal(complete.balance.ownerPayable, '0.00');
          assert.equal(complete.balance.receivableBookings, 0);
          assert.equal(complete.totalItems, 0);
          assert.deepEqual(complete.bookings, []);
          assert.deepEqual(complete.days, []);
          assert.equal(
            complete.summary.bookings,
            1,
            'Historical bookings are retained independently of receivables',
          );
        },
      );
      await t.test(
        'owner/admin equality, booking gross and commission, and clean reconciliation',
        async () => {
          const f = await fixture();
          const a = await report(f);
          const o = await finance.ownerFinance(f.lodge.id, query(), f.owner);
          const compact = await finance.ownerSummary(f.lodge.id, f.owner);
          assert.equal(a.summary.payable, '900.00');
          assert.equal(a.summary.pending, '100.00');
          assert.equal(a.summary.deducted, '0.00');
          assert.equal(a.summary.payable, o.balance.ownerPayable);
          assert.equal(a.summary.payable, compact.balance.ownerPayable);
          assert.equal(a.items[0].gross, '1000.00');
          assert.equal(a.items[0].commission, '100.00');
          assert.equal(a.reconciliation.status, 'VERIFIED');
          assert.equal(a.items[0].entries.length, 2);
        },
      );
      await t.test(
        'duplicate payment callbacks journal only one capture and one commission',
        async () => {
          const f = await fixture();
          await db.paymentCollection.update({
            where: { id: f.collection.id },
            data: { status: 'PAID' },
          });
          await db.paymentCollection.update({
            where: { id: f.collection.id },
            data: { status: 'PAID' },
          });
          const a = await report(f);
          assert.equal(a.summary.payable, '900.00');
          assert.equal(a.items[0].entries.length, 2);
        },
      );
      await t.test(
        'duplicate settlement retry, per-booking allocation, pending and deducted totals',
        async () => {
          const f = await fixture();
          const dto = manualSettlement(f.account.revision, {
            amount: 400,
            reference: 'test-transfer',
          });
          await finance.createRevenueSettlement(f.lodge.id, dto, f.admin.id);
          await finance.createRevenueSettlement(f.lodge.id, dto, f.admin.id);
          const a = await report(f);
          assert.equal(a.summary.payable, '500.00');
          assert.equal(a.summary.pending, '0.00');
          assert.equal(a.summary.deducted, '100.00');
          assert.equal(a.summary.settled, '400.00');
          assert.equal(a.items[0].settlementReferences.length, 1);
          const detail = await finance.revenueSettlementDetail(
            f.lodge.id,
            a.items[0].settlementReferences[0].id,
            query(),
            f.owner,
          );
          assert.equal(detail.amount, '400.00');
          assert.equal(detail.bookings[0].bookingId, f.booking.id);
          assert.equal(a.reconciliation.status, 'VERIFIED');
          await assert.rejects(
            () => finance.createRevenueSettlement(f.lodge.id, { ...dto, amount: 401 }, f.admin.id),
            /different details/,
          );
          await assert.rejects(
            () =>
              finance.createRevenueSettlement(
                f.lodge.id,
                manualSettlement(f.account.revision, { amount: 501 }),
                f.admin.id,
              ),
            /exceeds/,
          );
        },
      );
      await t.test('partial refund retains original capture and is idempotent', async () => {
        const f = await fixture();
        const r = await db.bookingRefund.create({
          data: {
            bookingId: f.booking.id,
            collectionId: f.collection.id,
            reference: randomUUID(),
            amount: 20000,
            status: 'PROCESSED',
            reason: 'test',
            processedAt: new Date(),
          },
        });
        await db.bookingRefund.update({ where: { id: r.id }, data: { status: 'PROCESSED' } });
        const a = await report(f);
        assert.equal(a.summary.refunds, '200.00');
        assert.equal(a.summary.payable, '700.00');
        assert.equal(a.items[0].entries.filter((e) => e.kind === 'REFUND').length, 1);
        assert.ok(a.items[0].entries.find((e) => e.kind === 'REFUND').originalEntryId);
      });
      await t.test(
        'cancellation before settlement reverses commission and holds unrefunded funds',
        async () => {
          const f = await fixture();
          await db.booking.update({ where: { id: f.booking.id }, data: { status: 'CANCELLED' } });
          const a = await report(f);
          assert.equal(a.summary.payable, '0.00');
          assert.equal(a.summary.pending, '0.00');
          assert.equal(a.summary.commission, '0.00');
          assert.equal(a.items[0].reversals, '100.00');
        },
      );
      await t.test(
        'full refund after settlement preserves payout and exposes recovery',
        async () => {
          const f = await fixture();
          await finance.createRevenueSettlement(
            f.lodge.id,
            manualSettlement(f.account.revision, { amount: 900 }),
            f.admin.id,
          );
          await db.booking.update({ where: { id: f.booking.id }, data: { status: 'CANCELLED' } });
          await db.bookingRefund.create({
            data: {
              bookingId: f.booking.id,
              collectionId: f.collection.id,
              reference: randomUUID(),
              amount: 100000,
              status: 'PROCESSED',
              reason: 'test',
            },
          });
          await db.paymentCollection.update({
            where: { id: f.collection.id },
            data: { status: 'REFUNDED' },
          });
          const a = await report(f);
          assert.equal(a.summary.payable, '-900.00');
          assert.equal(a.summary.recovery, '900.00');
          assert.equal(a.summary.refunds, '1000.00');
          assert.ok(a.reconciliation.issues.some((i) => i.code === 'RECOVERY_REQUIRED'));
          await assert.rejects(
            () =>
              finance.createRevenueSettlement(
                f.lodge.id,
                manualSettlement(f.account.revision),
                f.admin.id,
              ),
            /review/,
          );
        },
      );
      await t.test('ownership enforced before querying another lodge', async () => {
        const f = await fixture(),
          other = await fixture();
        await assert.rejects(
          () => finance.ownerFinance(other.lodge.id, query(), f.owner),
          /assigned lodges/,
        );
        await assert.rejects(
          () => rooms.protectedBookings(other.lodge.id, '2099-01-01', '2099-01-03', f.owner),
          /assigned lodges/,
        );
      });
      await t.test('historical rule and immutable entries cannot be overwritten', async () => {
        const f = await fixture();
        await db.$executeRaw`UPDATE lodge_commission_settings SET commission_rate_percent=20 WHERE lodge_id=${f.lodge.id}::uuid`;
        const a = await report(f);
        assert.equal(a.items[0].commission, '100.00');
        assert.equal(a.items[0].commissionRate, '10.00');
        await assert.rejects(
          () =>
            pg.query(
              'UPDATE lodge_financial_entries SET amount_paise=1 WHERE booking_id=$1::uuid',
              [f.booking.id],
            ),
          /immutable/,
        );
        await assert.rejects(
          () =>
            pg.query(
              'UPDATE lodge_commission_ledger SET commission_amount=1 WHERE booking_id=$1::uuid',
              [f.booking.id],
            ),
          /snapshots/,
        );
      });
      await t.test(
        'confirmed reservations have read-only identity and block inventory changes',
        async () => {
          const f = await fixture();
          const bookings = await rooms.protectedBookings(
            f.lodge.id,
            '2099-01-01',
            '2099-01-03',
            f.owner,
          );
          assert.equal(bookings[0].id, f.booking.id);
          assert.equal(bookings[0].source, 'TULJAI_STAYS');
          assert.equal(bookings[0].readOnly, true);
          await assert.rejects(
            () => rooms.updateRoomStatus(f.room.id, { status: 'BLOCKED' }, f.owner),
            /committed/,
          );
          await assert.rejects(
            () => rooms.updateRoom(f.room.id, { isActive: false }, f.owner),
            /committed/,
          );
          await assert.rejects(
            () => rooms.updateRoomType(f.type.id, { totalRooms: 0 }, f.owner),
            /committed/,
          );
          await assert.rejects(() => rooms.deleteManualBooking(f.booking.id, f.owner), /not found/);
          const saved = await db.booking.findUnique({ where: { id: f.booking.id } });
          assert.equal(saved.status, 'ACCEPTED');
          assert.equal(saved.roomId, f.room.id);
        },
      );
      await t.test('linked adjustments are idempotent, scoped, audited and immutable', async () => {
        const f = await fixture(),
          other = await fixture();
        const a = await report(f);
        const dto = {
          originalEntryId: a.items[0].entries[0].id,
          idempotencyKey: randomUUID(),
          direction: 'DEBIT',
          amountPaise: 1234,
          reason: 'Verified support adjustment',
          reference: 'support-test',
        };
        const first = await finance.createAdjustment(f.booking.id, dto, f.admin);
        const repeat = await finance.createAdjustment(f.booking.id, dto, f.admin);
        assert.equal(first.id, repeat.id);
        assert.equal((await report(f)).summary.payable, '887.66');
        assert.equal((await report(f)).summary.adjustments, '12.34');
        await assert.rejects(
          () =>
            finance.createAdjustment(
              f.booking.id,
              { ...dto, idempotencyKey: randomUUID() },
              f.owner,
            ),
          /Administrator/,
        );
        await assert.rejects(
          () =>
            finance.createAdjustment(
              other.booking.id,
              { ...dto, idempotencyKey: randomUUID() },
              other.admin,
            ),
          /does not belong/,
        );
        await assert.rejects(
          () => pg.query('DELETE FROM lodge_financial_adjustments WHERE id=$1::uuid', [first.id]),
          /immutable/,
        );
        const count = await db.auditLog.count({
          where: { entityId: first.id, action: 'LODGE_FINANCIAL_ADJUSTMENT_CREATED' },
        });
        assert.equal(count, 1);
      });
      await t.test('duplicate commission receipts cannot be collected twice', async () => {
        const f = await fixture();
        const dto = {
          amount: 50,
          paymentMethod: 'BANK_TRANSFER',
          reference: 'commission-test',
          notes: 'Verified synthetic commission receipt',
          idempotencyKey: randomUUID(),
        };
        await finance.createSettlement(f.lodge.id, dto, f.admin.id);
        await finance.createSettlement(f.lodge.id, dto, f.admin.id);
        const a = await report(f);
        assert.equal(a.summary.pending, '50.00');
        assert.equal(a.summary.deducted, '50.00');
        assert.equal(a.summary.payable, '950.00');
      });
      await t.test('raw inventory writes cannot block or overwrite a confirmed room', async () => {
        const f = await fixture();
        await assert.rejects(
          () => pg.query('UPDATE rooms SET is_active=false WHERE id=$1::uuid', [f.room.id]),
          /committed/,
        );
        await assert.rejects(
          () =>
            pg.query(
              "INSERT INTO room_availability(id,room_id,date,status,updated_at) VALUES(gen_random_uuid(),$1::uuid,'2099-01-01','RESERVED',CURRENT_TIMESTAMP)",
              [f.room.id],
            ),
          /committed/,
        );
      });
      await t.test(
        'missing source entries and mismatched source amounts are flagged without rewriting history',
        async () => {
          const f = await fixture();
          await db.paymentCollection.update({
            where: { id: f.collection.id },
            data: { amount: '900.00' },
          });
          const a = await report(f);
          assert.equal(a.items[0].gross, '1000.00');
          assert.ok(a.reconciliation.issues.some((i) => i.code === 'PAYMENT_SOURCE_DRIFT'));
        },
      );
      await t.test(
        'legacy settlements retain real cash totals and require allocation review',
        async () => {
          const f = await fixture();
          await db.$executeRaw`INSERT INTO lodge_revenue_settlements(lodge_id,amount,idempotency_key,payment_method) VALUES(${f.lodge.id}::uuid,200,${randomUUID()}::uuid,'BANK_TRANSFER')`;
          const a = await report(f);
          assert.equal(a.summary.payable, '700.00');
          assert.equal(a.summary.settled, '200.00');
          assert.ok(
            a.reconciliation.issues.some((i) => i.code === 'UNALLOCATED_LEGACY_SETTLEMENT'),
          );
        },
      );
      await t.test(
        'confirmed test Trash excludes its money, preserves other bookings and restores safely',
        async () => {
          const f = await fixture();
          await db.$executeRaw`UPDATE lodge_commission_ledger SET status='VOIDED',voided_at=CURRENT_TIMESTAMP WHERE booking_id=${f.booking.id}::uuid`;
          const { id: ignored, ...copy } = f.booking;
          assert.ok(ignored);
          const real = await db.booking.create({
            data: {
              ...copy,
              id: randomUUID(),
              bookingCode: randomUUID(),
              totalAmount: '500.00',
              checkInDate: new Date('2099-02-01'),
              checkOutDate: new Date('2099-02-03'),
            },
          });
          await db.paymentCollection.create({
            data: {
              bookingId: real.id,
              amount: '500.00',
              method: 'ONLINE',
              status: 'PAID',
              paidAt: new Date(),
            },
          });
          const [payout] =
            await db.$queryRaw`INSERT INTO lodge_revenue_settlements(lodge_id,amount,idempotency_key,payment_method,reference) VALUES(${f.lodge.id}::uuid,200,${randomUUID()}::uuid,'BANK_TRANSFER','synthetic-test-payout') RETURNING id`;
          await pg.query(
            "SELECT set_config('tuljai.trash_lodge_id',$1,false),set_config('tuljai.trash_booking_ids',$2,false),set_config('tuljai.trash_payout_ids',$3,false)",
            [f.lodge.id, JSON.stringify([f.booking.id]), JSON.stringify([payout.id])],
          );
          const archive = readFileSync(
            new URL('./archive-confirmed-test-finance.sql', import.meta.url),
            'utf8',
          );
          await pg.exec(archive);
          await pg.exec(archive);
          const a = await report(f);
          assert.equal(a.summary.payable, '450.00');
          assert.equal(a.summary.receivableBookings, 1);
          assert.equal(a.reconciliation.status, 'VERIFIED');
          assert.equal(a.items[0].bookingId, real.id);
          assert.equal(await db.paymentCollection.count({ where: { bookingId: f.booking.id } }), 1);
          assert((await db.booking.findUniqueOrThrow({ where: { id: f.booking.id } })).deletedAt);
          await finance.createRevenueSettlement(
            f.lodge.id,
            manualSettlement(f.account.revision, {
              amount: 100,
              reference: 'synthetic-active-payout',
            }),
            f.admin.id,
          );
          assert.equal((await report(f)).summary.payable, '350.00');
          const trash = new FinanceTrashService(db, access, { publishToLodge() {} });
          const q = Object.assign(new FinancialQueryDto(), { lodgeId: f.lodge.id });
          assert.equal((await trash.list(f.admin, q)).totalItems, 2);
          await assert.rejects(trash.list(f.owner, q), /Administrator/);
          const [bookingTrash] =
            await db.$queryRaw`SELECT id FROM finance_trash WHERE booking_id=${f.booking.id}::uuid`;
          await assert.rejects(trash.restore(bookingTrash.id, f.owner), /Administrator/);
          await trash.restore(bookingTrash.id, f.admin);
          await trash.restore(bookingTrash.id, f.admin);
          assert.equal((await report(f)).summary.payable, '1350.00');
          const [payoutTrash] =
            await db.$queryRaw`SELECT id FROM finance_trash WHERE revenue_settlement_id=${payout.id}::uuid`;
          await trash.restore(payoutTrash.id, f.admin);
          assert.equal((await report(f)).summary.payable, '1150.00');
          assert.equal((await trash.list(f.admin, q)).totalItems, 0);
          assert.equal(
            await db.auditLog.count({
              where: { action: 'TEST_FINANCE_RESTORED', entityId: bookingTrash.id },
            }),
            1,
          );
        },
      );
      await t.test(
        'booking-period filtering uses IST and summaries include every page',
        async () => {
          const f = await fixture();
          await db.booking.update({
            where: { id: f.booking.id },
            data: { createdAt: new Date('2026-12-18T20:00:00Z') },
          });
          const q = {
            ...query(),
            lodgeId: f.lodge.id,
            startDate: '2026-12-19',
            endDate: '2026-12-19',
            limit: 1,
          };
          const a = await finance.financialPage(q, f.admin);
          const o = await finance.ownerFinance(f.lodge.id, q, f.owner);
          assert.equal(a.summary.payable, '900.00');
          assert.equal(a.summary.payable, o.balance.ownerPayable);
          assert.equal(new Date(a.items[0].createdAt).toISOString(), '2026-12-18T20:00:00.000Z');
          const empty = await finance.financialPage(
            { ...q, endDate: '2026-12-18', startDate: '2026-12-18' },
            f.admin,
          );
          assert.equal(empty.totalItems, 0);
        },
      );
      await t.test('pagination never truncates authoritative totals', async () => {
        const f = await fixture();
        const { id: ignored, ...copy } = f.booking;
        assert.ok(ignored);
        const second = await db.booking.create({
          data: {
            ...copy,
            id: randomUUID(),
            bookingCode: randomUUID(),
            totalAmount: '2000.00',
            checkInDate: new Date('2099-01-04'),
            checkOutDate: new Date('2099-01-06'),
          },
        });
        await db.paymentCollection.create({
          data: {
            bookingId: second.id,
            method: 'ONLINE',
            provider: 'RAZORPAY',
            amount: '2000.00',
            status: 'PAID',
            providerPaymentId: `pay_${randomUUID()}`,
            paidAt: new Date(),
          },
        });
        const a = await finance.financialPage(
          { ...query(), lodgeId: f.lodge.id, limit: 1 },
          f.admin,
        );
        const b = await finance.financialPage(
          { ...query(), lodgeId: f.lodge.id, limit: 1, page: 2 },
          f.admin,
        );
        assert.equal(a.items.length, 1);
        assert.equal(a.totalItems, 2);
        assert.equal(a.summary.payable, '2700.00');
        assert.equal(a.summary.payable, b.summary.payable);
        assert.notEqual(a.items[0].bookingId, b.items[0].bookingId);
      });
      await t.test('lodge cash collections do not become platform-to-lodge payable', async () => {
        const f = await fixture({ method: 'PAY_AT_LODGE' });
        const a = await report(f);
        assert.equal(a.summary.payable, '0.00');
        assert.equal(a.summary.offlineReceived, '1000.00');
        assert.equal(a.summary.pending, '100.00');
        assert.equal(a.items[0].received, '1000.00');
        assert.equal(a.reconciliation.status, 'VERIFIED');
      });
      await t.test('reversed commission receipts become a traceable lodge credit', async () => {
        const f = await fixture({ method: 'PAY_AT_LODGE' });
        await finance.createSettlement(
          f.lodge.id,
          {
            amount: 100,
            paymentMethod: 'BANK_TRANSFER',
            idempotencyKey: randomUUID(),
            reference: 'TEST-CREDIT-RECEIPT',
            notes: 'Verified synthetic receipt',
          },
          f.admin.id,
        );
        await db.booking.update({ where: { id: f.booking.id }, data: { status: 'CANCELLED' } });
        const a = await report(f);
        assert.equal(a.summary.pending, '0.00');
        assert.equal(a.summary.payable, '100.00');
        assert.equal(a.items[0].reversals, '100.00');
      });
      await t.test(
        'adjustments cannot exceed their original transaction even with new idempotency keys',
        async () => {
          const f = await fixture();
          const a = await report(f);
          const original = a.items[0].entries.find((e) => e.kind === 'COMMISSION');
          const dto = {
            originalEntryId: original.id,
            direction: 'DEBIT',
            amountPaise: 7500,
            reason: 'Verified original charge adjustment',
            reference: 'adjustment-cap',
            idempotencyKey: randomUUID(),
          };
          await finance.createAdjustment(f.booking.id, dto, f.admin);
          await assert.rejects(
            () =>
              finance.createAdjustment(
                f.booking.id,
                { ...dto, idempotencyKey: randomUUID() },
                f.admin,
              ),
            /exceeds/,
          );
        },
      );
      await t.test(
        'database row security denies direct client access to financial and booking records',
        async () => {
          await pg.exec(
            'CREATE ROLE finance_untrusted_test; GRANT USAGE ON SCHEMA public TO finance_untrusted_test; GRANT SELECT ON ALL TABLES IN SCHEMA public TO finance_untrusted_test; SET ROLE finance_untrusted_test',
          );
          try {
            assert.equal(
              (await pg.query('SELECT COUNT(*)::int AS total FROM lodge_financial_entries')).rows[0]
                .total,
              0,
            );
            assert.equal(
              (await pg.query('SELECT COUNT(*)::int AS total FROM bookings')).rows[0].total,
              0,
            );
            assert.equal(
              (await pg.query('SELECT COUNT(*)::int AS total FROM lodge_booking_financials'))
                .rows[0].total,
              0,
            );
          } finally {
            await pg.exec('RESET ROLE');
          }
        },
      );
    } finally {
      if (db) await db.$disconnect();
      await server.stop();
      await pg.close();
    }
  },
);
