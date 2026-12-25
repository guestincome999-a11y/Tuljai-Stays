import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
test('payment conflicts never masquerade as lack of rooms', () => {
  const source = readFileSync(new URL('../src/v2/core/booking.ts', import.meta.url), 'utf8');
  const exports = {};
  vm.runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    { exports, Error, require: () => ({}) },
  );
  const conflict = (message) => Object.assign(new Error(message), { details: { statusCode: 409 } });
  assert.equal(
    exports.isRoomFullError(conflict('Room type is not available for the selected dates')),
    true,
  );
  assert.equal(exports.isRoomFullError(conflict('Room type is no longer available')), true);
  assert.equal(
    exports.isRoomFullError(
      conflict('Your payment is still being verified. Please do not make another payment.'),
    ),
    false,
  );
  assert.equal(
    exports.isRoomFullError(
      conflict('Gateway order amount or currency does not match this attempt'),
    ),
    false,
  );
  assert.equal(exports.isRoomFullError(conflict('Payment mode changed; create a new hold')), false);
});

function harness() {
  let index = 0,
    key = null,
    prepare = async () => null;
  const slots = [],
    effects = [];
  const react = {
    useRef(value) {
      const i = index++;
      return (slots[i] ??= { current: value });
    },
    useState(value) {
      const i = index++;
      if (!(i in slots)) slots[i] = value;
      return [
        slots[i],
        (next) => {
          slots[i] = typeof next === 'function' ? next(slots[i]) : next;
        },
      ];
    },
    useEffect(run, deps) {
      const i = index++;
      const prior = slots[i];
      if (!prior || deps.some((v, n) => !Object.is(v, prior.deps[n]))) {
        prior?.cleanup?.();
        slots[i] = { deps };
        effects.push(() => {
          slots[i].cleanup = run();
        });
      }
    },
  };
  const exports = {};
  vm.runInNewContext(
    ts.transpileModule(
      readFileSync(new URL('../src/features/bookings/useReadyPayment.ts', import.meta.url), 'utf8'),
      { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
    ).outputText,
    { exports, Error, require: (name) => (name === 'react' ? react : require(name)) },
  );
  const render = () => {
    index = 0;
    const result = exports.useReadyPayment(key, prepare);
    while (effects.length) effects.shift()();
    return result;
  };
  return {
    render,
    set(next, run) {
      key = next;
      prepare = run;
      return render();
    },
    async flush() {
      for (let i = 0; i < 15; i++) await Promise.resolve();
      return render();
    },
  };
}

test('Pay readiness requires durable preparation and immediately invalidates changed inputs', async () => {
  const h = harness();
  let finish;
  const work = new Promise((resolve) => {
    finish = resolve;
  });
  assert.equal(h.set('stay-and-guest-A', () => work).ready, null);
  finish({ orderId: 'order-A' });
  assert.equal((await h.flush()).ready.orderId, 'order-A');
  assert.equal(h.set('stay-and-guest-B', async () => ({ orderId: 'order-B' })).ready, null);
  assert.equal((await h.flush()).ready.orderId, 'order-B');
});

test('guest edits serialize preparation so an older request cannot overwrite the latest snapshot', async () => {
  const h = harness();
  let finish;
  const persisted = [];
  h.set(
    'A',
    () =>
      new Promise((resolve) => {
        finish = () => {
          persisted.push('A');
          resolve('A');
        };
      }),
  );
  await h.flush();
  h.set('B', async () => {
    persisted.push('B');
    return 'B';
  });
  assert.deepEqual(persisted, []);
  finish();
  assert.equal((await h.flush()).ready, 'B');
  assert.deepEqual(persisted, ['A', 'B']);
});

test('preparation failure cannot enable Pay and retry must finish before becoming ready', async () => {
  const h = harness();
  let attempt = 0;
  h.set('A', async () => {
    if (++attempt === 1) throw new Error('Offline');
    return 'ready';
  });
  let state = await h.flush();
  assert.equal(state.ready, null);
  assert.equal(state.error, 'Offline');
  state.retry();
  h.render();
  state = await h.flush();
  assert.equal(state.ready, 'ready');
  assert.equal(state.error, null);
});
