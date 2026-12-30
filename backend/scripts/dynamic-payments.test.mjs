import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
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
const { plainToInstance } = require('class-transformer');
const { validate } = require('class-validator');
const { Client } = require('pg');

const {
  BookingAvailabilityService,
} = require('../src/modules/bookings/booking-availability.service.ts');
const { BookingLocksService } = require('../src/modules/bookings/booking-locks.service.ts');
const { BookingsService } = require('../src/modules/bookings/bookings.service.ts');
const { LodgeAccessService } = require('../src/modules/lodges/lodge-access.service.ts');
const { PaymentsService } = require('../src/modules/payments/payments.service.ts');
const { RefundsService } = require('../src/modules/payments/refunds.service.ts');
const { UpdatePaymentConfigurationDto } = require('../src/modules/settings/dto/settings.dto.ts');
const { snapshotPayment } = require('../src/modules/settings/payment-configuration.ts');
const { SettingsService } = require('../src/modules/settings/settings.service.ts');
const { AuditLogService } = require('../src/shared/audit/audit-log.service.ts');

test('payment settings and collection routes keep authentication and unique route ownership', async () => {
  const { SettingsController } = require('../src/modules/settings/settings.controller.ts');
  const { BookingsController } = require('../src/modules/bookings/bookings.controller.ts');
  const { PaymentsController } = require('../src/modules/payments/payments.controller.ts');
  const {
    LodgeCommissionFinanceController,
  } = require('../src/modules/lodges/commission-finance.controller.ts');
  const { OwnerFinanceController } = require('../src/modules/lodges/owner-finance.controller.ts');
  const routes = new Set();
  for (const controller of [
    SettingsController,
    BookingsController,
    PaymentsController,
    LodgeCommissionFinanceController,
    OwnerFinanceController,
  ]) {
    const prefix = Reflect.getMetadata('path', controller) ?? '';
    for (const name of Object.getOwnPropertyNames(controller.prototype)) {
      if (name === 'constructor') continue;
      const handler = controller.prototype[name];
      const path = Reflect.getMetadata('path', handler);
      if (path === undefined) continue;
      const key = `${Reflect.getMetadata('method', handler)}:${prefix}/${path}`.replaceAll(
        '//',
        '/',
      );
      assert.equal(routes.has(key), false, `Duplicate route ${key}`);
      routes.add(key);
    }
  }
  for (const [controller, method] of [
    [SettingsController, 'updatePaymentConfiguration'],
    [SettingsController, 'paymentConfigurationHistory'],
    [BookingsController, 'collectPayAtLodge'],
  ]) {
    assert.ok(Reflect.getMetadata('__guards__', controller.prototype[method]).length >= 2);
  }
  assert.deepEqual(
    Reflect.getMetadata('roles', SettingsController.prototype.updatePaymentConfiguration),
    ['ADMIN', 'FINANCE_ADMIN'],
  );
  const { Reflector } = require('@nestjs/core');
  const { RolesGuard } = require('../src/modules/auth/guards/roles.guard.ts');
  const guard = new RolesGuard(new Reflector(), { $queryRaw: async () => [] });
  for (const [role, allowed] of [
    ['ADMIN', true],
    ['SUPER_ADMIN', true],
    ['FINANCE_ADMIN', true],
    ['OWNER', false],
    ['PILGRIM', false],
    ['STAFF', false],
    ['ANALYST', false],
  ]) {
    const context = {
      getHandler: () => SettingsController.prototype.updatePaymentConfiguration,
      getClass: () => SettingsController,
      switchToHttp: () => ({ getRequest: () => ({ user: { id: 'actor', roles: [role] } }) }),
    };
    assert.equal(
      await guard.canActivate(context),
      allowed,
      `Payment configuration access for ${role}`,
    );
  }
});

test(
  'dynamic payment configuration and booking lifecycle on isolated PostgreSQL',
  { timeout: 180000 },
  async (t) => {
    const local = process.env.CHECKOUT_TEST_DATABASE_URL
      ? new URL(process.env.CHECKOUT_TEST_DATABASE_URL)
      : null;
    if (local) {
      assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(local.hostname));
      assert.match(local.pathname, /^\/tuljai_test_[a-zA-Z0-9_]+$/);
    }
    const connection = local ? new Client({ connectionString: local.href }) : null;
    await connection?.connect();
    const pg = connection ? null : await PGlite.create();
    const server = pg
      ? new PGLiteSocketServer({
          db: pg,
          host: '127.0.0.1',
          port: 0,
          maxConnections: 1,
        })
      : null;
    const execute = (sql) => (connection ? connection.query(sql) : pg.exec(sql));
    let db;
    try {
      if (connection) {
        const {
          rows: [tables],
        } = await connection.query(
          "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='public'",
        );
        assert.equal(tables.n, 0, 'Use a new, empty test database');
      }
      const root = new URL('../prisma/migrations/', import.meta.url);
      for (const entry of readdirSync(root, { withFileTypes: true })
        .filter((dir) => dir.isDirectory())
        .sort((a, b) => a.name.localeCompare(b.name))) {
        // Historical migrations share these fixture prerequisites with finance-ledger.test.mjs.
        if (entry.name === '20260821123000_add_review_owner_responses') continue;
        if (entry.name === '20260819090000_sync_online_payment_setting')
          await execute(
            "INSERT INTO system_settings(id,key,value,updated_at) VALUES(gen_random_uuid(),'enable_online_payments','false'::jsonb,CURRENT_TIMESTAMP)",
          );
        await execute(readFileSync(new URL(`${entry.name}/migration.sql`, root), 'utf8'));
      }
      await server?.start();
      db = new PrismaClient({
        adapter: new PrismaPg({
          connectionString:
            local?.href ?? `postgresql://postgres:postgres@${server.getServerConn()}/postgres`,
          max: local ? 4 : 1,
        }),
      });
      const audit = new AuditLogService(db);
      const access = new LodgeAccessService(db);
      const availability = new BookingAvailabilityService(db);
      const config = { get: (_key, fallback) => fallback };
      const events = new Proxy({}, { get: () => async () => undefined });
      const settings = new SettingsService(audit, db, {});
      const bookings = new BookingsService(
        audit,
        availability,
        {},
        config,
        { assertOwnedUpload: async () => undefined },
        access,
        events,
        db,
      );
      const locks = new BookingLocksService(availability, config, db);
      const { accounts, finance } = settlementServices(db, access, audit);
      const adminRow = await db.user.create({ data: {} });
      const admin = { id: adminRow.id, roles: ['ADMIN'], isActive: true, phoneNumber: null };
      const orders = new Map();
      const captured = new Map();
      let gatewayCreates = 0;
      let rejectOrder = false;
      const {
        RazorpayOrderRejectedException,
      } = require('../src/modules/payments/providers/razorpay.provider.ts');
      const provider = {
        async createPayment(input) {
          if (rejectOrder) throw new RazorpayOrderRejectedException('Gateway rejected this order');
          gatewayCreates++;
          const order = { orderId: `order_${randomUUID()}`, amount: input.amount, currency: 'INR' };
          orders.set(order.orderId, order);
          return order;
        },
        verifyPayment: async () => ({ verified: true }),
        verifyWebhook: () => true,
        getPayment: async (id) =>
          [...captured.values()].flat().find((payment) => payment.id === id),
        getOrderPayments: async (id) => captured.get(id) ?? [],
        getOrder: async (id) => ({
          id,
          ...orders.get(id),
          amount_paid: captured.get(id)?.some((p) => p.captured) ? orders.get(id).amount : 0,
          attempts: captured.get(id)?.length ?? 0,
          status: captured.get(id)?.some((p) => p.captured) ? 'paid' : 'created',
        }),
      };
      const refunds = new RefundsService(db, provider, {}, {});
      const payments = new PaymentsService(locks, bookings, db, provider, {}, events, refunds);
      async function configure(patch) {
        const current = await settings.paymentConfiguration();
        return settings.updatePaymentConfiguration(
          { ...current, ...patch, changeDescription: 'Integration configuration update' },
          admin.id,
        );
      }
      async function fixture(amount = 3000) {
        const pilgrim = await db.user.create({ data: {} });
        const owner = await db.user.create({ data: { roles: ['OWNER'] } });
        const city = await db.city.create({
          data: { name: 'Payment test', slug: randomUUID(), state: 'MH', country: 'IN' },
        });
        const lodge = await db.lodge.create({
          data: {
            name: 'Payment test lodge',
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
            userId: owner.id,
            lodgeId: lodge.id,
            ownerName: 'Collection owner',
            ownerPhone: '+919999999999',
          },
        });
        const type = await db.roomType.create({
          data: {
            lodgeId: lodge.id,
            name: 'Room',
            slug: randomUUID(),
            basePrice: amount,
            capacityAdults: 2,
            capacityChildren: 0,
            totalRooms: 1,
          },
        });
        await db.room.create({ data: { lodgeId: lodge.id, roomTypeId: type.id, roomNumber: '1' } });
        await db.$executeRaw`INSERT INTO lodge_commission_settings(lodge_id,commission_enabled,commission_rate_percent,effective_from) VALUES(${lodge.id}::uuid,true,10,CURRENT_TIMESTAMP-interval '1 day')`;
        return {
          user: { id: pilgrim.id, roles: ['PILGRIM'], isActive: true, phoneNumber: null },
          owner: { id: owner.id, roles: ['OWNER'], isActive: true, phoneNumber: null },
          lodge,
          stay: {
            lodgeId: lodge.id,
            roomTypeId: type.id,
            checkInDate: '2099-01-01',
            checkOutDate: '2099-01-02',
          },
        };
      }
      function details(hold, mode = 'PARTIAL') {
        return {
          lockCode: hold.lockCode,
          paymentMethod: mode,
          checkoutDateFlexible: false,
          guestName: 'Test pilgrim',
          guestPhone: '+919999999999',
          guestIdProofMimeType: 'image/jpeg',
          guestIdProofOriginalName: 'id.jpg',
          guestIdProofSizeBytes: 10,
          guestIdProofStoragePath: 'test-owned-upload',
          numberOfAdults: 1,
          numberOfChildren: 0,
          paymentPolicyVersion: hold.paymentSnapshot?.configuration.paymentPolicyVersion,
        };
      }
      function capture(hold) {
        const payment = {
          id: `pay_${randomUUID()}`,
          order_id: hold.orderId,
          amount: hold.amount,
          currency: 'INR',
          status: 'captured',
          captured: true,
        };
        captured.set(hold.orderId, [payment]);
        return {
          orderId: hold.orderId,
          paymentId: payment.id,
          signature: 'test-provider-signature',
        };
      }
      async function confirmedPartial() {
        await configure({
          fullOnlineEnabled: false,
          partialBookingEnabled: true,
          payAtLodgeEnabled: false,
          partialBookingAdvanceAmount: 500,
        });
        const f = await fixture();
        const hold = await payments.createPrepaidHold(
          { ...f.stay, paymentMethod: 'PARTIAL' },
          f.user,
        );
        const dto = details(hold);
        await payments.preparePrepaidIntent(dto, f.user);
        const payment = capture(hold);
        const booking = await payments.confirmPrepaidBooking(dto, f.user, payment);
        return { ...f, hold, dto, payment, booking };
      }

      await t.test(
        'all eight independent toggle combinations enforce server admission',
        async () => {
          for (let mask = 0; mask < 8; mask++) {
            const cfg = await configure({
              fullOnlineEnabled: Boolean(mask & 1),
              payAtLodgeEnabled: Boolean(mask & 2),
              partialBookingEnabled: Boolean(mask & 4),
            });
            for (const [mode, bit] of [
              ['ONLINE', 1],
              ['PAY_AT_LODGE', 2],
              ['PARTIAL', 4],
            ]) {
              if (mask & bit) assert.equal(snapshotPayment(cfg, mode, 3000).mode, mode);
              else assert.throws(() => snapshotPayment(cfg, mode, 3000), /unavailable/);
            }
          }
        },
      );
      await t.test(
        'invalid advances, policy disable and stale admin versions are rejected',
        async () => {
          const current = await settings.paymentConfiguration();
          for (const amount of [0, -1, 0.001, Number.NaN, 100000000]) {
            const dto = plainToInstance(UpdatePaymentConfigurationDto, {
              ...current,
              partialBookingAdvanceAmount: amount,
              changeDescription: 'Invalid test',
            });
            assert.ok((await validate(dto)).length);
          }
          assert.ok(
            (
              await validate(
                plainToInstance(UpdatePaymentConfigurationDto, {
                  ...current,
                  partialBookingNonRefundable: false,
                  changeDescription: 'Policy test',
                }),
              )
            ).length,
          );
          assert.throws(() => snapshotPayment(current, 'PARTIAL', 500), /less than/);
          assert.throws(() => snapshotPayment(current, 'PARTIAL', 400), /less than/);
          await configure({ partialBookingAdvanceAmount: 700 });
          await assert.rejects(
            settings.updatePaymentConfiguration(
              { ...current, changeDescription: 'Stale test' },
              admin.id,
            ),
            /changed/,
          );
        },
      );
      await t.test(
        'only full-online mode confirms the complete charge and survives later disable',
        async () => {
          await configure({
            fullOnlineEnabled: true,
            payAtLodgeEnabled: false,
            partialBookingEnabled: false,
          });
          const f = await fixture();
          const hold = await payments.createPrepaidHold(
            { ...f.stay, paymentMethod: 'ONLINE' },
            f.user,
          );
          assert.equal(hold.amount, 300000);
          const dto = details(hold, 'ONLINE');
          await payments.preparePrepaidIntent(dto, f.user);
          const payment = capture(hold);
          await configure({ fullOnlineEnabled: false });
          const booking = await payments.confirmPrepaidBooking(dto, f.user, payment);
          assert.equal(booking.paymentStatus, 'FULLY_PAID');
          assert.equal(Number(booking.balanceAmount), 0);
          assert.equal(booking.paymentSnapshot.mode, 'ONLINE');
          assert.equal((await payments.confirmPrepaidBooking(dto, f.user, payment)).id, booking.id);
        },
      );

      await t.test(
        'only pay-at-lodge mode retains owner approval and its original obligations',
        async () => {
          await configure({
            fullOnlineEnabled: false,
            payAtLodgeEnabled: true,
            partialBookingEnabled: false,
          });
          const f = await fixture();
          const lock = await locks.createLock(f.stay, f.user);
          const booking = await bookings.createBooking(details(lock, 'PAY_AT_LODGE'), f.user);
          assert.equal(booking.status, 'PENDING_OWNER_APPROVAL');
          assert.equal(booking.paymentStatus, 'PAY_AT_LODGE');
          assert.equal(Number(booking.balanceAmount), 3000);
          await configure({ payAtLodgeEnabled: false });
          const existing = await bookings.getBookingById(booking.id, f.user);
          assert.equal(existing.paymentSnapshot.configuration.payAtLodgeEnabled, true);
          assert.equal(Number(existing.totalAmount), 3000);
        },
      );

      await t.test('disabled modes are rejected by prepaid and booking creation APIs', async () => {
        await configure({
          fullOnlineEnabled: false,
          payAtLodgeEnabled: false,
          partialBookingEnabled: false,
        });
        const f = await fixture();
        for (const paymentMethod of ['ONLINE', 'PARTIAL'])
          await assert.rejects(
            payments.createPrepaidHold({ ...f.stay, paymentMethod }, f.user),
            /unavailable/,
          );
        const lock = await locks.createLock(f.stay, f.user);
        await assert.rejects(
          bookings.createBooking(details(lock, 'PAY_AT_LODGE'), f.user),
          /unavailable/,
        );
        await assert.rejects(bookings.createBooking(details(lock), f.user), /verified prepaid/);
      });
      await t.test(
        'partial checkout needs only a matching policy version and preserves the original price during recovery',
        async () => {
          await configure({
            fullOnlineEnabled: false,
            payAtLodgeEnabled: true,
            partialBookingEnabled: true,
            partialBookingAdvanceAmount: 500,
          });
          const f = await fixture();
          const key = randomUUID();
          const beforeCreates = gatewayCreates;
          const hold = await payments.createPrepaidHold(
            { ...f.stay, paymentMethod: 'PARTIAL' },
            f.user,
            key,
          );
          assert.equal(hold.amount, 50000);
          assert.equal(hold.paymentSnapshot.totalAmount, 3000);
          assert.equal(
            (await payments.createPrepaidHold({ ...f.stay, paymentMethod: 'PARTIAL' }, f.user, key))
              .orderId,
            hold.orderId,
          );
          assert.equal(gatewayCreates, beforeCreates + 1);
          const dto = details(hold);
          await assert.rejects(
            payments.preparePrepaidIntent({ ...dto, partialPolicyAccepted: false }, f.user),
            /Payment terms/,
          );
          await assert.rejects(
            payments.preparePrepaidIntent({ ...dto, paymentPolicyVersion: undefined }, f.user),
            /Payment terms/,
          );
          await assert.rejects(
            payments.preparePrepaidIntent({ ...dto, paymentPolicyVersion: 999 }, f.user),
            /Payment terms/,
          );
          await payments.preparePrepaidIntent(dto, f.user);
          const frozen = await db.bookingLock.findUniqueOrThrow({
            where: { lockCode: hold.lockCode },
          });
          const intent = await db.paymentIntent.findUniqueOrThrow({
            where: { providerOrderId: hold.orderId },
          });
          assert.equal(intent.paymentSnapshot.policyAcceptedBy, undefined);
          assert.equal(intent.paymentSnapshot.policyAcceptedAt, undefined);
          await configure({
            partialBookingAdvanceAmount: 700,
            partialBookingEnabled: false,
            paymentPolicyText:
              'Updated mandatory non-refundable advance disclosure for future bookings only.',
          });
          capture(hold);
          // Recover after an app closes, with no client confirmation callback.
          await payments.reconcileOrder(hold.orderId);
          const status = await payments.paymentStatus(hold.orderId, f.user);
          assert.equal(status.status, 'CONFIRMED');
          const booking = await db.booking.findUniqueOrThrow({ where: { id: status.bookingId } });
          assert.equal(booking.paymentStatus, 'ADVANCE_PAID');
          assert.equal(booking.paymentSnapshot.policyAcceptedAt, undefined);
          assert.equal(booking.paymentSnapshot.policyAcceptedBy, undefined);
          assert.equal(booking.paymentSnapshot.policySource, 'TERMS_AND_CONDITIONS');
          assert.equal(booking.advanceAmount.toString(), '500');
          assert.equal(booking.balanceAmount.toString(), '2500');
          assert.equal(booking.totalAmount.toString(), '3000');
          assert.equal(
            booking.paymentSnapshot.configuration.paymentPolicyVersion,
            dto.paymentPolicyVersion,
          );
          await payments.reconcileOrder(hold.orderId);
          assert.equal(await db.booking.count({ where: { sourceLockId: frozen.id } }), 1);
          assert.equal(
            await db.paymentCollection.count({
              where: { bookingId: booking.id, method: 'ONLINE' },
            }),
            1,
          );
          const ledger =
            await db.$queryRaw`SELECT base_amount::text,commission_amount::text FROM lodge_commission_ledger WHERE booking_id=${booking.id}::uuid`;
          assert.equal(Number(ledger[0].base_amount), 3000);
          assert.equal(Number(ledger[0].commission_amount), 300);
          assert.equal(await db.bookingDeliveryJob.count({ where: { bookingId: booking.id } }), 2);
        },
      );
      await t.test(
        'voluntary cancellation retains advance and cancels unpaid balance without a refund',
        async () => {
          const f = await confirmedPartial();
          assert.equal((await bookings.cancellationPreview(f.booking.id, f.user)).amountPaise, 0);
          await bookings.cancelBooking(
            f.booking.id,
            { reason: 'Change of travel plans', confirmed: true },
            f.user,
          );
          const booking = await db.booking.findUniqueOrThrow({ where: { id: f.booking.id } });
          assert.equal(booking.status, 'CANCELLED');
          assert.equal(booking.balanceAmount.toString(), '0');
          assert.equal(booking.cancellationPolicy.nonRefundableAdvanceRetained, 50000);
          const refunds = await db.bookingRefund.findMany({ where: { bookingId: booking.id } });
          assert.equal(refunds.length, 1);
          assert.equal(refunds[0].status, 'NOT_REQUIRED');
          assert.equal(refunds[0].amount, 0);
          assert.equal(
            await db.refundNotificationOutbox.count({
              where: { bookingId: booking.id, refundId: { not: null } },
            }),
            0,
          );
          await assert.rejects(
            bookings.collectPayAtLodge(booking.id, '2500', f.owner),
            /checked-in/,
          );
          const monitor = await finance.paymentMonitoring(1, 100);
          const row = monitor.bookings.find((item) => item.id === booking.id);
          assert.equal(Number(row.remainingAtLodge), 0);
          assert.equal(Number(row.retainedAdvance), 500);
          assert.equal(Number(row.cancellationRevenue), 500);
          assert.equal(row.allocationStatus, null);
          assert.equal(Number(row.partialFinance.lodgeRevenueCollected), 0);
          const ledger =
            await db.$queryRaw`SELECT status FROM lodge_commission_ledger WHERE booking_id=${booking.id}::uuid`;
          assert.equal(ledger[0].status, 'VOIDED');
        },
      );
      await t.test(
        'older app orders still retain explicit checkbox evidence after capture',
        async () => {
          const f = await fixture();
          const hold = await payments.createPrepaidHold(
            { ...f.stay, paymentMethod: 'PARTIAL' },
            f.user,
          );
          const dto = { ...details(hold), partialPolicyAccepted: true };
          await payments.preparePrepaidIntent(dto, f.user);
          const result = await payments.confirmPrepaidBooking(dto, f.user, capture(hold));
          const booking = await db.booking.findUniqueOrThrow({ where: { id: result.id } });
          assert.equal(booking.paymentSnapshot.policyAcceptedBy, f.user.id);
          assert.ok(booking.paymentSnapshot.policyAcceptedAt);
        },
      );
      await t.test(
        'exceptional admin cancellation uses existing full-refund workflow',
        async () => {
          const f = await confirmedPartial();
          const {
            ADMIN_CANCELLATION_REASONS,
          } = require('../src/modules/payments/refund-policy.ts');
          await bookings.cancelBooking(
            f.booking.id,
            { reason: ADMIN_CANCELLATION_REASONS[0], confirmed: true },
            admin,
          );
          const refund = await db.bookingRefund.findFirstOrThrow({
            where: { bookingId: f.booking.id },
          });
          assert.equal(refund.status, 'PENDING');
          assert.equal(refund.amount, 50000);
        },
      );
      await t.test(
        'owner collection is authorized, exact and idempotent, and never creates another commission',
        async () => {
          const f = await confirmedPartial();
          await db.booking.update({
            where: { id: f.booking.id },
            data: { status: 'CHECKED_IN', checkedInAt: new Date() },
          });
          await assert.rejects(
            bookings.collectPayAtLodge(f.booking.id, '2500', { ...f.owner, id: admin.id }),
            /assigned/,
          );
          await assert.rejects(
            bookings.collectPayAtLodge(f.booking.id, '3000', f.owner),
            /Amount changed/,
          );
          await bookings.collectPayAtLodge(f.booking.id, '2500', f.owner);
          await bookings.collectPayAtLodge(f.booking.id, '2500', f.owner);
          const booking = await bookings.getOwnerBookingSummary(f.booking.id, f.owner);
          assert.equal(booking.paymentStatus, 'FULLY_PAID');
          assert.equal(Number(booking.balanceAmount), 0);
          assert.equal(Number(booking.advanceAmount), 500);
          assert.equal(Number(booking.totalAmount), 3000);
          assert.ok(booking.payAtLodgeCollectedAt);
          assert.equal(
            await db.paymentCollection.count({
              where: { bookingId: f.booking.id, method: 'PAY_AT_LODGE', status: 'PAID' },
            }),
            1,
          );
          const audit = await db.auditLog.findFirstOrThrow({
            where: { entityId: booking.id, action: 'PAY_AT_LODGE_COLLECTED' },
          });
          assert.equal(audit.actorUserId, f.owner.id);
          assert.equal(audit.metadata.amount, '2500.00');
          const ledger =
            await db.$queryRaw`SELECT COUNT(*)::int AS count FROM lodge_commission_ledger WHERE booking_id=${booking.id}::uuid`;
          assert.equal(ledger[0].count, 1);
          const report = await finance.paymentMonitoring(1, 100);
          const row = report.bookings.find((item) => item.id === booking.id);
          assert.equal(Number(row.onlineReceived), 500);
          assert.equal(Number(row.lodgeCollected), 2500);
          assert.equal(Number(row.remainingAtLodge), 0);
          assert.equal(row.collectionOwnerId, f.owner.id);
        },
      );
      await t.test(
        'failed payment and delayed success never create an unpaid or duplicate booking',
        async () => {
          await configure({ partialBookingEnabled: true });
          const f = await fixture();
          const hold = await payments.createPrepaidHold(
            { ...f.stay, paymentMethod: 'PARTIAL' },
            f.user,
          );
          const dto = details(hold);
          await payments.preparePrepaidIntent(dto, f.user);
          captured.set(hold.orderId, [
            { id: 'failed-attempt', order_id: hold.orderId, captured: false, status: 'failed' },
          ]);
          await payments.reconcileOrder(hold.orderId);
          assert.equal(await db.booking.count({ where: { pilgrimUserId: f.user.id } }), 0);
          capture(hold);
          await payments.reconcileOrder(hold.orderId);
          await payments.reconcileOrder(hold.orderId);
          assert.equal(await db.booking.count({ where: { pilgrimUserId: f.user.id } }), 1);
        },
      );
      await t.test(
        'switching modes releases a warm order and concurrent pilgrims cannot take the same room',
        async () => {
          await configure({
            fullOnlineEnabled: true,
            partialBookingEnabled: true,
            partialBookingAdvanceAmount: 200,
          });
          const f = await fixture(2000);
          const online = await payments.createPrepaidHold(f.stay, f.user, randomUUID());
          assert.deepEqual(await payments.releasePrepaidHold(online.lockCode, f.user), {
            released: true,
          });
          const second = { ...f.user, id: (await db.user.create({ data: {} })).id };
          const requests = await Promise.allSettled(
            [f.user, second].map((user) =>
              payments.createPrepaidHold(
                { ...f.stay, paymentMethod: 'PARTIAL' },
                user,
                randomUUID(),
              ),
            ),
          );
          assert.equal(requests.filter((item) => item.status === 'fulfilled').length, 1);
          const confirmed = requests.find((item) => item.status === 'fulfilled').value;
          assert.equal(confirmed.amount, 20000);
          assert.match(
            requests.find((item) => item.status === 'rejected').reason.message,
            /not available for the selected dates/,
          );
          assert.equal(await db.booking.count({ where: { lodgeId: f.lodge.id } }), 0);
        },
      );
      await t.test(
        'a rejected gateway order preserves the hold for an explicit same-attempt retry',
        async () => {
          const f = await fixture(2000);
          const key = randomUUID();
          rejectOrder = true;
          try {
            await assert.rejects(
              payments.createPrepaidHold({ ...f.stay, paymentMethod: 'PARTIAL' }, f.user, key),
              /Gateway rejected/,
            );
            assert.equal(
              await db.bookingLock.count({ where: { lodgeId: f.lodge.id, status: 'ACTIVE' } }),
              1,
            );
          } finally {
            rejectOrder = false;
          }
          const hold = await payments.createPrepaidHold(
            { ...f.stay, paymentMethod: 'PARTIAL' },
            f.user,
            key,
          );
          assert.equal(hold.amount, 20000);
        },
      );
      await t.test(
        'rapid Online, Partial and Pay at Lodge changes share the last-room hold and preserve order terms',
        async (t) => {
          await configure({
            fullOnlineEnabled: true,
            partialBookingEnabled: true,
            payAtLodgeEnabled: true,
            partialBookingAdvanceAmount: 200,
          });
          const f = await fixture(2000);
          const started = performance.now();
          const online = await payments.createPrepaidHold(f.stay, f.user, randomUUID());
          const partial = { ...f.stay, paymentMethod: 'PARTIAL' };
          const otherUser = { ...f.user, id: (await db.user.create({ data: {} })).id };
          await assert.rejects(
            payments.createPrepaidHold(partial, otherUser, randomUUID()),
            /not available for the selected dates/,
          );
          const hold = await payments.createPrepaidHold(partial, f.user, randomUUID());
          assert.equal(online.lockCode, hold.lockCode);
          assert.equal(hold.amount, 20000);
          assert.equal(online.amount, 200000);
          assert.notEqual(online.orderId, hold.orderId);
          const reusedKey = randomUUID();
          const switchedBack = await payments.createPrepaidHold(f.stay, f.user, reusedKey);
          assert.equal(switchedBack.orderId, online.orderId);
          await payments.preparePrepaidIntent(
            details(switchedBack, 'ONLINE'),
            f.user,
            switchedBack.orderId,
          );
          assert.equal(
            (await payments.createPrepaidHold(f.stay, f.user, reusedKey)).orderId,
            online.orderId,
          );
          const cashHold = await locks.createLock(f.stay, f.user);
          assert.equal(cashHold.lockCode, hold.lockCode);
          assert.equal(
            await db.bookingLock.count({ where: { lodgeId: f.lodge.id, status: 'ACTIVE' } }),
            1,
          );
          assert.equal(await db.paymentIntent.count({ where: { lockCode: hold.lockCode } }), 2);
          t.diagnostic(
            'Three preparation actions and replay with local PostgreSQL and a mock gateway: ' +
              (performance.now() - started).toFixed(1) +
              ' ms',
          );
        },
      );

      await t.test(
        'old and new captured orders on one hold yield one reservation and one idempotent refund',
        { skip: !local },
        async () => {
          await configure({ fullOnlineEnabled: true, partialBookingEnabled: true });
          const f = await fixture(2000);
          const old = await payments.createPrepaidHold(f.stay, f.user, randomUUID());
          const oldGuest = details(old, 'ONLINE');
          await payments.preparePrepaidIntent(oldGuest, f.user, old.orderId);
          const partial = await payments.createPrepaidHold(
            { ...f.stay, paymentMethod: 'PARTIAL' },
            f.user,
            randomUUID(),
          );
          const partialGuest = details(partial);
          await payments.preparePrepaidIntent(partialGuest, f.user, partial.orderId);
          assert.equal(old.lockCode, partial.lockCode);
          assert.equal((await payments.paymentStatus(old.orderId, f.user)).status, 'PENDING');
          const current = capture(partial);
          const eventBody = (order) =>
            Buffer.from(
              JSON.stringify({
                event: 'payment.captured',
                payload: { payment: { entity: captured.get(order.orderId)[0] } },
              }),
            );
          const won = await payments.confirmPrepaidBooking(partialGuest, f.user, current);
          const duplicate = randomUUID();
          await payments.receiveWebhook(eventBody(partial), 'verified-test', duplicate);
          await payments.receiveWebhook(eventBody(partial), 'verified-test', duplicate);
          assert.equal(await db.paymentWebhookEvent.count({ where: { id: duplicate } }), 1);
          capture(old);
          await payments.reconcileOrder(old.orderId);
          await payments.reconcileOrder(old.orderId);
          const oldIntent = await db.paymentIntent.findUniqueOrThrow({
            where: { providerOrderId: old.orderId },
          });
          assert.ok(oldIntent.bookingId, oldIntent.lastError);
          const refund = await db.bookingRefund.findMany({
            where: { bookingId: oldIntent.bookingId },
          });
          assert.equal(refund.length, 1);
          assert.equal(refund[0].amount, old.amount);
          assert.equal(
            await db.booking.count({ where: { lodgeId: f.lodge.id, status: 'ACCEPTED' } }),
            1,
          );
          assert.equal(
            await db.paymentCollection.count({ where: { bookingId: won.id, status: 'PAID' } }),
            1,
          );
          assert.equal(
            await db.bookingLock.count({ where: { lockCode: old.lockCode, status: 'CONSUMED' } }),
            1,
          );
        },
      );
      await t.test(
        'set-off reconciles less, equal, excess and disabled advances without treating lodge balances as cash',
        async () => {
          const { Prisma } = require('@prisma/client');
          const {
            outstandingCommissionPaise,
          } = require('../src/modules/lodges/commission-payment.service.ts');
          for (const [enabled, advance, offset, outstanding, payable] of [
            [true, 100, 100, 100, 0],
            [true, 200, 200, 0, 0],
            [true, 300, 200, 0, 100],
            [false, 200, 0, 200, 200],
          ]) {
            await configure({
              partialCommissionSetOffEnabled: !enabled,
              partialBookingAdvanceAmount: advance,
            });
            const f = await fixture(2000);
            const hold = await payments.createPrepaidHold(
              { ...f.stay, paymentMethod: 'PARTIAL' },
              f.user,
              randomUUID(),
            );
            const dto = details(hold);
            await payments.preparePrepaidIntent(dto, f.user);
            await configure({ partialCommissionSetOffEnabled: enabled });
            const payment = capture(hold);
            const booking = await payments.confirmPrepaidBooking(dto, f.user, payment);
            await configure({ partialCommissionSetOffEnabled: !enabled });
            const owner = await bookings.getOwnerBookingSummary(booking.id, f.owner);
            assert.equal(owner.paymentSnapshot.commissionSetOffEnabled, enabled);
            const expected = {
              commissionAmount: '200.00',
              commissionSetOff: offset.toFixed(2),
              outstandingCommission: outstanding.toFixed(2),
              lodgeSettlementPayable: payable.toFixed(2),
              lodgeRevenueCollected: (advance - offset).toFixed(2),
              netLodgeEntitlement: '1800.00',
            };
            assert.deepEqual(owner.partialFinance, expected);
            const [collectible] = await db.$queryRaw(Prisma.sql`
            SELECT ${outstandingCommissionPaise(f.lodge.id)} AS paise
          `);
            assert.equal(collectible.paise, outstanding * 100);
            assert.equal(Number(owner.balanceAmount), 2000 - advance);
            const row = (await finance.paymentMonitoring(1, 100)).bookings.find(
              (item) => item.id === booking.id,
            );
            assert.deepEqual(row.partialFinance, expected);
            assert.equal(row.reconciliationStatus, 'CONFIRMED');
            assert.equal(row.razorpayPaymentId, payment.paymentId);
            assert.equal(Number(row.lodgeCollected), 0);
            await db.booking.update({
              where: { id: booking.id },
              data: { status: 'CHECKED_IN', checkedInAt: new Date() },
            });
            await bookings.collectPayAtLodge(booking.id, String(2000 - advance), f.owner);
            const collected = await bookings.getOwnerBookingSummary(booking.id, f.owner);
            assert.equal(
              collected.partialFinance.lodgeRevenueCollected,
              (2000 - offset).toFixed(2),
            );
            assert.equal(
              collected.partialFinance.outstandingCommission,
              expected.outstandingCommission,
            );
            if (payable > 0) {
              const account = await accounts.updateOwnerAccount(f.owner.id, { revision: null, bank: exampleBank });
              await finance.createRevenueSettlement(
                f.lodge.id,
                {
                  ...manualSettlement(account.revision, { amount: payable }),
                },
                admin.id,
              );
              const paid = await bookings.getOwnerBookingSummary(booking.id, f.owner);
              assert.equal(paid.partialFinance.lodgeSettlementPayable, '0.00');
              assert.equal(
                paid.partialFinance.outstandingCommission,
                expected.outstandingCommission,
              );
            }
          }
        },
      );
      await t.test(
        'existing toggle alias updates only full-online mode and writes complete audit history',
        async () => {
          const before = await settings.paymentConfiguration();
          await settings.updateSetting(
            'enable_online_payments',
            { value: !before.fullOnlineEnabled },
            admin.id,
          );
          const after = await settings.paymentConfiguration();
          assert.equal(after.partialBookingEnabled, before.partialBookingEnabled);
          assert.equal(after.payAtLodgeEnabled, before.payAtLodgeEnabled);
          assert.equal(after.configurationVersion, before.configurationVersion + 1);
          const [change] = await settings.paymentConfigurationHistory();
          assert.equal(change.actorUserId, admin.id);
          assert.equal(change.metadata.previous.configurationVersion, before.configurationVersion);
          assert.equal(change.metadata.next.configurationVersion, after.configurationVersion);
        },
      );
    } finally {
      await db?.$disconnect();
      await server?.stop();
      await pg?.close();
      await connection?.end();
    }
  },
);
