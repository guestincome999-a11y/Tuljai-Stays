import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';

function load(path, deps = {}, globals = {}) {
  const exports = {};
  runInNewContext(
    ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText,
    { exports, require: (name) => deps[name], ...globals },
  );
  return exports;
}
const policy = load('../src/pilgrim-ui/booking-pass-policy.ts');
const booking = {
  id: 'booking',
  bookingCode: 'TJS-LIVE',
  status: 'confirmed',
  paymentStatus: 'Paid',
  qrReady: true,
  checkOutDate: '2035-12-19',
  updatedAt: '2026-12-18T00:00:00Z',
};
const payload = (b = booking) => ({
  bookingId: b.id,
  bookingCode: b.bookingCode,
  status: 'ACTIVE',
  expiresAt: '2035-12-19T23:59:59Z',
  qrPayload: 'synthetic-signed-pass',
});
function harness(read) {
  const slots = [],
    effects = [],
    timers = new Map();
  let index = 0,
    sequence = 0,
    selected = booking,
    foreground;
  const react = {
    useState(initial) {
      const id = index++;
      if (!(id in slots)) slots[id] = initial;
      return [
        slots[id],
        (v) => {
          slots[id] = typeof v === 'function' ? v(slots[id]) : v;
        },
      ];
    },
    useRef(initial) {
      return (slots[index++] ??= { current: initial });
    },
    useCallback(fn, deps) {
      const id = index++,
        prior = slots[id];
      if (!prior || deps.some((v, i) => v !== prior.deps[i])) slots[id] = { fn, deps };
      return slots[id].fn;
    },
    useEffect(fn, deps) {
      const id = index++,
        prior = slots[id];
      if (!prior || deps.some((v, i) => v !== prior.deps[i]))
        effects.push(() => {
          prior?.cleanup?.();
          slots[id] = { deps, cleanup: fn() };
        });
    },
  };
  const hook = load(
    '../src/pilgrim-ui/useBookingPass.ts',
    {
      react,
      'react-native': {
        AppState: {
          addEventListener: (_event, fn) => {
            foreground = fn;
            return { remove() {} };
          },
        },
      },
      '../features/bookings/api/booking-qr-api': { getBookingQrMetadata: read },
      './booking-pass-policy': policy,
    },
    {
      setTimeout: (fn, delay) => {
        const id = ++sequence;
        timers.set(id, { fn, delay });
        return id;
      },
      clearTimeout: (id) => timers.delete(id),
    },
  ).useBookingPass;
  const render = (next = selected) => {
    selected = next;
    index = 0;
    const value = hook(selected);
    while (effects.length) effects.shift()();
    return value;
  };
  render();
  return {
    render,
    timers,
    foreground: () => foreground('active'),
    flush: async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
      return render();
    },
  };
}
test('unchanged booking snapshots do not restart QR loading or clear a verified pass', async () => {
  let reads = 0,
    finish;
  const h = harness(() => {
    reads++;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  h.render({ ...booking });
  h.render({ ...booking });
  assert.equal(reads, 1);
  finish(payload());
  await h.flush();
  assert.equal(h.render().payload.bookingId, booking.id);
  h.render({ ...booking });
  assert.equal(reads, 1);
  assert.equal(h.render().payload.bookingId, booking.id);
});
test('a hung QR request becomes retryable and cannot overwrite the retry result', async () => {
  const finishes = [];
  const h = harness(() => new Promise((resolve) => finishes.push(resolve)));
  const timer = [...h.timers.values()][0];
  assert.equal(timer.delay, 18000);
  timer.fn();
  assert.equal(h.render().loading, false);
  assert.equal(h.render().error, true);
  h.render().reload();
  h.render();
  finishes[1](payload());
  await h.flush();
  assert.equal(h.render().payload.bookingId, booking.id);
  finishes[0]({ ...payload(), qrPayload: 'stale' });
  await h.flush();
  assert.equal(h.render().payload.qrPayload, 'synthetic-signed-pass');
});
test('a QR response cannot cross booking identities or survive cancellation', async () => {
  const finishes = new Map();
  const h = harness((id) => new Promise((resolve) => finishes.set(id, resolve)));
  const other = { ...booking, id: 'other', bookingCode: 'TJS-OTHER' };
  h.render(other);
  finishes.get(booking.id)(payload());
  await h.flush();
  assert.equal(h.render().payload, null);
  finishes.get(other.id)(payload(other));
  await h.flush();
  assert.equal(h.render().payload.bookingId, other.id);
  h.render({ ...other, status: 'cancelled', qrReady: false });
  assert.equal(h.render().payload, null);
});
test('a mismatched or inactive server payload is never rendered', async () => {
  const h = harness(async () => ({ ...payload(), bookingId: 'wrong', status: 'REVOKED' }));
  await h.flush();
  assert.equal(h.render().payload, null);
  assert.equal(h.render().error, true);
});
test(
  'opening a pass does not wait for unrelated booking-history refresh',
  { timeout: 1000 },
  async () => {
    const source = readFileSync(
      new URL('../src/pilgrim-ui/screens/PilgrimBookingDetailScreen.tsx', import.meta.url),
      'utf8',
    );
    const ast = ts.createSourceFile(
      'detail.tsx',
      source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    let fn;
    const visit = (node) => {
      if (ts.isFunctionDeclaration(node) && node.name?.text === 'openStayPass')
        fn = node.getText(ast);
      ts.forEachChild(node, visit);
    };
    visit(ast);
    let opened,
      busy,
      refreshes = 0;
    const exports = {};
    runInNewContext(`${fn};exports.run=openStayPass;`, {
      exports,
      passBusy: false,
      setPassBusy: (v) => {
        busy = v;
      },
      currentBookingId: booking.id,
      getBookingQrMetadata: async (id) => assert.equal(id, booking.id),
      refresh: () => {
        refreshes++;
        return new Promise(() => {});
      },
      router: {
        push: (v) => {
          opened = v;
        },
      },
      Alert: { alert: () => assert.fail('must open') },
      t: (x) => x,
      getApiErrorMessage: String,
    });
    await exports.run();
    assert.equal(opened.params.bookingId, booking.id);
    assert.equal(busy, false);
    assert.equal(refreshes, 1);
  },
);
test('booking history shares lodge lookups within a refresh without keeping stale context', async () => {
  let reads = 0,
    version = 1;
  const rows = Array.from({ length: 40 }, (_, i) => ({
    id: String(i),
    lodgeId: `lodge${i % 2}`,
    roomTypeId: 'type',
  }));
  const api = load('../src/features/bookings/api/bookings-api.ts', {
    '../../../api/client': { apiClient: { get: async () => rows } },
    '../checkout-attempt': {},
    '../../lodges/api/lodge-discovery-api': {
      getLodgeDetails: async () => {
        reads++;
        return { name: `Live ${version}` };
      },
      listLodgePhotos: async () => {
        reads++;
        return [];
      },
      listLodgeRoomTypes: async () => {
        reads++;
        return [{ id: 'type', name: 'Twin' }];
      },
    },
  });
  const first = await api.listMyBookings();
  assert.equal(first.length, 40);
  assert.equal(reads, 6);
  assert.equal(first[0].roomTypeName, 'Twin');
  version = 2;
  const second = await api.listMyBookings();
  assert.equal(reads, 12);
  assert.equal(second[0].lodgeName, 'Live 2');
});
