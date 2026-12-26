import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';
function harness(get) {
  const saved = new Map();
  const exports = {};
  runInNewContext(
    ts.transpileModule(
      readFileSync(
        new URL('../src/features/bookings/payment-recovery-store.ts', import.meta.url),
        'utf8',
      ),
      { compilerOptions: { module: ts.ModuleKind.CommonJS } },
    ).outputText,
    {
      exports,
      require: (name) =>
        ({
          '@tuljai/utils': {
            ApplicationError: class extends Error {
              details = {};
            },
          },
          'expo-secure-store': {
            getItemAsync: async (key) => saved.get(key) ?? null,
            setItemAsync: async (key, value) => saved.set(key, value),
            deleteItemAsync: async (key) => saved.delete(key),
          },
          'react-native': { Platform: { OS: 'android' } },
          '../../api/client': { apiClient: { get } },
        })[name],
    },
  );
  return exports;
}
test('app restart restores pending orders from the backend even if SecureStore is empty', async () => {
  const h = harness(async () => ({ orderId: 'order_pending' }));
  assert.equal(await h.restorePendingPayment('user'), 'order_pending');
  assert.equal(await h.readPendingPayment('user'), 'order_pending');
  assert.equal(await h.readPendingPayment('another-user'), null);
});
test('stale saved references clear only after the backend confirms no owned recovery order', async () => {
  const h = harness(async () => ({ orderId: null }));
  await h.rememberPendingPayment('user', 'stale');
  assert.equal(await h.restorePendingPayment('user'), null);
  assert.equal(await h.readPendingPayment('user'), null);
});
test('offline restoration preserves the original payment and blocks guessing', async () => {
  const h = harness(async () => {
    throw new Error('offline');
  });
  await h.rememberPendingPayment('user', 'pending');
  await assert.rejects(h.restorePendingPayment('user'), /offline/);
  assert.equal(await h.readPendingPayment('user'), 'pending');
});
test('late terminal cleanup cannot erase a newer order', async () => {
  const h = harness(async () => ({ orderId: null }));
  await h.rememberPendingPayment('user', 'old');
  await Promise.all([
    h.rememberPendingPayment('user', 'new'),
    h.clearPendingPayment('user', 'old'),
  ]);
  assert.equal(await h.readPendingPayment('user'), 'new');
});
test('a stale backend response cannot replace a newly saved checkout', async () => {
  let finish, started;
  const ready = new Promise((resolve) => {
    started = resolve;
  });
  const h = harness(() => {
    started();
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  await h.rememberPendingPayment('user', 'old');
  const restore = h.restorePendingPayment('user');
  await ready;
  await h.rememberPendingPayment('user', 'new');
  finish({ orderId: 'old' });
  assert.equal(await restore, 'new');
  assert.equal(await h.readPendingPayment('user'), 'new');
});

test('a pending payment for another stay remains saved without blocking the selected stay', async () => {
  let requested;
  const h = harness(async (_path, options) => {
    requested = options.params;
    return { orderId: null, keepSavedReference: true };
  });
  await h.rememberPendingPayment('user', 'different-stay');
  const scope = {
    lodgeId: 'lodge',
    roomTypeId: 'room',
    checkInDate: '2026-12-18',
    checkOutDate: '2026-12-19',
    paymentMethod: 'PARTIAL',
  };
  assert.equal(await h.restorePendingPayment('user', scope), null);
  assert.equal(await h.readPendingPayment('user'), 'different-stay');
  assert.equal(requested.lodgeId, scope.lodgeId);
  assert.equal(requested.checkInDate, scope.checkInDate);
  assert.equal(requested.orderId, 'different-stay');
  assert.equal('paymentMethod' in requested, false);
});
