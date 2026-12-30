import { FinanceBookingDetails } from '../../../../../src/components/finance/FinanceBookings';

export default async function BookingFinancialDetailsPage({
  params,
}: {
  params: Promise<{ bookingId: string }>;
}) {
  const { bookingId } = await params;
  return <FinanceBookingDetails bookingId={bookingId} />;
}
