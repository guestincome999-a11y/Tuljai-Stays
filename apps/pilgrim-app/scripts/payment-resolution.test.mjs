import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { URL } from 'node:url';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';

// Exercise the real hook with deterministic timers; no live gateway or native SDK required.
function harness(read) {
  const slots = [],
    pendingEffects = [],
    timers = new Map();
  let index = 0,
    sequence = 0,
    foreground,
    update;
  const confirmed = [];
  const react = {
    useState(initial) {
      const id = index++;
      if (!(id in slots)) slots[id] = typeof initial === 'function' ? initial() : initial;
      return [
        slots[id],
        (value) => {
          slots[id] = typeof value === 'function' ? value(slots[id]) : value;
        },
      ];
    },
    useRef(initial) {
      const id = index++;
      return (slots[id] ??= { current: initial });
    },
    useCallback(fn, dependencies) {
      const id = index++,
        prior = slots[id];
      if (!prior || dependencies.some((value, i) => value !== prior.dependencies[i]))
        slots[id] = { fn, dependencies };
      return slots[id].fn;
    },
    useEffect(fn, dependencies) {
      const id = index++,
        prior = slots[id];
      if (!prior || dependencies.some((value, i) => value !== prior.dependencies[i])) {
        pendingEffects.push(() => {
          prior?.cleanup?.();
          slots[id] = { dependencies, cleanup: fn() };
        });
      }
    },
  };
  const exports = {};
  runInNewContext(
    ts.transpileModule(
      readFileSync(
        new URL('../src/features/bookings/usePaymentResolution.ts', import.meta.url),
        'utf8',
      ),
      { compilerOptions: { module: ts.ModuleKind.CommonJS } },
    ).outputText,
    {
      exports,
      setTimeout: (fn, delay) => {
        const id = ++sequence;
        timers.set(id, { fn, delay });
        return id;
      },
      clearTimeout: (id) => timers.delete(id),
      require: (name) =>
        ({
          react,
          'react-native': {
            AppState: {
              addEventListener: (_name, listener) => {
                foreground = listener;
                return { remove() {} };
              },
            },
          },
          './payment-outcome': {
            onPaymentUpdate: (listener) => {
              update = listener;
              return () => {};
            },
          },
        })[name],
    },
  );
  let state;
  const render = () => {
    index = 0;
    state = exports.usePaymentResolution(read, (...args) => confirmed.push(args));
    while (pendingEffects.length) pendingEffects.shift()();
    return state;
  };
  render();
  return {
    render,
    confirmed,
    timers,
    foreground: () => foreground?.('active'),
    update: (result) => update?.(result),
    tick: async () => {
      const entry = timers.entries().next().value;
      if (entry) {
        timers.delete(entry[0]);
        entry[1].fn();
      }
      for (let i = 0; i < 6; i++) await Promise.resolve();
      return render();
    },
  };
}

test('verification watchdog paints pending; network failures never become failed and polling is bounded', async () => {
  let reads = 0;
  const h = harness(async () => {
    reads++;
    throw new Error('Offline');
  });
  h.render().verifying('order_existing');
  assert.equal(h.render().state.phase, 'VERIFYING');
  assert.equal([...h.timers.values()][0].delay, 1500);
  assert.equal((await h.tick()).state.phase, 'PENDING');
  for (let i = 0; i < 10; i++) await h.tick();
  assert.equal(reads, 10);
  assert.equal(h.render().state.phase, 'PENDING');
  assert.equal(h.timers.size, 0);
  h.foreground();
  h.render();
  await h.tick();
  assert.equal(reads, 11);
});

test('authoritative recovery commits the booking to UI and stops reconciliation', async () => {
  const booking = { id: 'booking', bookingCode: 'TJS-TEST' };
  const h = harness(async () => ({
    status: 'CONFIRMED',
    bookingId: booking.id,
    booking,
    retryCheckout: null,
  }));
  h.render().uncertain('order_existing');
  h.render();
  await h.tick();
  assert.equal(h.confirmed.length, 1);
  assert.equal(h.confirmed[0][1], booking);
  assert.equal(h.render().state, null);
  assert.equal(h.timers.size, 0);
});

test('one failed attempt cannot unlock an unresolved order; late success still confirms', async () => {
  let result = { status: 'PENDING', gatewayStatus: 'failed', retryCheckout: null };
  const h = harness(async () => result);
  h.render().uncertain('order_existing');
  h.render();
  await h.tick();
  assert.equal(h.render().state.phase, 'PENDING');
  assert.equal(h.render().retryCheckout, null);
  result = { status: 'CONFIRMED', bookingId: 'confirmed', retryCheckout: null };
  h.update();
  h.render();
  await h.tick();
  assert.equal(h.confirmed[0][0], 'confirmed');
});

test('SDK failure and offline verification keep the order protected', async () => {
  const h = harness(async () => {
    throw new Error('timeout');
  });
  h.render().failed('order_existing');
  h.render();
  await h.tick();
  assert.equal(h.render().state.phase, 'VERIFYING');
  await h.tick();
  assert.equal(h.render().state.phase, 'PENDING');
  assert.equal(h.render().retryCheckout, null);
});

for (const status of ['FAILED', 'EXPIRED'])
  test(`${status} unlock requires explicit backend permission`, async () => {
    let result = { status, newCheckoutAllowed: false, retryCheckout: null };
    const h = harness(async () => result);
    h.render().uncertain('order_existing');
    h.render();
    await h.tick();
    assert.equal(h.render().state.phase, 'PENDING');
    result = { ...result, newCheckoutAllowed: true };
    h.foreground();
    h.render();
    await h.tick();
    assert.equal(h.render().state.phase, status);
    assert.match(h.render().state.message, /order_existing/);
    assert.equal(h.timers.size, 0);
  });

test('reconciliation uncertainty continues bounded checks and foreground recovery', async () => {
  const h = harness(async () => ({ status: 'RECOVERY_REQUIRED', recoveryRequired: true }));
  h.render().uncertain('order_existing');
  h.render();
  await h.tick();
  assert.equal(h.render().state.phase, 'PENDING');
  assert.match(h.render().state.message, /Please do not pay again/);
  assert.equal(h.timers.size, 1);
});

test('an old response cannot change a new order or clear the current screen', async () => {
  let finish;
  const h = harness(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  h.render().uncertain('order_old');
  h.render();
  await h.tick();
  h.render().uncertain('order_new');
  h.render();
  finish({ status: 'CONFIRMED', bookingId: 'old-booking' });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(h.render().state.orderId, 'order_new');
  assert.equal(h.confirmed.length, 0);
});

test('foreground refresh joins an in-flight request instead of overlapping gateway checks', async () => {
  let reads = 0,
    finish;
  const h = harness(() => {
    reads++;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  h.render().uncertain('order');
  h.render();
  await h.tick();
  h.foreground();
  h.render();
  await h.tick();
  assert.equal(reads, 1);
  finish({ status: 'CONFIRMED', bookingId: 'booking' });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(h.confirmed.length, 1);
});

test('a verified realtime capture wins before the verification screen and needs no status request', async () => {
  let reads = 0;
  const h = harness(async () => {
    reads++;
    throw new Error('must not poll');
  });
  h.render().verifying('order_fast');
  h.render();
  const booking = {
    id: 'book_fast',
    bookingCode: 'TJS-FAST',
    status: 'ACCEPTED',
    paymentStatus: 'FULLY_PAID',
  };
  h.update({ orderId: 'order_other', status: 'CONFIRMED', bookingId: booking.id, booking });
  assert.equal(h.confirmed.length, 0);
  h.update({ orderId: 'order_fast', status: 'CONFIRMED', bookingId: booking.id, booking });
  assert.equal(h.confirmed[0][0], booking.id);
  assert.equal(h.render().state, null);
  assert.equal(reads, 0);
  assert.equal(h.timers.size, 0);
});

test('verified realtime failure paints failure immediately while ambiguous events cannot unlock', async () => {
  const h = harness(async () => ({ status: 'PENDING', retryCheckout: null }));
  h.render().verifying('order_fast');
  h.render();
  h.update({ orderId: 'order_fast', status: 'FAILED', newCheckoutAllowed: false });
  assert.equal(h.render().state.phase, 'VERIFYING');
  h.update({
    orderId: 'order_fast',
    status: 'FAILED',
    newCheckoutAllowed: true,
    referenceNumber: '123',
  });
  assert.equal(h.render().state.phase, 'FAILED');
  assert.match(h.render().state.message, /safely try again/);
});
