import type { PropsWithChildren } from 'react';

import { FinanceSubnav } from '../../../../src/components/finance/FinanceSubnav';

const items = [
  { href: '/admin/finance/commission', label: 'Booking Ledger' },
  { href: '/admin/finance/commission/accounts', label: 'Lodge Accounts' },
  { href: '/admin/finance/commission/payments', label: 'Online Commission Payments' },
  { href: '/admin/finance/commission/receipts', label: 'Settlement Receipts' },
];
export default function CommissionLayout({ children }: PropsWithChildren) {
  return (
    <FinanceSubnav label="Commission views" items={items}>
      {children}
    </FinanceSubnav>
  );
}
