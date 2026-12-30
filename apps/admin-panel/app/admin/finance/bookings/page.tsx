import Link from 'next/link';

import { FinanceBookings } from '../../../../src/components/finance/FinanceBookings';
import { FinanceHeading } from '../../../../src/components/finance/FinanceWorkspaceUi';

export default async function BookingRevenuePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const value = (key: string) => (typeof params[key] === 'string' ? params[key] : undefined);
  const payout = value('view') === 'payout';
  return (
    <div className="fin-stack">
      <FinanceHeading
        actions={
          <>
            <Link
              className="fin-btn fin-btn-outline"
              href={payout ? '/admin/finance/settlements' : '/admin/finance/bookings/lodges'}
            >
              {payout ? 'Back to Owner Settlements' : 'Lodge Revenue'}
            </Link>
            <Link className="fin-btn fin-btn-text" href="/admin/finance/trash">
              Finance Trash
            </Link>
          </>
        }
      >
        {payout
          ? 'Trace this lodge’s outstanding balance to individual bookings.'
          : 'Review booking totals, payments and amounts owed to lodges.'}
      </FinanceHeading>
      <FinanceBookings
        initial={{
          lodgeId: value('lodgeId'),
          startDate: value('startDate'),
          endDate: value('endDate'),
          receivableOnly: payout || undefined,
        }}
        variant={payout ? 'payout' : 'revenue'}
      />
    </div>
  );
}
