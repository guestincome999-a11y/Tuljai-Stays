import { EmptyState } from '@tuljai/ui';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import {
  ActivityIndicator,
  Button,
  Card,
  Chip,
  Snackbar,
  Text,
  useTheme,
} from 'react-native-paper';

import { FormErrorBanner } from '../../../components/FormErrorBanner';
import { radius, spacing } from '../../../owner-ui/theme';
import { collectPayAtLodge } from '../../checkin/api/checkin-api';
import { listGuestRegisters } from '../../checkin/api/checkin-api';
import { RejectBookingModal } from '../components/RejectBookingModal';
import { useOwnerBookingDetail } from '../hooks/useOwnerBookingDetail';
import { useOwnerBookingActions } from '../hooks/useOwnerBookings';
import {
  canOwnerRespond,
  formatCheckOut,
  formatDateKey,
  getCheckInStatusLabel,
  getGuestSummary,
  getPaymentLabel,
  getPaymentMethodLabel,
  getRoomRequirement,
  getStatusLabel,
  isPrepaidBooking,
} from '../utils/booking-display';

export function OwnerBookingDetailScreen() {
  const params = useLocalSearchParams<{ id?: string; readOnly?: string }>();
  const readOnly = params.readOnly === 'true';
  const bookingId = typeof params.id === 'string' ? params.id : null;
  const detail = useOwnerBookingDetail(bookingId);
  const router = useRouter();
  const theme = useTheme();
  const [rejectVisible, setRejectVisible] = useState(false);
  const [collecting, setCollecting] = useState(false);
  const [collectionError, setCollectionError] = useState<string | null>(null);
  const [registerId, setRegisterId] = useState<string | null>(null);
  const actions = useOwnerBookingActions(() => {
    void detail.refresh();
    setRejectVisible(false);
  });
  const booking = detail.data;

  useEffect(() => {
    if (!booking || !['CHECKED_IN', 'CHECKED_OUT', 'COMPLETED'].includes(booking.status)) {
      setRegisterId(null);
      return;
    }

    let mounted = true;
    const bookingCode = booking.bookingCode;

    async function loadRegisterId() {
      const response = await listGuestRegisters({
        bookingCode,
        limit: 1,
        page: 1,
      }).catch(() => null);

      if (mounted) {
        setRegisterId(response?.items[0]?.id ?? null);
      }
    }

    void loadRegisterId();

    return () => {
      mounted = false;
    };
  }, [booking]);

  if (detail.isLoading) {
    return (
      <View style={[styles.center, { backgroundColor: theme.colors.background }]}>
        <ActivityIndicator animating size="large" />
      </View>
    );
  }

  if (!booking) {
    return (
      <View style={[styles.center, { backgroundColor: theme.colors.background }]}>
        <EmptyState
          title="Booking unavailable"
          description={detail.errorMessage ?? 'This booking could not be opened.'}
          actionLabel="Retry"
          onActionPress={() => {
            void detail.refresh();
          }}
        />
      </View>
    );
  }

  const canRespond = !readOnly && canOwnerRespond(booking);
  const isPrepaid = isPrepaidBooking(booking);
  const isAwaitingOnlinePayment =
    booking.status === 'PENDING_OWNER_APPROVAL' && !canRespond && !isPrepaid;
  const totalAmount = Number(booking.totalAmount);

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <ScrollView
        contentContainerStyle={styles.screen}
        refreshControl={
          <RefreshControl
            onRefresh={() => {
              void detail.refresh();
            }}
            refreshing={detail.isRefreshing}
            tintColor={theme.colors.primary}
          />
        }
      >
        <Card mode="contained" style={styles.card}>
          <Card.Content style={styles.cardContent}>
            <View style={styles.header}>
              <View style={styles.titleBlock}>
                <Text variant="headlineSmall">{booking.guestName}</Text>
                <Text style={{ color: theme.colors.onSurfaceVariant }} variant="bodyMedium">
                  Booking ID: {booking.bookingCode}
                </Text>
              </View>
              <Chip>{getStatusLabel(booking)}</Chip>
            </View>
            <Text variant="bodyMedium">Check-in: {formatDateKey(booking.checkInDate)}</Text>
            <Text variant="bodyMedium">Check-out: {formatCheckOut(booking)}</Text>
            <Text variant="bodyMedium">
              Guests: {booking.totalGuests} ({getGuestSummary(booking)})
            </Text>
            <Text variant="bodyMedium">
              Room requirement: {getRoomRequirement(booking)}
              {booking.roomNumber ? ` (Room ${booking.roomNumber})` : ''}
            </Text>
            <Text variant="bodyMedium">Number of rooms: 1</Text>
            <Text variant="titleSmall">Tuljai Stays booking{readOnly ? ' · Read-only' : ''}</Text>
            <Text variant="bodyMedium">
              Special requirements: {booking.specialRequest ?? 'None'}
            </Text>
            <Text variant="bodyMedium">Check-in status: {getCheckInStatusLabel(booking)}</Text>
            <Text style={{ color: theme.colors.onSurfaceVariant }} variant="bodySmall">
              Booking dates can only be changed by Tuljai Stays admin on the guest&apos;s request.
            </Text>
            {canRespond && booking.ownerResponseDeadline ? (
              <Text style={{ color: theme.colors.primary }} variant="bodySmall">
                Respond by {new Date(booking.ownerResponseDeadline).toLocaleString('en-IN')}
              </Text>
            ) : null}
          </Card.Content>
        </Card>

        <Card mode="outlined" style={styles.card}>
          <Card.Content style={styles.cardContent}>
            <Text variant="titleMedium">Payment</Text>
            <Text style={{ color: theme.colors.primary }} variant="titleSmall">
              {booking.paymentSnapshot?.mode === 'PARTIAL'
                ? 'Partial booking'
                : getPaymentMethodLabel(booking.paymentStatus)}
            </Text>
            <Text variant="bodyMedium">
              Status:{' '}
              {booking.paymentSnapshot?.mode === 'PARTIAL'
                ? booking.paymentStatus === 'FULLY_PAID'
                  ? 'Fully paid (advance and lodge collection)'
                  : 'Partially paid'
                : getPaymentLabel(booking.paymentStatus)}
            </Text>
            {booking.totalAmount && Number.isFinite(totalAmount) ? (
              <Text variant="bodyMedium">
                Total: Rs. {totalAmount.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
              </Text>
            ) : null}
            {booking.paymentSnapshot?.mode === 'PARTIAL' ? (
              <View>
                <Text variant="titleMedium">PAYMENT DETAILS</Text>
                <Text>
                  Advance paid online: ₹{Number(booking.advanceAmount ?? 0).toLocaleString('en-IN')}
                </Text>
                <Text variant="titleLarge">
                  REMAINING AMOUNT TO COLLECT: ₹
                  {Number(booking.balanceAmount ?? 0).toLocaleString('en-IN')}
                </Text>
                <Text>
                  Collection:{' '}
                  {booking.payAtLodgeCollectedAt
                    ? `Collected ${new Date(booking.payAtLodgeCollectedAt).toLocaleString('en-IN')}`
                    : booking.status === 'CANCELLED'
                      ? 'Cancelled'
                      : 'Pending'}
                </Text>
              </View>
            ) : booking.paymentStatus === 'PAY_AT_LODGE' ? (
              <Text>
                Payable at lodge: ₹
                {Number(booking.balanceAmount ?? booking.totalAmount ?? 0).toLocaleString('en-IN')}
              </Text>
            ) : null}
            {!readOnly &&
            booking.status === 'CHECKED_IN' &&
            !booking.payAtLodgeCollectedAt &&
            ['PAY_AT_LODGE', 'ADVANCE_PAID'].includes(booking.paymentStatus) &&
            Number(booking.balanceAmount ?? booking.totalAmount ?? 0) > 0 ? (
              <Button
                loading={collecting}
                disabled={collecting}
                mode="contained"
                onPress={() =>
                  Alert.alert(
                    'Confirm collection',
                    `Confirm receipt of ₹${Number(booking.balanceAmount ?? booking.totalAmount).toLocaleString('en-IN')} at the lodge?`,
                    [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'Confirm collected',
                        onPress: () => {
                          if (collecting) return;
                          setCollecting(true);
                          setCollectionError(null);
                          void collectPayAtLodge(
                            booking.id,
                            booking.balanceAmount ?? booking.totalAmount ?? '0',
                          )
                            .then(() => detail.refresh())
                            .catch((error: unknown) =>
                              setCollectionError(
                                error instanceof Error
                                  ? error.message
                                  : 'Collection failed. Refresh and retry.',
                              ),
                            )
                            .finally(() => setCollecting(false));
                        },
                      },
                    ],
                  )
                }
              >
                {booking.paymentSnapshot?.mode === 'PARTIAL'
                  ? 'Mark Remaining Amount as Collected'
                  : 'Mark Payment as Collected'}
              </Button>
            ) : null}
            {collectionError ? <FormErrorBanner message={collectionError} /> : null}
            {isPrepaid ? (
              <Text variant="bodyMedium">
                Prepaid booking. A room is assigned automatically based on availability, so it needs
                no approval and cannot be rejected or cancelled from here.
              </Text>
            ) : null}
            {canRespond ? (
              <Text variant="bodyMedium">
                Pay at lodge booking. Accept or reject this request, then collect payment at the
                lodge.
              </Text>
            ) : null}
            {isAwaitingOnlinePayment ? (
              <Text variant="bodyMedium">Waiting for the guest&apos;s online payment.</Text>
            ) : null}
          </Card.Content>
        </Card>

        {booking.guests.length > 0 ? (
          <Card mode="outlined" style={styles.card}>
            <Card.Content style={styles.cardContent}>
              <Text variant="titleMedium">Guests</Text>
              {booking.guests.map((guest) => (
                <Text key={guest.id} variant="bodyMedium">
                  {guest.fullName}
                  {guest.age ? `, ${guest.age}` : ''}
                  {guest.isPrimaryGuest ? ' (primary)' : ''}
                </Text>
              ))}
            </Card.Content>
          </Card>
        ) : null}

        <Card mode="outlined" style={styles.card}>
          <Card.Content style={styles.cardContent}>
            <Text variant="titleMedium">Privacy</Text>
            {['CHECKED_IN', 'CHECKED_OUT', 'COMPLETED'].includes(booking.status) ? (
              <>
                <Text variant="bodyMedium">Phone: {booking.guestPhone ?? 'Not provided'}</Text>
                <Text variant="bodyMedium">
                  Alternate: {booking.alternatePhone ?? 'Not provided'}
                </Text>
                <Text variant="bodyMedium">Address: {booking.guestAddress ?? 'Not provided'}</Text>
                <Text variant="bodyMedium">Guest ID details are available in Guest Register.</Text>
                {registerId && !readOnly ? (
                  <Button
                    accessibilityHint="Opens the verified guest register for this booking."
                    accessibilityLabel={`Open guest register for booking ${booking.bookingCode}`}
                    mode="contained-tonal"
                    onPress={() =>
                      router.push({ pathname: '/(app)/register/[id]', params: { id: registerId } })
                    }
                  >
                    Open Guest Register
                  </Button>
                ) : null}
              </>
            ) : (
              <Text variant="bodyMedium">
                Contact details and ID details remain hidden until QR check-in is completed.
              </Text>
            )}
          </Card.Content>
        </Card>

        <Card mode="outlined" style={styles.card}>
          <Card.Content style={styles.cardContent}>
            <Text variant="titleMedium">Timeline</Text>
            <Text variant="bodyMedium">Created: {formatDateTime(booking.createdAt)}</Text>
            <Text variant="bodyMedium">Updated: {formatDateTime(booking.updatedAt)}</Text>
            {booking.checkedInAt ? (
              <Text variant="bodyMedium">Checked in: {formatDateTime(booking.checkedInAt)}</Text>
            ) : null}
            {booking.checkedOutAt ? (
              <Text variant="bodyMedium">Checked out: {formatDateTime(booking.checkedOutAt)}</Text>
            ) : null}
          </Card.Content>
        </Card>

        <FormErrorBanner message={detail.errorMessage ?? actions.errorMessage} />

        {canRespond ? (
          <View style={styles.actions}>
            <Button
              accessibilityHint="Accepts this pending pay at lodge booking request."
              accessibilityLabel={`Accept booking ${booking.bookingCode}`}
              disabled={actions.isOffline || Boolean(actions.submittingBookingId)}
              loading={actions.submittingBookingId === booking.id}
              mode="contained"
              onPress={() => {
                void actions.accept(booking.id);
              }}
            >
              Accept Booking
            </Button>
            <Button
              accessibilityHint="Opens the rejection reason form."
              accessibilityLabel={`Reject booking ${booking.bookingCode}`}
              disabled={actions.isOffline || Boolean(actions.submittingBookingId)}
              mode="outlined"
              onPress={() => setRejectVisible(true)}
            >
              Reject Booking
            </Button>
          </View>
        ) : null}
      </ScrollView>

      <RejectBookingModal
        bookingCode={booking.bookingCode}
        isSubmitting={actions.submittingBookingId === booking.id}
        visible={rejectVisible}
        onCancel={() => setRejectVisible(false)}
        onConfirm={(reason) => {
          void actions.reject(booking.id, reason);
        }}
      />
      <Snackbar
        onDismiss={() => actions.setSuccessMessage(null)}
        visible={Boolean(actions.successMessage)}
      >
        {actions.successMessage}
      </Snackbar>
    </View>
  );
}

function formatDateTime(value: string): string {
  return new Date(value).toLocaleString('en-IN');
}

const styles = StyleSheet.create({
  actions: {
    gap: spacing.md,
  },
  card: {
    borderRadius: radius.sm,
  },
  cardContent: {
    gap: spacing.md,
  },
  center: {
    alignItems: 'center',
    flex: 1,
    justifyContent: 'center',
    padding: spacing.lg,
  },
  container: {
    flex: 1,
  },
  header: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: spacing.md,
    justifyContent: 'space-between',
  },
  screen: {
    flexGrow: 1,
    gap: spacing.lg,
    padding: spacing.lg,
  },
  titleBlock: {
    flex: 1,
    gap: spacing.xs,
    minWidth: 0,
  },
});
