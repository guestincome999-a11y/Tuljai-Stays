import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { exampleBank, manualSettlement, settlementServices } from './settlement-test-fixture.mjs';

const require = createRequire(import.meta.url);
require('ts-node').register({
  project: fileURLToPath(new URL('../tsconfig.json', import.meta.url)),
  transpileOnly: true,
});
const { Module, ValidationPipe } = require('@nestjs/common');
const { ConfigService } = require('@nestjs/config');
const { NestFactory } = require('@nestjs/core');
const { JwtService } = require('@nestjs/jwt');
const { PassportModule } = require('@nestjs/passport');
const { FastifyAdapter } = require('@nestjs/platform-fastify');
const { PrismaPg } = require('@prisma/adapter-pg');
const { PrismaClient } = require('@prisma/client');
const { Client } = require('pg');

const { JwtAuthStrategy } = require('../src/modules/auth/strategies/jwt-auth.strategy.ts');
const {
  LodgeCommissionFinanceController,
} = require('../src/modules/lodges/commission-finance.controller.ts');
const {
  LodgeCommissionFinanceService,
} = require('../src/modules/lodges/commission-finance.service.ts');
const { CommissionPaymentService } = require('../src/modules/lodges/commission-payment.service.ts');
const { LodgeAccessService } = require('../src/modules/lodges/lodge-access.service.ts');
const { OwnerFinanceController } = require('../src/modules/lodges/owner-finance.controller.ts');
const { OwnerFinanceService } = require('../src/modules/lodges/owner-finance.service.ts');
const {
  SettlementAccountController,
} = require('../src/modules/lodges/settlement-account.controller.ts');
const { SettlementAccountService } = require('../src/modules/lodges/settlement-account.service.ts');
const {
  decryptSettlementDetails,
  encryptSettlementDetails,
} = require('../src/modules/lodges/settlement-encryption.ts');
const { PrismaService } = require('../src/modules/prisma/prisma.service.ts');
const { AuditLogService } = require('../src/shared/audit/audit-log.service.ts');

const sampleUpi = 'sample-owner@upi';
const replacementUpi = 'replacement@upi';

test(
  'owner settlement HTTP and database lifecycle',
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async (t) => {
    const base = new URL(process.env.TEST_DATABASE_URL);
    assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname));
    assert.match(base.pathname, /^\/tuljai_test_[a-zA-Z0-9_]+$/);
    const admin = new Client({ connectionString: base.href });
    await admin.connect();
    const database = `tuljai_test_owner_settlements_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`CREATE DATABASE "${database}"`);
    base.pathname = `/${database}`;
    const sql = new Client({ connectionString: base.href });
    const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: base.href }) });
    let app;
    try {
      await sql.connect();
      const migrations = new URL('../prisma/migrations/', import.meta.url);
      for (const entry of readdirSync(migrations, { withFileTypes: true })
        .filter((dir) => dir.isDirectory())
        .sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.name === '20260821123000_add_review_owner_responses') continue;
        if (entry.name === '20260819090000_sync_online_payment_setting') {
          await sql.query(
            "INSERT INTO system_settings(id,key,value,updated_at) VALUES(gen_random_uuid(),'enable_online_payments','false'::jsonb,now())",
          );
        }
        if (entry.name === '20261227120000_owner_settlement_accounts') {
          const city = await db.city.create({
            data: { name: 'Legacy city', slug: randomUUID(), state: 'MH', country: 'IN' },
          });
          const lodge = await db.lodge.create({
            data: {
              name: 'Legacy settlement lodge',
              cityId: city.id,
              slug: randomUUID(),
              primaryPhone: '+919999999999',
              propertyType: 'LODGE',
            },
          });
          await sql.query(
            `INSERT INTO lodge_revenue_settlements
          (lodge_id, amount, idempotency_key, payment_method, reference, bank_name, account_last4)
          VALUES ($1,10,gen_random_uuid(),'BANK_TRANSFER','legacy-utr','Legacy bank','1111'),
            ($1,20,gen_random_uuid(),'BANK_TRANSFER','LEGACY-UTR','Legacy bank','2222')`,
            [lodge.id],
          );
        }
        await sql.query(readFileSync(new URL(`${entry.name}/migration.sql`, migrations), 'utf8'));
      }
      await t.test(
        'additive migration preserves legacy destinations and duplicate historical references',
        async () => {
          const history =
            await sql.query(`SELECT status,account_last4 FROM lodge_revenue_settlement_history
        WHERE upper(reference)='LEGACY-UTR' ORDER BY account_last4`);
          assert.deepEqual(history.rows, [
            { status: 'PAID', account_last4: '1111' },
            { status: 'PAID', account_last4: '2222' },
          ]);
          await sql.query('CREATE ROLE owner_settlement_test_anon');
          await sql.query('SET ROLE owner_settlement_test_anon');
          try {
            await assert.rejects(
              sql.query('SELECT * FROM owner_settlement_accounts'),
              /permission denied/,
            );
            await assert.rejects(
              sql.query('SELECT * FROM lodge_revenue_settlement_history'),
              /permission denied/,
            );
          } finally {
            await sql.query('RESET ROLE');
            await sql.query('DROP ROLE owner_settlement_test_anon');
          }
        },
      );
      const secret = randomUUID();
      const jwt = new JwtService({ secret });
      const access = new LodgeAccessService(db);
      const published = [];
      const { accounts, finance } = settlementServices(db, access, new AuditLogService(db), {
        publishToLodge: (id, event) => published.push({ id, event }),
      });
      const ownerFinance = new OwnerFinanceService(db, access, finance);

      const TestModule = class {};
      Module({
        imports: [PassportModule],
        controllers: [
          SettlementAccountController,
          LodgeCommissionFinanceController,
          OwnerFinanceController,
        ],
        providers: [
          JwtAuthStrategy,
          { provide: PrismaService, useValue: db },
          {
            provide: ConfigService,
            useValue: new ConfigService({ api: { jwt: { accessSecret: secret } } }),
          },
          { provide: SettlementAccountService, useValue: accounts },
          { provide: LodgeCommissionFinanceService, useValue: finance },
          { provide: OwnerFinanceService, useValue: ownerFinance },
          { provide: CommissionPaymentService, useValue: {} },
        ],
      })(TestModule);
      app = await NestFactory.create(TestModule, new FastifyAdapter(), {
        logger: false,
        abortOnError: false,
      });
      app.useGlobalPipes(
        new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
      );
      app.setGlobalPrefix('api');
      await app.init();
      const fastify = app.getHttpAdapter().getInstance();
      await fastify.ready();

      async function identity(role, appType) {
        const user = await db.user.create({ data: { roles: [role], displayName: `Test ${role}` } });
        const deviceId = randomUUID();
        const expiresAt = new Date(Date.now() + 3600_000);
        const refresh = await db.refreshToken.create({
          data: { userId: user.id, deviceId, expiresAt, tokenHash: randomUUID() },
        });
        await db.userSession.create({
          data: {
            userId: user.id,
            deviceId,
            appType,
            refreshTokenId: refresh.id,
            sessionExpiresAt: expiresAt,
          },
        });
        return {
          user,
          headers: { authorization: `Bearer ${jwt.sign({ sub: user.id, sid: refresh.id })}` },
        };
      }
      const [owner, stranger, adminUser, pilgrim, staff] = await Promise.all([
        identity('OWNER', 'OWNER_APP'),
        identity('OWNER', 'OWNER_APP'),
        identity('ADMIN', 'ADMIN_PANEL'),
        identity('PILGRIM', 'PILGRIM_APP'),
        identity('STAFF', 'OWNER_APP'),
      ]);
      const city = await db.city.create({
        data: { name: 'Tuljapur', slug: randomUUID(), state: 'MH', country: 'IN' },
      });
      const lodge = await db.lodge.create({
        data: {
          name: 'Test settlement lodge',
          cityId: city.id,
          slug: randomUUID(),
          primaryPhone: '+919999999999',
          propertyType: 'LODGE',
          ownerUserId: owner.user.id,
        },
      });
      const assignment = (person, memberType, isPrimary = false) =>
        db.lodgeOwner.create({
          data: {
            lodgeId: lodge.id,
            userId: person.user.id,
            memberType,
            ownerName: person.user.displayName,
            ownerPhone: '+919999999999',
            isPrimary,
          },
        });
      await assignment(owner, 'OWNER', true);
      await assignment(staff, 'STAFF');
      const room = await db.roomType.create({
        data: {
          name: 'Test room',
          slug: randomUUID(),
          lodgeId: lodge.id,
          basePrice: 1000,
          capacityAdults: 2,
          capacityChildren: 0,
          totalRooms: 1,
        },
      });
      await sql.query(
        "INSERT INTO lodge_commission_settings(lodge_id,commission_enabled,commission_rate_percent,effective_from) VALUES($1,true,10,now()-interval '1 day')",
        [lodge.id],
      );
      const booking = await db.booking.create({
        data: {
          lodgeId: lodge.id,
          roomTypeId: room.id,
          cityId: city.id,
          bookingCode: `SET-${randomUUID()}`,
          pilgrimUserId: pilgrim.user.id,
          guestName: 'Test guest',
          guestPhone: '+919999999999',
          numberOfAdults: 1,
          numberOfChildren: 0,
          totalGuests: 1,
          checkInDate: new Date('2099-01-10'),
          checkOutDate: new Date('2099-01-11'),
          totalAmount: 1000,
          status: 'ACCEPTED',
          paymentStatus: 'FULLY_PAID',
        },
      });
      await db.paymentCollection.create({
        data: {
          bookingId: booking.id,
          amount: 1000,
          method: 'ONLINE',
          status: 'PAID',
          provider: 'RAZORPAY',
          providerPaymentId: `pay_${randomUUID()}`,
          paidAt: new Date(),
        },
      });

      const ownerPath = '/api/owner/settlement-account';
      const adminPath = `/api/admin/lodges/${lodge.id}/settlement-account`;
      const recordPath = `/api/admin/lodges/${lodge.id}/revenue/settlements`;
      const revenuePath = `/api/owner/lodges/${lodge.id}/finance`;
      async function call(person, method, url, payload, status) {
        const response = await fastify.inject({ method, url, headers: person?.headers, payload });
        assert.equal(
          response.statusCode,
          status,
          `${method} ${url}: ${response.statusCode === 500 ? 'Unexpected server error' : response.body}`,
        );
        return { data: response.json(), headers: response.headers };
      }
      const paidNotices = () =>
        db.notification.count({
          where: {
            recipientUserId: owner.user.id,
            dedupeKey: { startsWith: 'owner-settlement-paid:' },
          },
        });

      await t.test('authentication, missing details, and one targeted reminder', async () => {
        await call(null, 'GET', ownerPath, undefined, 401);
        for (const role of [pilgrim, staff, adminUser]) {
          await call(role, 'GET', ownerPath, undefined, 403);
          await call(role, 'PATCH', ownerPath, { revision: null, upiId: sampleUpi }, 403);
        }
        await call(owner, 'GET', adminPath, undefined, 403);
        await call(stranger, 'GET', revenuePath, undefined, 403);
        const missing = await call(adminUser, 'GET', adminPath, undefined, 200);
        assert.equal(missing.data.account, null);
        assert.equal(missing.data.automaticPayoutAvailable, false);
        assert.equal(missing.data.outstanding, '900.00');
        assert.equal(missing.headers['cache-control'], 'no-store');
        await call(adminUser, 'POST', recordPath, manualSettlement(randomUUID()), 400);
        await call(adminUser, 'POST', `${adminPath}/remind`, undefined, 201);
        await call(adminUser, 'POST', `${adminPath}/remind`, undefined, 201);
        const reminders = await db.notification.findMany({
          where: { lodgeId: lodge.id, title: 'Add settlement account' },
        });
        assert.equal(reminders.length, 1);
        assert.equal(reminders[0].recipientUserId, owner.user.id);
        assert.equal(await paidNotices(), 0);
      });

      let saved;
      await t.test(
        'validation, bank-only, UPI-only, both, masking and permissioned reveal',
        async () => {
          const bankCases = [
            [{ ...exampleBank, ifsc: 'INVALID' }, /valid IFSC/],
            [{ ...exampleBank, confirmAccountNumber: '111111111' }, /must match/],
            [{ ...exampleBank, bankName: '   ' }, /bank name/],
          ];
          for (const [bank, error] of bankCases) {
            const rejected = await call(owner, 'PATCH', ownerPath, { revision: null, bank }, 400);
            assert.match(rejected.data.message, error);
          }
          const invalidUpi = await call(
            owner,
            'PATCH',
            ownerPath,
            { revision: null, upiId: 'no address' },
            400,
          );
          assert.match(invalidUpi.data.message, /valid UPI/);
          const other = await call(
            stranger,
            'PATCH',
            ownerPath,
            { revision: null, upiId: ' other@upi ' },
            200,
          );
          assert.equal(other.data.bank, null);
          assert.equal(other.data.upiId, 'other@upi');
          const bankOnly = await call(
            owner,
            'PATCH',
            ownerPath,
            {
              revision: null,
              bank: {
                ...exampleBank,
                bankName: '  Test bank  ',
                accountNumber: '0034 56781234',
                ifsc: ' test0001234 ',
              },
            },
            200,
          );
          assert.equal(bankOnly.data.upiId, null);
          assert.equal(bankOnly.data.bank.accountLast4, '1234');
          assert.equal(bankOnly.data.bank.accountNumber, undefined);
          assert.equal(bankOnly.data.bank.bankName, 'Test bank');
          assert.equal(bankOnly.data.bank.ifsc, 'TEST0001234');
          saved = (
            await call(
              owner,
              'PATCH',
              ownerPath,
              { revision: bankOnly.data.revision, upiId: ` ${sampleUpi.toUpperCase()} ` },
              200,
            )
          ).data;
          assert.equal(saved.upiId, sampleUpi);
          assert.equal(saved.bank.accountLast4, '1234');
          await call(stranger, 'GET', adminPath, undefined, 403);
          await call(
            stranger,
            'PATCH',
            ownerPath,
            { revision: saved.revision, upiId: 'attacker@upi' },
            409,
          );
          await call(
            stranger,
            'POST',
            `${ownerPath}/reveal`,
            { accountRevision: saved.revision },
            409,
          );
          await call(
            owner,
            'POST',
            `${adminPath}/reveal`,
            { accountRevision: saved.revision },
            403,
          );
          for (const [person, path] of [
            [owner, ownerPath],
            [adminUser, adminPath],
          ]) {
            const reveal = await call(
              person,
              'POST',
              `${path}/reveal`,
              { accountRevision: saved.revision },
              201,
            );
            assert.equal(reveal.data.accountNumber, exampleBank.accountNumber);
            assert.equal(reveal.headers['cache-control'], 'no-store');
          }
          const ciphertext = (
            await db.ownerSettlementAccount.findUniqueOrThrow({
              where: { ownerUserId: owner.user.id },
            })
          ).encryptedDetails;
          assert.ok(
            !ciphertext.includes(sampleUpi) && !ciphertext.includes(exampleBank.accountNumber),
          );
          const revealLogs = await db.auditLog.findMany({
            where: { action: 'SETTLEMENT_ACCOUNT_NUMBER_REVEALED' },
          });
          assert.deepEqual(
            new Set(revealLogs.map((row) => row.actorUserId)),
            new Set([owner.user.id, adminUser.user.id]),
          );
          assert.ok(
            revealLogs.every(
              (row) => !JSON.stringify(row.metadata).includes(exampleBank.accountNumber),
            ),
          );
        },
      );

      let first;
      await t.test(
        'confirmed bank settlement is partial and exact retries are idempotent',
        async () => {
          first = manualSettlement(saved.revision, { amount: 400, notes: 'Bank transfer receipt' });
          await call(owner, 'POST', recordPath, first, 403);
          await call(adminUser, 'POST', recordPath, { ...first, transferConfirmed: false }, 400);
          await call(adminUser, 'POST', recordPath, { ...first, paymentMethod: 'RAZORPAY' }, 400);
          await call(adminUser, 'POST', recordPath, { ...first, reference: '  ' }, 400);
          await call(adminUser, 'POST', recordPath, { ...first, amount: 901 }, 400);
          const recorded = await Promise.all([
            call(adminUser, 'POST', recordPath, first, 201),
            call(adminUser, 'POST', recordPath, first, 201),
          ]);
          assert.ok(recorded.every((reply) => reply.data.revenueSettlements.length === 1));
          const report = recorded[0].data;
          assert.equal(report.revenue.balancePayable, '500.00');
          assert.equal(Number(report.revenue.commissionDeducted), 100);
          assert.equal(report.revenueSettlements[0].status, 'PAID');
          await call(
            adminUser,
            'POST',
            recordPath,
            {
              ...first,
              reference: ` ${first.reference.toUpperCase()} `,
              idempotencyKey: randomUUID(),
            },
            400,
          );
          await call(adminUser, 'POST', recordPath, { ...first, amount: 401 }, 400);
          assert.equal(await paidNotices(), 1);
          assert.ok(
            published.some((event) => event.id === lodge.id && event.event === 'dashboard:update'),
          );
          const page = (await call(owner, 'GET', revenuePath, undefined, 200)).data;
          assert.equal(page.balance.ownerPayable, report.revenue.balancePayable);
          assert.equal(page.balance.ownerReceived, report.revenue.revenueSettled);
          const diary = (
            await call(
              adminUser,
              'GET',
              `/api/admin/finance/lodge-revenue?lodgeId=${lodge.id}`,
              undefined,
              200,
            )
          ).data;
          assert.equal(diary.summary.settled, '400.00');
          assert.equal(diary.summary.payable, '500.00');
        },
      );

      await t.test(
        'account updates change future destinations and preserve immutable history',
        async () => {
          const before = saved;
          saved = (
            await call(
              owner,
              'PATCH',
              ownerPath,
              {
                revision: before.revision,
                bank: {
                  ...exampleBank,
                  accountNumber: '1234569876',
                  confirmAccountNumber: '1234569876',
                },
                upiId: replacementUpi,
              },
              200,
            )
          ).data;
          assert.equal(saved.bank.accountLast4, '9876');
          assert.notEqual(saved.revision, before.revision);
          assert.ok(new Date(saved.updatedAt) >= new Date(before.updatedAt));
          await call(adminUser, 'POST', recordPath, manualSettlement(before.revision), 409);
          await call(adminUser, 'POST', recordPath, first, 201);
          const completed = (
            await call(
              adminUser,
              'POST',
              recordPath,
              manualSettlement(saved.revision, { amount: 500, paymentMethod: 'UPI' }),
              201,
            )
          ).data;
          assert.equal(completed.revenue.balancePayable, '0.00');
          assert.equal(completed.revenue.revenueSettled, '900.00');
          assert.equal(Number(completed.revenue.commissionDeducted), 100);
          const old = completed.revenueSettlements.find((row) => row.reference === first.reference);
          const latest = completed.revenueSettlements.find((row) => row.paymentMethod === 'UPI');
          assert.equal(old.accountLast4, '1234');
          assert.equal(latest.maskedUpiId, '••••nt@upi');
          const snapshots = await sql.query(
            'SELECT id,destination_snapshot FROM lodge_revenue_settlements WHERE lodge_id=$1',
            [lodge.id],
          );
          const oldSnapshot = snapshots.rows.find((row) => row.id === old.id).destination_snapshot;
          assert.equal(
            decryptSettlementDetails(oldSnapshot, `settlement:${lodge.id}:${old.id}`).destination
              .accountNumber,
            exampleBank.accountNumber,
          );
          assert.throws(
            () => decryptSettlementDetails(oldSnapshot, `settlement:${lodge.id}:${latest.id}`),
            /unavailable/,
          );
          await assert.rejects(
            sql.query('UPDATE lodge_revenue_settlements SET destination_snapshot=$1 WHERE id=$2', [
              'tampered',
              old.id,
            ]),
            /immutable/i,
          );
          const receipt = (
            await call(owner, 'GET', `${revenuePath}/settlements/${old.id}`, undefined, 200)
          ).data;
          saved = (
            await call(
              owner,
              'PATCH',
              ownerPath,
              { revision: saved.revision, upiId: 'third-owner@upi' },
              200,
            )
          ).data;
          const upiReceipt = (
            await call(owner, 'GET', `${revenuePath}/settlements/${latest.id}`, undefined, 200)
          ).data;
          assert.equal(upiReceipt.maskedUpiId, '••••nt@upi');
          const upiSnapshot = snapshots.rows.find(
            (row) => row.id === latest.id,
          ).destination_snapshot;
          assert.equal(
            decryptSettlementDetails(upiSnapshot, `settlement:${lodge.id}:${latest.id}`)
              .destination,
            replacementUpi,
          );
          assert.equal(receipt.accountLast4, '1234');
          assert.equal(receipt.notes, 'Bank transfer receipt');
          assert.equal(await paidNotices(), 2);
          await assignment(stranger, 'OWNER');
          const other = (
            await call(stranger, 'GET', `${revenuePath}/settlements/${old.id}`, undefined, 200)
          ).data;
          assert.equal(other.accountLast4, null);
          assert.equal(other.notes, null);
        },
      );

      await t.test(
        'non-paid status history and warnings do not debit the ledger or send paid notices',
        async () => {
          for (const status of ['PENDING', 'PROCESSING', 'FAILED', 'REVERSED']) {
            const id = randomUUID();
            await sql.query(
              `INSERT INTO lodge_revenue_settlements (id,lodge_id,amount,idempotency_key,
          payment_method,status,provider_payout_id,destination_owner_id,account_revision,destination_snapshot)
          VALUES ($1,$2,10,$3,'RAZORPAY',$4,$5,$6,$7,$8)`,
              [
                id,
                lodge.id,
                randomUUID(),
                status,
                `pout_${id}`,
                owner.user.id,
                saved.revision,
                encryptSettlementDetails(
                  { destination: replacementUpi },
                  `settlement:${lodge.id}:${id}`,
                ),
              ],
            );
          }
          const context = (await call(adminUser, 'GET', adminPath, undefined, 200)).data;
          assert.equal(context.outstanding, '0.00');
          assert.equal(context.previouslySettled, '900.00');
          assert.equal(context.requiresReview, false);
          assert.equal(context.account.hasProcessingPayout, true);
          assert.equal(await paidNotices(), 2);
          const page = (await call(owner, 'GET', revenuePath, undefined, 200)).data;
          assert.deepEqual(
            new Set(page.settlements.map((row) => row.status)),
            new Set(['PENDING', 'PROCESSING', 'PAID', 'FAILED', 'REVERSED']),
          );
          assert.equal(page.balance.ownerReceived, '900.00');
          assert.equal(page.balance.ownerPayable, '0.00');
        },
      );
    } finally {
      await app?.close();
      await db.$disconnect();
      await sql.end();
      await admin.query(`DROP DATABASE "${database}"`);
      await admin.end();
    }
  },
);
