import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export const exampleBank = {
  accountHolderName: 'Test owner',
  bankName: 'Test bank',
  accountNumber: '003456781234',
  confirmAccountNumber: '003456781234',
  ifsc: 'TEST0001234',
  accountType: 'SAVINGS',
};

export function settlementServices(db, access, audit = {}, realtime = {}) {
  const {
    LodgeCommissionFinanceService,
  } = require('../src/modules/lodges/commission-finance.service.ts');
  const {
    SettlementAccountService,
  } = require('../src/modules/lodges/settlement-account.service.ts');
  const { NotificationsService } = require('../src/modules/notifications/notifications.service.ts');
  process.env.SETTLEMENT_ACCOUNT_ENCRYPTION_KEY ??= 'ab'.repeat(32);
  const events = { publishToUser() {}, publishToRole() {}, publishToLodge() {}, ...realtime };
  const notifications = new NotificationsService({ sendPushToUser() {} }, db, events);
  const accounts = new SettlementAccountService(db, notifications);
  const finance = new LodgeCommissionFinanceService(audit, access, db, events, accounts);
  return { notifications, accounts, finance, events };
}

export function manualSettlement(accountRevision, values = {}) {
  return {
    amount: 1,
    paymentMethod: 'BANK_TRANSFER',
    reference: `test-${randomUUID()}`,
    idempotencyKey: randomUUID(),
    accountRevision,
    settlementDate: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
    transferConfirmed: true,
    ...values,
  };
}
