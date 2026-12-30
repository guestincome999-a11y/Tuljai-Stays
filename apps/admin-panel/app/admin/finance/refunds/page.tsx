import { RefundsView } from '../../../../src/components/finance/RefundsView';

export default async function RefundsPage({
  searchParams,
}: {
  searchParams: Promise<{ refundId?: string | string[] }>;
}) {
  const { refundId } = await searchParams;
  return (
    <RefundsView
      key={typeof refundId === 'string' ? refundId : ''}
      initialRefundId={typeof refundId === 'string' ? refundId : undefined}
    />
  );
}
