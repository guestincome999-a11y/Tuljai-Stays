import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';

function load(file, modules = {}) {
  const exports = {};
  const source = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  runInNewContext(outputText, {
    exports,
    require(name) {
      assert.ok(name in modules, name);
      return modules[name];
    },
  });
  return exports;
}

const policy = load('features/bookings/partialPaymentTerms.ts');
const jsx = (type, props) => (typeof type === 'function' ? type(props) : props.children);
const live = { paymentPolicyText: 'Live policy from Admin' };
const settings = {};
const native = { StyleSheet: { create: (styles) => styles } };
const shared = {
  'react/jsx-runtime': { jsx, jsxs: jsx },
  'react-native': native,
};
const config = { usePaymentConfiguration: () => live };
const { LegalDocument } = load('pilgrim-ui/legal-documents.tsx', {
  ...shared,
  '@expo/vector-icons': {},
  '../features/bookings/partialPaymentTerms': policy,
  '../settings/usePaymentConfiguration': config,
  './components': { ui: {} },
});
const { LegalScreen } = load('v2/features/legal/LegalScreen.tsx', {
  ...shared,
  react: { useMemo: (read) => read() },
  'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
  '../../../features/bookings/partialPaymentTerms': policy,
  '../../../settings/usePaymentConfiguration': config,
  '../../core/config': { useRemoteConfig: () => ({ config: { settings } }) },
  '../../design/theme': { useColors: () => ({}) },
  '../../design/tokens': { space: {}, radius: {} },
  '../../i18n/accountStrings': load('v2/i18n/accountStrings.ts'),
  '../../i18n/language': { useLang: () => ({ t: (pair) => pair.en }) },
  '../../legal/legalDocuments': load('v2/legal/legalDocuments.ts'),
  '../../ui/Icon': {},
  '../../ui/PressableScale': {},
  '../../ui/Text': {},
});

for (const render of [LegalDocument, LegalScreen]) {
  test(render.name + ' shows the applicable policy once in Terms and never in Privacy', () => {
    const terms = render({ kind: 'terms' }).flat(Infinity);
    assert.equal(terms.filter((line) => line === live.paymentPolicyText).length, 1);
    const privacy = render({ kind: 'privacy' }).flat(Infinity);
    assert.ok(!privacy.includes(policy.partialPaymentHeading));
    assert.ok(!privacy.includes(live.paymentPolicyText));
  });
}

test('custom published Terms keep the configured policy and the original document', () => {
  settings.legal_terms = [{ kind: 'paragraph', text: 'Published booking rules' }];
  const terms = LegalScreen({ kind: 'terms' }).flat(Infinity);
  assert.ok(terms.includes('Published booking rules'));
  assert.ok(terms.includes(live.paymentPolicyText));
  assert.equal(settings.legal_terms.length, 1);
});
