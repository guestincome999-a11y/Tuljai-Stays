import type { Booking } from '@tuljai/types';
import { View } from 'react-native';
import { Text } from 'react-native-paper';

function rupees(value: number | string | null | undefined) {
  return `₹${Number(value ?? 0).toLocaleString('en-IN')}`;
}

export function PartialBookingAmounts({ booking }: { booking: Booking }) {
  if (booking.paymentSnapshot?.mode !== 'PARTIAL') return null;
  const finance = booking.partialFinance;
  return (
    <View>
      <Text>Total booking value {rupees(booking.totalAmount)}</Text>
      <Text>Advance paid online {rupees(booking.advanceAmount)}</Text>
      {finance ? (
        <>
          <Text>TJS commission {rupees(finance.commissionAmount)}</Text>
          <Text>Commission set off {rupees(finance.commissionSetOff)}</Text>
          <Text>Commission payable {rupees(finance.outstandingCommission)}</Text>
          <Text>Lodge revenue collected {rupees(finance.lodgeRevenueCollected)}</Text>
          <Text>Lodge settlement payable {rupees(finance.lodgeSettlementPayable)}</Text>
          <Text>Net lodge entitlement {rupees(finance.netLodgeEntitlement)}</Text>
        </>
      ) : null}
    </View>
  );
}
