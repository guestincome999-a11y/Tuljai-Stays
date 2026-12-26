import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';

function checkoutRequest() {
  let next = 0;
  let index = 0;
  const refs = [];
  const logs = [];
  const exports = {};
  runInNewContext(
    ts.transpileModule(
      readFileSync(
        new URL('../src/features/bookings/useCheckoutRequest.ts', import.meta.url),
        'utf8',
      ),
      { compilerOptions: { module: ts.ModuleKind.CommonJS } },
    ).outputText,
    {
      exports,
      performance,
      require(name) {
        return {
          react: { useRef: (initial) => (refs[index++] ??= { current: initial }), useEffect() {} },
          './checkout-attempt': { newCheckoutAttemptKey: () => 'request_' + ++next },
          './payment-outcome': { paymentTiming: (...event) => logs.push(event) },
        }[name];
      },
    },
  );
  return {
    render: () => {
      index = 0;
      return exports.useCheckoutRequest();
    },
    logs,
  };
}

test('taps and network retries share the same checkout request key across renders', () => {
  const h = checkoutRequest();
  const key = h.render().key('same-stay-online');
  assert.equal(h.render().key('same-stay-online'), key);
  assert.equal(h.logs[0][4], key);
});

test('explicit restart and booking a different selection create a new attempt key', () => {
  const { render } = checkoutRequest();
  const first = render().key('first-stay');
  const second = render().key('next-stay');
  assert.notEqual(first, second);
  render().reset();
  assert.notEqual(render().key('next-stay'), second);
});

for (const [path, tap] of [
  ['../src/v2/features/booking/BookingScreen.tsx', 'async function performSubmit'],
  ['../src/pilgrim-ui/screens/PilgrimCheckoutScreen.tsx', 'async function performConfirmation'],
]) {
  test(path + ' opens Razorpay only after preparing the requested mode and order', () => {
    const code = readFileSync(new URL(path, import.meta.url), 'utf8');
    const submit = code.slice(code.indexOf(tap));
    assert.doesNotMatch(submit, /restorePendingPayment|releasePrepaidHold/);
    assert.doesNotMatch(code, /setTimeout|useReadyPayment/);
    assert.match(
      submit,
      /await holdPrepaidRoom[\s\S]+await preparePrepaidIntent[\s\S]+await rememberPendingPayment[\s\S]+await (?:openRazorpay|RazorpayCheckout.open)/,
    );
    assert.match(
      submit,
      /checkout_callback_received[\s\S]+resolution.verifying[\s\S]+await confirmPrepaidBooking/,
    );
  });
}
