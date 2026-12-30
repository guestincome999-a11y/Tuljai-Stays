import type { PropsWithChildren } from 'react';

import { FinanceSubnav } from '../../../../src/components/finance/FinanceSubnav';

const items = [
  { href: '/admin/finance/transactions', label: 'Diary' },
  { href: '/admin/finance/transactions/collections', label: 'Payment Collections' },
  { href: '/admin/finance/transactions/attempts', label: 'Payment Attempts' },
  { href: '/admin/finance/transactions/monitoring', label: 'Collection Monitoring' },
];
export default function TransactionsLayout({ children }: PropsWithChildren) {
  return (
    <FinanceSubnav label="Transaction views" items={items}>
      {children}
    </FinanceSubnav>
  );
}
