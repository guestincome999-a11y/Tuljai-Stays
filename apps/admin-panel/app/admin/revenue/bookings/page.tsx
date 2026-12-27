import Link from 'next/link';

import { FinanceStyles } from '../../../../src/components/finance/FinanceStyles';
import { FinHeader } from '../../../../src/components/finance/FinanceUi';
import { LodgeRevenueLedger } from '../../../../src/components/finance/LodgeRevenueLedger';
import { PermissionGate } from '../../../../src/components/PermissionGate';

export default async function RevenueBookingBreakdown({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const value = (key: string) => (typeof params[key] === 'string' ? params[key] : undefined);
  const lodgeId = value('lodgeId');
  const startDate = value('startDate');
  const endDate = value('endDate');
  return (
    <PermissionGate permission="finance.view">
      <div className="fin-stack">
        <FinanceStyles />
        <FinHeader
          title="Booking financial breakdown"
          eyebrow="Revenue Payable to Lodge"
          description="Trace receipts, commission, refunds, adjustments and settlements to their original bookings and ledger entries."
          actions={
            <Link className="fin-btn fin-btn-soft" href="/admin/revenue">
              Back to revenue
            </Link>
          }
        />
        <LodgeRevenueLedger
          key={[lodgeId, startDate, endDate].join(':')}
          lodgeId={lodgeId}
          initialStartDate={startDate}
          initialEndDate={endDate}
          initialExpanded
          watchSettlements
        />
      </div>
    </PermissionGate>
  );
}
