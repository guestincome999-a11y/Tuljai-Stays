import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
require('ts-node').register({
  project: fileURLToPath(new URL('../tsconfig.json', import.meta.url)),
  transpileOnly: true,
});
const { BookingLocksService } = require('../src/modules/bookings/booking-locks.service.ts');
const { resolveGatewayPayment } = require('../src/modules/payments/payment-resolution.ts');
const { PaymentsService } = require('../src/modules/payments/payments.service.ts');
const expected = { orderId: 'order_test', amount: 10000, currency: 'INR', expired: false };
const order = (patch = {}) => ({
  id: 'order_test',
  amount: 10000,
  currency: 'INR',
  amount_paid: 0,
  attempts: 1,
  status: 'attempted',
  ...patch,
});
const payment = (status = 'failed', patch = {}) => ({
  id: 'pay_test',
  order_id: 'order_test',
  amount: 10000,
  currency: 'INR',
  status,
  captured: status === 'captured',
  ...patch,
});
const user = { id: 'pilgrim', roles: ['PILGRIM'], isActive: true };

function harness({
  age = 0,
  payments = [payment()],
  gatewayOrder = order(),
  gatewayError = false,
  status = 'PENDING',
  allocationError = null,
} = {}) {
  const intent = {
    id: 'intent',
    providerOrderId: 'order_test',
    lockCode: 'hold',
    pilgrimUserId: user.id,
    referenceNumber: '123',
    amount: 100,
    currency: 'INR',
    status,
    guestDetails: { lockCode: 'hold' },
    createdAt: new Date(Date.now() - age),
    nextCheckAt: new Date(0),
    attempts: 0,
    leaseToken: null,
    leaseUntil: null,
    lastError: null,
  };
  const hold = {
    id: 'hold-id',
    lockCode: 'hold',
    providerOrderId: 'order_test',
    roomTypeId: 'type',
    status: 'ACTIVE',
    paymentProtected: true,
  };
  const audits = [],
    events = new Map();
  let allocations = 0,
    refunds = 0,
    reads = 0;
  const matches = (where) => {
    if (where.status?.notIn?.includes(intent.status)) return false;
    if (where.status?.in && !where.status.in.includes(intent.status)) return false;
    if (typeof where.status === 'string' && where.status !== intent.status) return false;
    if (where.leaseToken && where.leaseToken !== intent.leaseToken) return false;
    if (where.nextCheckAt && where.nextCheckAt !== intent.nextCheckAt) return false;
    if (
      where.OR?.some((x) => 'leaseUntil' in x) &&
      intent.leaseUntil &&
      intent.leaseUntil >= new Date()
    )
      return false;
    return true;
  };
  const paymentIntent = {
    findUnique: async () => intent,
    findFirst: async () => intent,
    findUniqueOrThrow: async () => intent,
    findMany: async () =>
      ['PENDING', 'RECOVERY_REQUIRED'].includes(intent.status) && intent.nextCheckAt <= new Date()
        ? [{ ...intent }]
        : [],
    updateMany: async ({ where, data }) => {
      if (!matches(where)) return { count: 0 };
      for (const [k, v] of Object.entries(data))
        intent[k] = v?.increment ? intent[k] + v.increment : v;
      return { count: 1 };
    },
  };
  const bookingLock = {
    findUnique: async () => hold,
    updateMany: async ({ data }) => {
      Object.assign(hold, data);
      return { count: 1 };
    },
  };
  const paymentWebhookEvent = {
    createMany: async ({ data }) => {
      if (events.has(data.id)) return { count: 0 };
      events.set(data.id, {
        ...data,
        createdAt: new Date(),
        nextCheckAt: new Date(),
        processedAt: null,
      });
      return { count: 1 };
    },
    findMany: async () => [...events.values()].filter((e) => !e.processedAt),
    findFirst: async () => null,
    update: async ({ where, data }) => Object.assign(events.get(where.id), data),
  };
  const db = {
    paymentIntent,
    bookingLock,
    paymentWebhookEvent,
    auditLog: { create: async ({ data }) => audits.push(data) },
    $queryRaw: async () => [],
    $executeRaw: async () => 0,
  };
  db.$transaction = async (fn) => fn(db);
  const service = new PaymentsService(
    {},
    {
      createPrepaidBooking: async () => {
        allocations++;
        if (allocationError) throw allocationError;
        intent.status = 'CONFIRMED';
        intent.bookingId = 'booking';
      },
    },
    db,
    {
      getOrderPayments: async () => {
        reads++;
        if (gatewayError) throw new Error('timeout');
        return payments;
      },
      getOrder: async () => gatewayOrder,
      verifyWebhook: () => true,
    },
    {},
    {},
    {
      queueLateCapture: async () => {
        refunds++;
        intent.lastError = 'LATE_CAPTURE_REFUND_PENDING';
      },
    },
    { receiveVerifiedWebhook: async () => {} },
  );
  return {
    service,
    intent,
    hold,
    audits,
    events,
    db,
    stats: () => ({ allocations, refunds, reads }),
  };
}

test('definitive failure resolves independently of the shared hold', async () => {
  const h = harness();
  await h.service.reconcileOrder('order_test');
  assert.equal(h.intent.status, 'FAILED');
  assert.equal(h.intent.lastError, 'GATEWAY_VERIFIED_UNPAID');
  assert.equal(h.hold.status, 'ACTIVE');
  assert.equal(h.hold.paymentProtected, true);
  assert.equal(h.audits.length, 1);
  assert.equal((await h.service.paymentStatus('order_test', user)).newCheckoutAllowed, true);
});
test('all failures after ten minutes unlock; no-attempt orders expire only after the threshold', async () => {
  for (const age of [0, 11 * 60000]) {
    const h = harness({ age });
    await h.service.reconcileOrder('order_test');
    assert.equal(h.intent.status, 'FAILED');
    const empty = harness({
      age,
      payments: [],
      gatewayOrder: order({ status: 'created', attempts: 0 }),
    });
    await empty.service.reconcileOrder('order_test');
    assert.equal(empty.intent.status, age ? 'EXPIRED' : 'PENDING');
    assert.equal(empty.hold.paymentProtected, true);
  }
});
for (const state of ['created', 'authorized'])
  test(`one failed attempt plus ${state} keeps checkout and inventory protected beyond expiry`, async () => {
    const h = harness({
      age: 60 * 60000,
      payments: [payment(), payment(state, { id: 'second' })],
      gatewayOrder: order({ attempts: 2 }),
    });
    await h.service.reconcileOrder('order_test');
    assert.equal(h.intent.status, 'PENDING');
    assert.equal(h.hold.paymentProtected, true);
    const status = await h.service.paymentStatus('order_test', user);
    assert.equal(status.newCheckoutAllowed, false);
    assert.equal(status.retryCheckout, null);
  });
test('API timeout never releases a hold, and a restarted worker resumes persistent recovery', async () => {
  const h = harness({ age: 24 * 3600000, gatewayError: true });
  await h.service.reconcileOrder('order_test');
  assert.equal(h.intent.status, 'RECOVERY_REQUIRED');
  assert.equal(h.intent.lastError, 'GATEWAY_UNAVAILABLE');
  assert.equal(h.hold.paymentProtected, true);
  assert.equal(h.intent.leaseToken, null);
  h.intent.nextCheckAt = new Date(0);
  await h.service.reconcilePending();
  assert.equal(h.stats().reads, 2);
});
test('incomplete attempts, paid-without-capture, wrong relationships and timeout failures never unlock', () => {
  for (const [o, p] of [
    [order({ attempts: 2 }), [payment()]],
    [order({ amount_paid: 10000, status: 'paid' }), [payment()]],
    [order(), [payment('failed', { order_id: 'other' })]],
    [order(), [payment('failed', { error_reason: 'payment_timed_out' })]],
    [order({ id: 'other' }), [payment()]],
    [order(), [payment('failed', { amount: 1 })]],
  ])
    assert.equal(resolveGatewayPayment(o, p, expected), 'RECONCILIATION_REQUIRED');
});
test('captured payment succeeds only with the verified order, amount and currency', () => {
  assert.equal(
    resolveGatewayPayment(
      order({ status: 'paid', amount_paid: 10000 }),
      [payment('captured')],
      expected,
    ),
    'SUCCESS',
  );
  assert.equal(
    resolveGatewayPayment(
      order({ status: 'paid', amount_paid: 9999 }),
      [payment('captured')],
      expected,
    ),
    'RECONCILIATION_REQUIRED',
  );
});
test('duplicate capture and delayed failure events cannot create a second booking or demote success', async () => {
  const h = harness({
    payments: [payment('captured')],
    gatewayOrder: order({ status: 'paid', amount_paid: 10000 }),
  });
  const webhook = async (id, type) =>
    h.service.receiveWebhook(
      Buffer.from(
        JSON.stringify({
          event: type,
          payload: { payment: { entity: { id: 'pay_test', order_id: 'order_test' } } },
        }),
      ),
      'signature',
      id,
    );
  await webhook('capture', 'payment.captured');
  await h.service.reconcilePending();
  await webhook('capture', 'payment.captured');
  await webhook('failure', 'payment.failed');
  await h.service.reconcilePending();
  assert.equal(h.intent.status, 'CONFIRMED');
  assert.equal(h.stats().allocations, 1);
  assert.equal(h.events.size, 2);
});
test('failed then late captured resolves the original intent once, independently of the app', async () => {
  const h = harness({
    status: 'FAILED',
    payments: [payment('captured')],
    gatewayOrder: order({ status: 'paid', amount_paid: 10000 }),
  });
  await h.service.reconcileOrder('order_test');
  await h.service.reconcileOrder('order_test');
  assert.equal(h.stats().allocations, 1);
  assert.equal(h.intent.status, 'CONFIRMED');
});
test('a captured payment that cannot allocate queues the existing refund workflow', async () => {
  const { ConflictException } = require('@nestjs/common');
  const h = harness({
    status: 'EXPIRED',
    payments: [payment('captured')],
    gatewayOrder: order({ status: 'paid', amount_paid: 10000 }),
    allocationError: new ConflictException('ROOM_UNAVAILABLE_AFTER_PAYMENT'),
  });
  await h.service.reconcileOrder('order_test');
  await h.service.reconcileOrder('order_test');
  assert.equal(h.stats().refunds, 1);
  assert.equal(h.intent.lastError, 'LATE_CAPTURE_REFUND_PENDING');
});
test('active durable lease prevents simultaneous processing; stale lease is reclaimable', async () => {
  const h = harness();
  h.intent.leaseUntil = new Date(Date.now() + 60000);
  h.intent.leaseToken = 'other';
  await h.service.reconcileOrder('order_test');
  assert.equal(h.stats().reads, 0);
  h.intent.leaseUntil = new Date(0);
  await Promise.all([
    h.service.reconcileOrder('order_test'),
    h.service.reconcileOrder('order_test'),
  ]);
  assert.equal(h.stats().reads, 1);
  assert.equal(h.intent.status, 'FAILED');
});
test('explicit release is owner-scoped and scheduled expiry frees even prepared holds', async () => {
  const filters = [];
  const locks = new BookingLocksService(
    {},
    {},
    {
      bookingLock: {
        updateMany: async ({ where }) => {
          filters.push(where);
          return { count: 0 };
        },
      },
    },
  );
  await locks.releaseLock('hold', user);
  await locks.expireLocks();
  assert.equal(filters[0].pilgrimUserId, user.id);
  assert.equal(filters[0].paymentProtected, false);
  assert.ok(filters[1].expiresAt.lte);
  assert.equal(filters[1].paymentProtected, undefined);
});
