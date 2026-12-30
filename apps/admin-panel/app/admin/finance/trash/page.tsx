import Link from 'next/link';

import { FinanceStyles } from '../../../../src/components/finance/FinanceStyles';
import { FinanceTrash } from '../../../../src/components/finance/FinanceTrash';
import { FinHeader } from '../../../../src/components/finance/FinanceUi';
import { PermissionGate } from '../../../../src/components/PermissionGate';

export default function FinanceTrashPage() {
  return (
    <PermissionGate permission="finance.manage">
      <div className="fin-stack">
        <FinanceStyles />
        <FinHeader
          title="Finance Trash"
          eyebrow="Finance"
          description="Archived test bookings and payouts."
          actions={
            <Link className="fin-btn fin-btn-outline" href="/admin/finance/bookings">
              Back to Bookings Revenue
            </Link>
          }
        />
        <FinanceTrash />
      </div>
    </PermissionGate>
  );
}
