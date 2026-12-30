import { LodgeCommissionAccount } from '../../../../../../src/components/finance/LodgeCommissionAccount';

export default async function CommissionAccountPage({
  params,
}: {
  params: Promise<{ lodgeId: string }>;
}) {
  const { lodgeId } = await params;
  return <LodgeCommissionAccount lodgeId={lodgeId} />;
}
