import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { BookingLodgeContact } from '@tuljai/types';
import { palette } from '@tuljai/ui';
import { getApiErrorMessage } from '@tuljai/utils';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Pressable,
  Text,
  TextInput,
  View,
} from 'react-native';
import RazorpayCheckout from 'react-native-razorpay';

import { getBookingQrMetadata } from '../../features/bookings/api/booking-qr-api';
import {
  createRazorpayOrder,
  getBookingLodgeContact,
  getCancellationPreview,
  verifyRazorpayPayment,
  type RazorpayOrder,
} from '../../features/bookings/api/bookings-api';
import { usePublicSettings } from '../../settings/usePublicSettings';
import {
  AnimatedResultBadge,
  AppScreen,
  EmptyState,
  InfoRow,
  PrimaryButton,
  SecondaryButton,
  StatusBadge,
  TopBar,
  ui,
} from '../components';
import { formatRupees } from '../mock-data';
import { usePilgrimApp } from '../PilgrimAppProvider';

// Statuses at which the booked lodge's contact details may be shown: an
// "active upcoming stay" — the lodge has confirmed the booking (or it was
// already paid+accepted through the prepaid flow), but the guest hasn't
// checked in yet. Mirrors the backend's PILGRIM_CONTACT_ELIGIBLE_STATUSES.
// Once the booking moves to checked-in, checked-out, or completed, contact
// is hidden again — the screen shows history/summary only from then on.
// This is only used to decide whether to fetch/render the section; the
// backend independently re-checks eligibility on every request.
const LODGE_CONTACT_ELIGIBLE_STATUSES = ['confirmed'];

export function PilgrimBookingDetailScreen() {
  const params = useLocalSearchParams<{ id?: string; justBooked?: string }>();
  const router = useRouter();
  const { bookings, cancelBooking, isSyncing, lodges, refresh, t } = usePilgrimApp();
  const { supportEmail, supportPhone } = usePublicSettings();
  const booking = bookings.find((item) => item.id === params.id);
  const lodge = booking ? lodges.find((item) => item.id === booking.lodgeId) : undefined;
  const [onlinePaymentBusy, setOnlinePaymentBusy] = useState(false);
  const [cancellationReason, setCancellationReason] = useState('');
  const [cancellationBusy, setCancellationBusy] = useState(false);
  const [paymentAttemptFailed, setPaymentAttemptFailed] = useState<string | null>(null);
  const [justPaidOnline, setJustPaidOnline] = useState(false);
  const [passBusy, setPassBusy] = useState(false);
  // Pre-create the Razorpay order as soon as this screen can show "Pay &
  // Confirm Now" / "Retry payment", instead of waiting for the tap — so
  // opening the checkout sheet doesn't wait on that round trip first. Mirrors
  // the same technique used on the checkout screen's online-payment step.
  const [prefetchedOrder, setPrefetchedOrder] = useState<RazorpayOrder | null>(null);
  const preparedOrderBookingIdRef = useRef<string | null>(null);
  const eligibleForOnlinePayment =
    booking?.status === 'pending' && booking?.paymentStatus === 'Pay at lodge';

  // Lodge contact details ("Lodge Contact Details" section below) are
  // fetched from the protected GET /bookings/:id/lodge-contact endpoint —
  // never read from the lodge object itself, which no longer carries
  // contact fields. The backend re-verifies booking ownership and status on
  // every call; a rejection (booking not yet confirmed, already checked in,
  // or not the requester's own booking) just means the section stays
  // hidden.
  const [lodgeContact, setLodgeContact] = useState<BookingLodgeContact | null>(null);
  const bookingId = booking?.id;
  const bookingStatus = booking?.status;

  useEffect(() => {
    if (!bookingId || !bookingStatus || !LODGE_CONTACT_ELIGIBLE_STATUSES.includes(bookingStatus)) {
      setLodgeContact(null);
      return undefined;
    }
    let cancelled = false;
    void getBookingLodgeContact(bookingId)
      .then((contact) => {
        if (!cancelled) setLodgeContact(contact);
      })
      .catch(() => {
        if (!cancelled) setLodgeContact(null);
      });
    return () => {
      cancelled = true;
    };
  }, [bookingId, bookingStatus]);

  const prepareOrder = useCallback((forBookingId: string) => {
    preparedOrderBookingIdRef.current = forBookingId;
    let cancelled = false;
    void createRazorpayOrder(forBookingId)
      .then((order) => {
        if (!cancelled) setPrefetchedOrder(order);
      })
      .catch(() => {
        if (!cancelled && preparedOrderBookingIdRef.current === forBookingId)
          preparedOrderBookingIdRef.current = null;
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!eligibleForOnlinePayment || !booking) return undefined;
    if (preparedOrderBookingIdRef.current === booking.id) return undefined;
    return prepareOrder(booking.id);
  }, [booking, eligibleForOnlinePayment, prepareOrder]);

  if (!booking) {
    return (
      <AppScreen className="gap-6 pt-1">
        <TopBar onBack={() => router.back()} title={t('Booking details', 'बुकिंग तपशील')} />
        {isSyncing ? (
          <View className="items-center rounded-3xl border border-warm-100 bg-white py-16">
            <ActivityIndicator color={ui.saffronDeep} size="large" />
            <Text className="mt-4 text-sm font-bold text-warm-500">
              {t('Loading your booking…', 'तुमचे बुकिंग लोड होत आहे…')}
            </Text>
          </View>
        ) : (
          <EmptyState
            action={t('Back to my bookings', 'माझ्या बुकिंगवर परत जा')}
            body={t(
              'This booking is unavailable or belongs to another account.',
              'हे बुकिंग उपलब्ध नाही किंवा दुसऱ्या खात्याचे आहे.',
            )}
            icon="calendar-remove-outline"
            onAction={() => router.replace('/(app)/bookings')}
            title={t('Booking not found', 'बुकिंग सापडले नाही')}
          />
        )}
      </AppScreen>
    );
  }

  const currentBookingId = booking.id;
  const bookingLodgeName = booking.lodgeName;
  const bookingRoomName = booking.roomName;

  async function askToCancel() {
    if (cancellationBusy) return;
    if (!cancellationReason.trim()) {
      Alert.alert('Cancellation reason required', 'Please enter a reason before cancelling.');
      return;
    }
    setCancellationBusy(true);
    let preview;
    try {
      preview = await getCancellationPreview(currentBookingId);
    } catch {
      setCancellationBusy(false);
      Alert.alert('Could not load cancellation policy', 'Please try again.');
      return;
    }
    Alert.alert(
      t('Cancel this booking?', 'हे बुकिंग रद्द करायचे?'),
      `Your room will be released. Eligible refund: ${preview.amountPaise === null ? 'Pending review' : formatRupees(preview.amountPaise / 100)} (${preview.refundPercent ?? 0}%). ${preview.message}`,
      [
        {
          style: 'cancel',
          text: t('Keep booking', 'बुकिंग ठेवा'),
          onPress: () => setCancellationBusy(false),
        },
        {
          style: 'destructive',
          text: t('Yes, cancel', 'हो, रद्द करा'),
          onPress: () => {
            void cancelBooking(currentBookingId, cancellationReason.trim())
              .catch((error: unknown) => {
                Alert.alert(
                  t('Could not cancel booking', 'बुकिंग रद्द करता आली नाही'),
                  getApiErrorMessage(
                    error,
                    t(
                      'Please try again or contact Tuljai support.',
                      'कृपया पुन्हा प्रयत्न करा किंवा तुळजाई सहाय्याशी संपर्क साधा.',
                    ),
                  ),
                );
              })
              .finally(() => setCancellationBusy(false));
          },
        },
      ],
      { cancelable: false },
    );
  }

  // Always-available way to reach the stay pass. It re-fetches the latest
  // booking, makes sure the backend has generated the QR, then opens the
  // Pass section — so it still works if the tab-bar QR button or the pass
  // itself has vanished because of a stale or half-loaded booking list.
  async function openStayPass() {
    if (passBusy) return;
    setPassBusy(true);
    try {
      await refresh();
      await getBookingQrMetadata(currentBookingId);
      router.push({ pathname: '/(app)/pass', params: { bookingId: currentBookingId } });
    } catch (error) {
      Alert.alert(
        t('Could not open your pass', 'पास उघडता आला नाही'),
        getApiErrorMessage(error, t('Please try again.', 'कृपया पुन्हा प्रयत्न करा.')),
      );
    } finally {
      setPassBusy(false);
    }
  }

  async function payAndConfirmNow() {
    setOnlinePaymentBusy(true);
    setPaymentAttemptFailed(null);
    try {
      // The order was (ideally) already created in the background as soon as
      // this screen became eligible for online payment — see the prefetch
      // effect above — so this just opens the sheet with no further network
      // wait. If it isn't ready yet for some reason, fall back to creating
      // it now rather than blocking the guest entirely.
      const order = prefetchedOrder ?? (await createRazorpayOrder(currentBookingId));
      setPrefetchedOrder(null);
      const result = await RazorpayCheckout.open({
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        order_id: order.orderId,
        name: 'Tuljai Stays',
        description: `${bookingLodgeName} · ${bookingRoomName}`,
        notes: { bookingId: currentBookingId },
        theme: { color: '#C2410C' },
      });
      const verified = await verifyRazorpayPayment(currentBookingId, {
        orderId: result.razorpay_order_id,
        paymentId: result.razorpay_payment_id,
        signature: result.razorpay_signature,
      });
      const success = verified.paymentStatus === 'PAID' && verified.status === 'ACCEPTED';
      if (!success) {
        throw new Error(
          t(
            'Payment is being reconciled. Check your booking status shortly.',
            'पेमेंट पडताळले जात आहे. थोड्या वेळाने बुकिंग स्थिती तपासा.',
          ),
        );
      }
      await refresh();
      setJustPaidOnline(true);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : t('Please try again.', 'कृपया पुन्हा प्रयत्न करा.');
      setPaymentAttemptFailed(message);
      preparedOrderBookingIdRef.current = null;
      prepareOrder(currentBookingId);
    } finally {
      setOnlinePaymentBusy(false);
    }
  }

  return (
    <AppScreen className="gap-6 pt-1">
      <TopBar
        onBack={() => router.back()}
        right={
          <Pressable
            className="h-12 w-12 items-center justify-center rounded-2xl bg-warm-100"
            onPress={() =>
              void openExternalLink(
                `https://wa.me/?text=${encodeURIComponent(`Tuljai Stays booking ${booking.bookingCode}`)}`,
                t,
              )
            }
          >
            <MaterialCommunityIcons color={ui.ink} name="share-variant-outline" size={22} />
          </Pressable>
        }
        subtitle={booking.bookingCode}
        title={t('Booking details', 'बुकिंग तपशील')}
      />

      {booking.status === 'cancelled' ? (
        <View className="items-center rounded-3xl bg-danger-50 px-5 py-7">
          <AnimatedResultBadge tone="danger" />
          <Text className="mt-5 text-center text-2xl font-extrabold text-danger-700">
            {t('Booking status: Cancelled', 'बुकिंग स्थिती: रद्द')}
          </Text>
          <Text className="mt-2 text-center text-sm leading-5 text-warm-600">
            {t(
              'This stay was cancelled or could not be accepted by the lodge. Any eligible refund will reach your original payment method.',
              'हा निवास रद्द झाला आहे किंवा लॉजने स्वीकारला नाही. पात्र परतावा तुमच्या मूळ पेमेंट पद्धतीवर पोहोचेल.',
            )}
          </Text>
        </View>
      ) : null}

      {booking.status === 'cancelled' ? (
        <View className="gap-3 rounded-2xl border border-warm-100 bg-white p-5">
          <Text className="text-lg font-extrabold text-warm-900">Refund information</Text>
          <Text className="text-sm text-warm-600">
            Cancellation reason: {booking.cancellationReason ?? 'See booking history'}
          </Text>
          {!booking.refunds?.length ? (
            <Text className="text-sm text-warm-600">
              No online refund recorded. Pay-at-Lodge payments are handled by the lodge.
            </Text>
          ) : null}
          {booking.refunds?.map((refund) => (
            <View className="gap-2" key={refund.id}>
              <Text className="font-bold text-warm-900">
                {refund.status} ·{' '}
                {refund.amount === null
                  ? 'Amount pending review'
                  : formatRupees(Number(refund.amount))}
              </Text>
              {refund.refundId ? (
                <Text selectable className="text-xs text-warm-600">
                  Refund ID: {refund.refundId}
                </Text>
              ) : null}
              <Text className="text-sm text-warm-600">
                Original payment method: {refund.originalPaymentMethod}
              </Text>
              <Text className="text-sm leading-5 text-warm-600">{refund.message}</Text>
            </View>
          ))}
        </View>
      ) : null}

      {params.justBooked === '1' ? (
        <View className="items-center rounded-3xl bg-templeGreen-50 px-5 py-7">
          <AnimatedResultBadge tone="success" />
          <Text className="mt-5 text-center text-2xl font-extrabold text-templeGreen-700">
            {t('Your stay is booked!', 'तुमचा निवास बुक झाला!')}
          </Text>
          <Text className="mt-2 text-center text-sm leading-5 text-warm-600">
            {t(
              'A confirmation has been sent to your mobile number.',
              'तुमच्या मोबाइल क्रमांकावर पुष्टीकरण पाठवले आहे.',
            )}
          </Text>
          <ConfirmedNextSteps
            bookingId={booking.id}
            lodgeName={lodge?.name ?? booking.lodgeName}
            router={router}
            t={t}
          />
        </View>
      ) : null}

      {justPaidOnline ? (
        <View className="items-center rounded-3xl bg-templeGreen-50 px-5 py-7">
          <AnimatedResultBadge tone="success" />
          <Text className="mt-5 text-center text-2xl font-extrabold text-templeGreen-700">
            {t('Payment successful!', 'पेमेंट यशस्वी!')}
          </Text>
          <Text className="mt-2 text-center text-sm leading-5 text-warm-600">
            {t(
              'Your stay is confirmed instantly. No lodge approval is needed.',
              'तुमचा निवास त्वरित निश्चित झाला. लॉजच्या मंजुरीची गरज नाही.',
            )}
          </Text>
          <ConfirmedNextSteps
            bookingId={booking.id}
            lodgeName={lodge?.name ?? booking.lodgeName}
            router={router}
            t={t}
          />
        </View>
      ) : null}

      {paymentAttemptFailed && booking.status === 'pending' ? (
        <View className="items-center rounded-3xl bg-danger-50 px-5 py-7">
          <AnimatedResultBadge tone="danger" />
          <Text className="mt-5 text-center text-2xl font-extrabold text-danger-700">
            {t('Payment failed', 'पेमेंट अयशस्वी')}
          </Text>
          <Text className="mt-2 text-center text-sm leading-5 text-warm-600">
            {paymentAttemptFailed}
          </Text>
          <Text className="mt-2 text-center text-xs leading-5 text-warm-500">
            {t(
              'Your booking is still pending — nothing is lost. Retry online payment or pay at the lodge instead.',
              'तुमचे बुकिंग अजूनही प्रलंबित आहे — काहीही गमावले नाही. पुन्हा ऑनलाइन पेमेंट करा किंवा लॉजवर पैसे भरा.',
            )}
          </Text>
          <Pressable
            accessibilityRole="button"
            className="mt-5 min-h-14 w-full flex-row items-center justify-center gap-2 rounded-2xl bg-maroon-700 active:bg-maroon-800"
            disabled={onlinePaymentBusy}
            onPress={() => void payAndConfirmNow()}
          >
            {onlinePaymentBusy ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <MaterialCommunityIcons color="#FFFFFF" name="reload" size={20} />
            )}
            <Text className="text-sm font-extrabold text-white">
              {t('Retry payment', 'पुन्हा पेमेंट करा')}
            </Text>
          </Pressable>
        </View>
      ) : null}

      <View className="overflow-hidden rounded-3xl border border-warm-100 bg-white">
        <Image className="h-44 w-full" resizeMode="cover" source={{ uri: booking.image }} />
        <View className="gap-4 p-4">
          <StatusBadge status={booking.status} />
          <View>
            <Text className="text-xl font-extrabold text-warm-900">{booking.lodgeName}</Text>
            <Text className="mt-1 text-sm text-warm-500">
              {lodge?.location ?? t('Tuljapur', 'तुळजापूर')}
            </Text>
          </View>
        </View>
      </View>

      {booking.status === 'pending' ? (
        <View className="rounded-2xl bg-bell-50 p-4">
          <View className="flex-row items-start gap-3">
            <MaterialCommunityIcons color={palette.bell[400]} name="clock-outline" size={22} />
            <Text className="flex-1 text-sm leading-5 text-warm-600">
              {t(
                'The lodge is reviewing your request. We will notify you as soon as it is accepted.',
                'लॉज तुमच्या विनंतीचे पुनरावलोकन करत आहे. स्वीकारल्यावर आम्ही लगेच कळवू.',
              )}
            </Text>
          </View>
          {booking.paymentStatus === 'Pay at lodge' ? (
            <>
              <Text className="mt-3 text-xs leading-5 text-warm-500">
                {t(
                  'Want an instant confirmation instead of waiting for the lodge?',
                  'लॉजच्या प्रतीक्षेऐवजी त्वरित पुष्टीकरण हवे आहे का?',
                )}
              </Text>
              <Pressable
                accessibilityRole="button"
                className="mt-3 min-h-14 flex-row items-center justify-center gap-2 rounded-2xl bg-maroon-700 active:bg-maroon-800"
                disabled={onlinePaymentBusy}
                onPress={() => void payAndConfirmNow()}
              >
                {onlinePaymentBusy ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <MaterialCommunityIcons
                    color="#FFFFFF"
                    name="credit-card-fast-outline"
                    size={20}
                  />
                )}
                <Text className="text-sm font-extrabold text-white">
                  {t('Pay & Confirm Now', 'आता पैसे भरा आणि निश्चित करा')}
                </Text>
              </Pressable>
            </>
          ) : null}
        </View>
      ) : null}

      {booking.status === 'checked-in' ? (
        <View className="flex-row items-start gap-3 rounded-2xl bg-templeGreen-50 p-4">
          <MaterialCommunityIcons color={ui.green} name="account-check" size={22} />
          <Text className="flex-1 text-sm leading-5 text-warm-600">
            {t(
              'Check-in is completed. No further check-in action is required.',
              'चेक-इन पूर्ण झाले आहे. आता पुढील चेक-इन कृतीची गरज नाही.',
            )}
          </Text>
        </View>
      ) : null}

      <View>
        <Text className="mb-3 text-xl font-extrabold text-warm-900">
          {t('Stay information', 'निवास माहिती')}
        </Text>
        <View className="rounded-3xl border border-warm-100 bg-white px-4">
          <InfoRow
            icon="calendar-arrow-right"
            label={t('Check-in', 'चेक-इन')}
            value={`${booking.checkIn} · after 12:00 PM`}
          />
          <InfoRow
            icon="calendar-arrow-left"
            label={t('Check-out', 'चेक-आउट')}
            value={
              booking.checkoutDateFlexible
                ? t('Not fixed · confirm with lodge', 'निश्चित नाही · लॉजसोबत ठरवा')
                : `${booking.checkOut} · before 10:00 AM`
            }
          />
          <InfoRow icon="bed-king-outline" label={t('Room', 'खोली')} value={booking.roomName} />
          <InfoRow
            icon="account-group-outline"
            label={t('Guests', 'पाहुणे')}
            value={booking.guests}
            last
          />
        </View>
      </View>

      <View>
        <Text className="mb-3 text-xl font-extrabold text-warm-900">
          {t('Booking journey', 'बुकिंग प्रवास')}
        </Text>
        <View className="rounded-3xl border border-warm-100 bg-white p-5">
          <TimelineItem
            active
            icon="check"
            label={t('Booking created', 'बुकिंग तयार')}
            subtitle={formatBookingTimestamp(booking.createdAt)}
          />
          <TimelineItem
            active={booking.status !== 'pending'}
            icon="home-heart"
            label={t('Confirmed by lodge', 'लॉजने पुष्टी केली')}
            subtitle={
              booking.status === 'pending'
                ? t('Waiting for response', 'प्रतीक्षा')
                : formatBookingTimestamp(booking.updatedAt)
            }
          />
          <TimelineItem
            active={booking.status === 'checked-in'}
            icon="qrcode-scan"
            label={
              booking.status === 'checked-in'
                ? t('Checked in at lodge', 'लॉजवर चेक-इन पूर्ण')
                : t('Check-in at lodge', 'लॉजवर चेक-इन')
            }
            subtitle={booking.status === 'checked-in' ? t('Completed', 'पूर्ण') : booking.checkIn}
            last
          />
        </View>
      </View>

      <View className="rounded-3xl border border-warm-100 bg-white p-5">
        <View className="flex-row items-center justify-between">
          <Text className="text-lg font-extrabold text-warm-900">
            {t('Payment summary', 'पेमेंट सारांश')}
          </Text>
          <Text className="text-sm font-extrabold text-templeGreen-700">
            {booking.paymentStatus}
          </Text>
        </View>
        <View className="mt-4 flex-row items-end justify-between border-t border-warm-100 pt-4">
          <Text className="text-sm text-warm-500">{t('Total paid', 'एकूण भरले')}</Text>
          <Text className="text-2xl font-extrabold text-maroon-700">
            {formatRupees(booking.amount)}
          </Text>
        </View>
      </View>

      {lodgeContact ? (
        <View className="rounded-3xl border border-templeGreen-200 bg-templeGreen-50 p-5">
          <View className="flex-row items-center gap-3">
            <View className="h-12 w-12 items-center justify-center rounded-2xl bg-templeGreen-500">
              <MaterialCommunityIcons color="#FFFFFF" name="phone-outline" size={24} />
            </View>
            <View className="flex-1">
              <Text className="text-base font-extrabold text-templeGreen-800">
                {t('Lodge Contact Details', 'लॉज संपर्क माहिती')}
              </Text>
              <Text className="mt-1 text-sm text-templeGreen-700">{lodgeContact.lodgeName}</Text>
            </View>
          </View>
          <View className="mt-4 flex-row gap-3">
            <SecondaryButton
              className="flex-1"
              icon="phone-outline"
              onPress={() => void openExternalLink(`tel:${lodgeContact.primaryPhone}`, t)}
            >
              {t('Call lodge', 'लॉजला कॉल')}
            </SecondaryButton>
            {lodgeContact.whatsappNumber ? (
              <SecondaryButton
                className="flex-1"
                icon="whatsapp"
                onPress={() =>
                  void openExternalLink(
                    `https://wa.me/${lodgeContact.whatsappNumber!.replace(/\D/g, '')}`,
                    t,
                  )
                }
              >
                {t('WhatsApp', 'व्हॉट्सअॅप')}
              </SecondaryButton>
            ) : null}
          </View>
        </View>
      ) : null}

      <View className="gap-3">
        {booking.status === 'confirmed' ? (
          <PrimaryButton icon="qrcode-scan" loading={passBusy} onPress={() => void openStayPass()}>
            {t('Show my QR pass', 'माझा QR पास दाखवा')}
          </PrimaryButton>
        ) : null}
        <View className="flex-row gap-3">
          <SecondaryButton
            className="flex-1"
            icon="map-marker-outline"
            onPress={() => void openDirections(lodge?.name ?? booking.lodgeName, t)}
          >
            {t('Directions', 'दिशा')}
          </SecondaryButton>
        </View>
        {supportPhone || supportEmail ? (
          <SecondaryButton
            icon="headset"
            onPress={() =>
              void openExternalLink(
                supportPhone ? `tel:${supportPhone}` : `mailto:${supportEmail}`,
                t,
              )
            }
          >
            {t('Get Tuljai support', 'तुळजाई सहाय्य मिळवा')}
          </SecondaryButton>
        ) : null}
        {booking.status === 'confirmed' || booking.status === 'pending' ? (
          <View className="gap-3">
            <TextInput
              accessibilityLabel="Cancellation reason"
              maxLength={500}
              placeholder="Reason for cancellation"
              value={cancellationReason}
              onChangeText={setCancellationReason}
              className="rounded-xl border border-warm-200 bg-white p-3 text-warm-900"
            />
            <SecondaryButton
              destructive
              icon="calendar-remove-outline"
              onPress={() => void askToCancel()}
            >
              {cancellationBusy
                ? 'Processing cancellation…'
                : t('Cancel booking', 'बुकिंग रद्द करा')}
            </SecondaryButton>
          </View>
        ) : null}
      </View>
      <PrimaryButton onPress={() => router.push('/(app)/lodges')}>
        {t('Explore more stays', 'आणखी निवास पहा')}
      </PrimaryButton>
    </AppScreen>
  );
}

function ConfirmedNextSteps({
  bookingId,
  lodgeName,
  router,
  t,
}: {
  bookingId: string;
  lodgeName: string;
  router: ReturnType<typeof useRouter>;
  t: (english: string, marathi: string) => string;
}) {
  return (
    <View className="mt-5 w-full flex-row gap-3">
      <Pressable
        accessibilityRole="button"
        className="min-h-14 flex-1 flex-row items-center justify-center gap-2 rounded-2xl bg-maroon-700 active:bg-maroon-800"
        onPress={() => router.push({ pathname: '/(app)/pass', params: { bookingId } })}
      >
        <MaterialCommunityIcons color="#FFFFFF" name="qrcode-scan" size={20} />
        <Text className="text-sm font-extrabold text-white">{t('Get Pass', 'पास मिळवा')}</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        className="min-h-14 flex-1 flex-row items-center justify-center gap-2 rounded-2xl border border-templeGreen-200 bg-white active:bg-templeGreen-100"
        onPress={() => void openDirections(lodgeName, t)}
      >
        <MaterialCommunityIcons color={ui.maroon} name="map-marker-outline" size={20} />
        <Text className="text-sm font-extrabold text-maroon-700">{t('Location', 'ठिकाण')}</Text>
      </Pressable>
    </View>
  );
}

function TimelineItem({
  active,
  icon,
  label,
  subtitle,
  last = false,
}: {
  active: boolean;
  icon: 'check' | 'home-heart' | 'qrcode-scan';
  label: string;
  last?: boolean;
  subtitle: string;
}) {
  return (
    <View className="flex-row gap-3">
      <View className="items-center">
        <View
          className={`h-10 w-10 items-center justify-center rounded-full ${active ? 'bg-templeGreen-500' : 'bg-warm-200'}`}
        >
          <MaterialCommunityIcons color={active ? '#FFFFFF' : ui.muted} name={icon} size={19} />
        </View>
        {!last ? (
          <View
            className={`min-h-9 w-0.5 flex-1 ${active ? 'bg-templeGreen-100' : 'bg-warm-200'}`}
          />
        ) : null}
      </View>
      <View className={`${last ? 'pb-0' : 'pb-6'} pt-1`}>
        <Text className={`text-sm font-extrabold ${active ? 'text-warm-900' : 'text-warm-500'}`}>
          {label}
        </Text>
        <Text className="mt-1 text-xs text-warm-500">{subtitle}</Text>
      </View>
    </View>
  );
}

async function openDirections(
  name: string,
  t: (english: string, marathi: string) => string,
): Promise<void> {
  await openExternalLink(
    `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${name}, Tuljapur`)}`,
    t,
  );
}

function formatBookingTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

async function openExternalLink(
  url: string,
  t: (english: string, marathi: string) => string,
): Promise<void> {
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert(
      t('Could not open this action', 'ही क्रिया उघडता आली नाही'),
      t('Please try again from your phone.', 'कृपया तुमच्या फोनवरून पुन्हा प्रयत्न करा.'),
    );
  }
}
