import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const fixture = {
  fullOnlineEnabled: true,
  payAtLodgeEnabled: true,
  partialBookingEnabled: false,
  partialBookingAdvanceAmount: 500,
  partialBookingNonRefundable: true,
  paymentPolicyText: 'The booking advance is non-refundable for voluntary pilgrim cancellations.',
  paymentPolicyVersion: 1,
  configurationVersion: 3,
  updatedAt: '2026-12-20T10:00:00Z',
  updatedBy: 'admin',
};
const tick = () => delay(0);
const jsx = (type, props) => ({ type, props });
function nodes(node) {
  if (!node || typeof node !== 'object') return [];
  return [node, ...[node.props?.children].flat().flatMap(nodes)];
}
function load(relative, imports) {
  const exports = {};
  runInNewContext(
    ts.transpileModule(readFileSync(new URL(relative, import.meta.url), 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText,
    {
      exports,
      require(name) {
        assert.ok(name in imports, `Unexpected import: ${name}`);
        return imports[name];
      },
    },
  );
  return exports;
}
function harness({ get, request = async () => fixture, canManage = true }) {
  const slots = [];
  const effects = [];
  let index = 0;
  const react = {
    useState(initial) {
      const id = index++;
      if (!(id in slots)) slots[id] = initial;
      return [
        slots[id],
        (next) => {
          slots[id] = typeof next === 'function' ? next(slots[id]) : next;
        },
      ];
    },
    useCallback(fn, deps) {
      const id = index++;
      if (!slots[id] || deps.some((value, i) => value !== slots[id].deps[i]))
        slots[id] = { fn, deps };
      return slots[id].fn;
    },
    useEffect(fn, deps) {
      const id = index++;
      if (!slots[id] || deps.some((value, i) => value !== slots[id].deps[i])) {
        effects.push(fn);
        slots[id] = { deps };
      }
    },
  };
  const component = load('../src/components/finance/PaymentManagement.tsx', {
    react,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '@tuljai/utils': { isApplicationError: (error) => Boolean(error?.details) },
    '../../api/client': { apiClient: { get, request } },
    '../../auth/AdminAuthProvider': {
      useAdminAuth: () => ({ permissions: canManage ? ['settings.manage'] : [] }),
    },
    '../../permissions/permissions': {
      hasPermission: (permissions, permission) => permissions.includes(permission),
    },
    './PaymentManagement.module.css': {},
  });
  return {
    render() {
      index = 0;
      const result = nodes(component.PaymentManagement());
      while (effects.length) effects.shift()();
      return result;
    },
  };
}

test('Finance Overview renders payment management directly alongside its finance sections', () => {
  const component = load('../app/admin/finance/page.tsx', {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'next/link': 'Link',
    '../../../src/components/finance/FinanceStyles': { FinanceStyles: 'Styles' },
    '../../../src/components/finance/FinanceUi': Object.fromEntries(
      ['FinHeader', 'FinIcon', 'FinKv', 'FinPanel', 'FinPill'].map((name) => [name, name]),
    ),
    '../../../src/components/finance/PaymentManagement': { PaymentManagement: 'PaymentManagement' },
    '../../../src/components/PermissionGate': { PermissionGate: 'PermissionGate' },
  });
  assert.equal(
    nodes(component.default()).filter((node) => node.type === 'PaymentManagement').length,
    1,
  );
});

test('all three switches stay visible and editable if audit history fails', async () => {
  const h = harness({
    get: async (url) => {
      if (url.endsWith('/history')) throw new Error('History unavailable');
      return fixture;
    },
  });
  assert.equal(h.render().filter((node) => node.props?.role === 'switch').length, 3);
  await tick();
  const switches = h.render().filter((node) => node.props?.role === 'switch');
  assert.deepEqual(
    switches.map((node) => node.props['aria-label']),
    [
      'Full Online Payment',
      'Pay at Lodge',
      'Partial Booking Payment',
      'Set off partial payment against TJS commission',
    ],
  );
  assert.ok(switches.every((node) => node.props.disabled === false));
  assert.ok(
    h
      .render()
      .some(
        (node) => node.props?.role === 'alert' && String(node.props.children).includes('history'),
      ),
  );
});

test('an undeployed backend keeps three disabled controls visible, ends loading and supports retry', async () => {
  let available = false;
  const h = harness({
    get: async (url) => {
      if (url.endsWith('/history')) return [];
      if (!available) throw { details: { statusCode: 404 } };
      return fixture;
    },
  });
  h.render();
  await tick();
  let tree = h.render();
  assert.equal(tree.filter((node) => node.props?.role === 'switch').length, 3);
  assert.ok(
    tree.filter((node) => node.props?.role === 'switch').every((node) => node.props.disabled),
  );
  assert.ok(
    tree.some(
      (node) => node.props?.role === 'alert' && String(node.props.children).includes('deployed'),
    ),
  );
  assert.ok(
    !tree.some(
      (node) => node.props?.role === 'status' && String(node.props.children).includes('Loading'),
    ),
  );
  available = true;
  tree.find((node) => node.type === 'button' && node.props.children === 'Refresh').props.onClick();
  await tick();
  tree = h.render();
  assert.ok(
    tree.filter((node) => node.props?.role === 'switch').every((node) => !node.props.disabled),
  );
});

test('partial switch changes independently and saves the backend configuration version', async () => {
  const calls = [];
  const h = harness({
    get: async (url) => (url.endsWith('/history') ? [] : { ...fixture, fullOnlineEnabled: false }),
    request: async (url, options) => {
      calls.push({ url, options });
      return { ...fixture, ...options.body, configurationVersion: 4 };
    },
  });
  h.render();
  await tick();
  h.render()
    .find((node) => node.props?.['aria-label'] === 'Partial Booking Payment')
    .props.onClick();
  const switches = h.render().filter((node) => node.props?.role === 'switch');
  assert.deepEqual(
    switches.map((node) => node.props['aria-checked']),
    [false, true, true, false],
  );
  switches
    .find((node) => node.props['aria-label'] === 'Set off partial payment against TJS commission')
    .props.onClick();
  const reason = h.render().find((node) => node.type === 'input' && node.props.maxLength === 500);
  reason.props.onChange({ target: { value: 'Enable advance bookings' } });
  const save = h
    .render()
    .find((node) => node.type === 'button' && node.props.children === 'Save Changes');
  assert.equal(save.props.disabled, false);
  save.props.onClick();
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/admin/payment-configuration');
  const body = calls[0].options.body;
  assert.equal(body.configurationVersion, 3);
  assert.equal(body.partialBookingEnabled, true);
  assert.equal(body.partialCommissionSetOffEnabled, true);
  assert.equal(body.fullOnlineEnabled, false);
  assert.equal(body.payAtLodgeEnabled, true);
  assert.equal(body.partialBookingNonRefundable, true);
  assert.ok(
    h
      .render()
      .some(
        (node) => node.props?.role === 'status' && String(node.props.children).includes('saved'),
      ),
  );
});

test('a finance viewer cannot toggle or save payment modes', async () => {
  let writes = 0;
  const h = harness({
    canManage: false,
    get: async () => fixture,
    request: async () => {
      writes++;
      return fixture;
    },
  });
  h.render();
  await tick();
  const tree = h.render();
  assert.ok(
    tree.filter((node) => node.props?.role === 'switch').every((node) => node.props.disabled),
  );
  tree
    .find((node) => node.type === 'button' && node.props.children === 'Save Changes')
    .props.onClick();
  await tick();
  assert.equal(writes, 0);
});
