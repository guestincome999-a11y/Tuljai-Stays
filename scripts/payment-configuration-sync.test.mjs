import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { setImmediate } from 'node:timers';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const flush = () => new Promise((resolve) => setImmediate(resolve));

for (const app of ['pilgrim-app', 'owner-app']) {
  test(`${app}: refreshes on startup, checkout, resume and a newer version without duplicate polling`, async () => {
    const path = new URL(`../apps/${app}/src/settings/usePaymentConfiguration.ts`, import.meta.url);
    const effects = [];
    const subscriptions = [];
    const intervalCallbacks = new Map();
    let appStateListener;
    let requests = 0;
    let revision = 1;
    let timerId = 0;
    let rejectFetch = false;
    const AppState = {
      currentState: 'active',
      addEventListener(event, listener) {
        assert.equal(event, 'change');
        assert.equal(appStateListener, undefined);
        appStateListener = listener;
        return {
          remove() {
            appStateListener = undefined;
          },
        };
      },
    };
    const exports = {};
    const context = vm.createContext({
      exports,
      require(name) {
        if (name === 'react')
          return {
            useEffect(effect) {
              effects.push(effect);
            },
            useSyncExternalStore(subscribe, snapshot) {
              subscriptions.push(subscribe(() => {}));
              return snapshot();
            },
          };
        if (name === 'react-native') return { AppState };
        if (name === '../api/client')
          return {
            apiClient: {
              async get(url) {
                assert.equal(url, '/settings/payment-configuration');
                requests++;
                if (rejectFetch) throw new Error('offline');
                return {
                  configurationVersion: revision,
                  partialBookingAdvanceAmount: revision === 1 ? 500 : 700,
                };
              },
            },
          };
        throw new Error(`Unexpected module: ${name}`);
      },
      setInterval(callback, ms) {
        assert.equal(ms, 30000);
        intervalCallbacks.set(++timerId, callback);
        return timerId;
      },
      clearInterval(id) {
        intervalCallbacks.delete(id);
      },
    });
    vm.runInContext(
      ts.transpileModule(readFileSync(path, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS },
      }).outputText,
      context,
    );
    assert.equal(exports.usePaymentConfiguration(), null);
    const unmountRoot = effects.shift()();
    await flush();
    assert.equal(requests, 1);
    assert.equal(exports.usePaymentConfiguration().configurationVersion, 1);
    const unmountCheckout = effects.shift()();
    await flush();
    assert.equal(requests, 2);
    assert.equal(intervalCallbacks.size, 1);
    revision = 2;
    appStateListener('active');
    await flush();
    assert.equal(exports.usePaymentConfiguration().partialBookingAdvanceAmount, 700);
    // Effects from snapshot-only renders are discarded by this hook harness.
    effects.length = 0;
    const before = requests;
    await Promise.all([
      exports.refreshPaymentConfiguration(),
      exports.refreshPaymentConfiguration(),
    ]);
    assert.equal(requests, before + 1);
    AppState.currentState = 'background';
    intervalCallbacks.values().next().value();
    await flush();
    assert.equal(requests, before + 1);
    rejectFetch = true;
    await assert.rejects(exports.refreshPaymentConfiguration(), /offline/);
    assert.equal(exports.usePaymentConfiguration().configurationVersion, 2);
    unmountCheckout();
    assert.equal(intervalCallbacks.size, 1);
    unmountRoot();
    assert.equal(intervalCallbacks.size, 0);
    assert.equal(appStateListener, undefined);
    subscriptions.forEach((unsubscribe) => unsubscribe());
  });
}
