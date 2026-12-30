import Link from 'next/link';

import { FinanceHeading } from '../../../../../src/components/finance/FinanceWorkspaceUi';
import { PaymentsView } from '../../../../../src/components/finance/PaymentsView';

const root = '/admin/finance/transactions/collections';
const methods = [
  { label: 'All collections', value: undefined, href: root },
  { label: 'Online collections', value: 'ONLINE', href: root + '?method=ONLINE' },
  { label: 'Pay at lodge collections', value: 'PAY_AT_LODGE', href: root + '?method=PAY_AT_LODGE' },
];

export default async function CollectionsPage({
  searchParams,
}: {
  searchParams: Promise<{ method?: string }>;
}) {
  const input = (await searchParams).method;
  const method = input === 'ONLINE' || input === 'PAY_AT_LODGE' ? input : undefined;
  return (
    <div className="fin-stack">
      <FinanceHeading
        actions={methods.map((item) => (
          <Link
            key={item.href}
            aria-current={item.value === method ? 'page' : undefined}
            className={item.value === method ? 'fin-btn fin-btn-soft' : 'fin-btn fin-btn-outline'}
            href={item.href}
          >
            {item.label}
          </Link>
        ))}
      >
        Review online gateway receipts and payments recorded by lodges.
      </FinanceHeading>
      <PaymentsView
        key={method ?? 'all'}
        preset={{ method, note: 'Payment amount, collection status and provider reference.' }}
      />
    </div>
  );
}
