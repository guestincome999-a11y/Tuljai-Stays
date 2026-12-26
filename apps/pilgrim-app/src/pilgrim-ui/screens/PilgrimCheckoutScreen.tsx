import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { Booking, BookingGuestIdProofUpload, BookingPaymentSnapshot } from '@tuljai/types';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import RazorpayCheckout from 'react-native-razorpay';

import { useAuth } from '../../auth/auth-context';
import {
  confirmPrepaidBooking,
  checkAvailability,
  preparePrepaidIntent,
  getPaymentStatus,
  holdPrepaidRoom,
  releasePrepaidHold,
  uploadGuestIdProof,
  type GuestIdProofFile,
  type PrepaidOrder,
  type PaymentRecoveryStatus,
} from '../../features/bookings/api/bookings-api';
import { newCheckoutAttemptKey } from '../../features/bookings/checkout-attempt';
import { guestCapacityError } from '../../features/bookings/guest-capacity';
import { paymentTiming } from '../../features/bookings/payment-outcome';
import {
  restorePendingPayment,
  rememberPendingPayment,
  clearPendingPayment,
} from '../../features/bookings/payment-recovery-store';
import { usePaymentResolution } from '../../features/bookings/usePaymentResolution';
import { useReadyPayment } from '../../features/bookings/useReadyPayment';
import { useStayPrice } from '../../features/bookings/useStayPrice';
import { usePaymentConfiguration } from '../../settings/usePaymentConfiguration';
import { isRejectedHold } from '../../v2/core/booking';
import {
  AppScreen,
  EmptyState,
  Field,
  PrimaryButton,
  RoomsUnavailableNotice,
  SecondaryButton,
  TopBar,
  ui,
} from '../components';
import { BookingOutcomeScreen } from '../components/BookingOutcomeScreen';
import { formatRupees } from '../mock-data';
import { usePilgrimApp } from '../PilgrimAppProvider';
import { isRoomFullError, useRoomAvailability } from '../useRoomAvailability';

const allowedIdProofTypes = ['application/pdf', 'image/jpeg', 'image/png'] as const;
const maxIdProofSizeBytes = 5 * 1024 * 1024;
type PaymentMethod = 'ONLINE' | 'PAY_AT_LODGE' | 'PARTIAL';
type Step = 1 | 2 | 3;
// The room hold + order live for 15 min on the server once the order is
// attached; refresh well before that so a slow guest never pays against an
// order whose hold is about to lapse.
const PREPAID_REFRESH_MS = 7 * 60 * 1000;
// Wait for the guest to stop tapping through dates before holding a room.
const PREPAID_DATE_DEBOUNCE_MS = 800;
interface PreparedPrepaid {
  lockCode: string;
  order: PrepaidOrder;
  preparedAt: number;
}

// Best-effort: a failed release just means the hold expires on its own TTL.
function releaseHeld(held?: Promise<PreparedPrepaid>): Promise<void> {
  if (!held) return Promise.resolve();
  return held.then((prepared) => releasePrepaidHold(prepared.lockCode)).catch(() => undefined);
}

export function PilgrimCheckoutScreen() {
  const params = useLocalSearchParams<{ lodgeId?: string; roomTypeId?: string }>();
  const router = useRouter();
  const auth = useAuth();
  const paymentConfig = usePaymentConfiguration();
  const [orderTerms, setOrderTerms] = useState<{
    signature: string;
    snapshot: BookingPaymentSnapshot | null;
  } | null>(null);
  const { createBooking, lodges, t } = usePilgrimApp();
  const lodge = lodges.find((item) => item.id === params.lodgeId);
  const initialRoom = lodge?.rooms.find((item) => item.id === params.roomTypeId) ?? lodge?.rooms[0];

  const [step, setStep] = useState<Step>(1);
  const [roomId, setRoomId] = useState(initialRoom?.id ?? '');
  const [checkInDate, setCheckInDate] = useState(toDateOnly(addDays(startOfToday(), 1)));
  const [checkOutDate, setCheckOutDate] = useState(toDateOnly(addDays(startOfToday(), 2)));
  const [adults, setAdults] = useState(2);
  const [children, setChildren] = useState(0);
  const [name, setName] = useState(auth.user?.displayName?.trim() ?? '');
  const [phone, setPhone] = useState(auth.user?.phoneNumber?.replace(/\D/gu, '').slice(-10) ?? '');
  const [email, setEmail] = useState('');
  const [guestIdProof, setGuestIdProof] = useState<GuestIdProofFile | null>(null);
  // The ID proof uploads to the backend the moment it's picked (see pickGuestIdProof)
  // instead of at the final "Pay" press, so nothing is waiting on a multipart upload
  // when the guest actually taps to pay. `uploadedIdProof` holds the server-confirmed
  // storage descriptor that booking creation needs; `idProofUploading` drives the
  // in-progress indicator on the picker.
  const [uploadedIdProof, setUploadedIdProof] = useState<BookingGuestIdProofUpload | null>(null);
  const [idProofUploading, setIdProofUploading] = useState(false);
  // As soon as the guest picks dates with "Pay online" selected, the backend
  // holds the room and creates the Razorpay order in one call, in the
  // background — see the effect below — so tapping Pay opens the checkout
  // sheet immediately. The in-flight/finished preparation lives in a ref keyed
  // by stay signature so a tap during preparation awaits the same request
  // instead of starting a second one. The booking itself is only created after
  // payment is verified (see confirmBooking). Pay-at-lodge holds nothing: the
  // hold is released if the guest switches to it.
  const [datesTouched, setDatesTouched] = useState(false);
  const [prepaidPreparing, setPrepaidPreparing] = useState(false);
  const [prepaidError, setPrepaidError] = useState<string | null>(null);
  const [prepaidRefreshTick, setPrepaidRefreshTick] = useState(0);
  const prepaidAttemptRef = useRef<{ signature: string; key: string } | null>(null);
  // Whether the chosen room is full for the chosen stay, keyed by stay
  // signature so a change of room or dates immediately drops the old answer.
  // Fed by the live availability check, by the room-hold attempt (409 =
  // full, success = free) and by a failed pay-at-lodge booking request.
  const [roomStatus, setRoomStatus] = useState<{ full: boolean; signature: string } | null>(null);
  const prepaidRef = useRef<{ signature: string; promise: Promise<PreparedPrepaid> } | null>(null);
  const refreshDueRef = useRef(false);
  // Once the Razorpay sheet has opened, the hold must never be released or
  // swapped out from under an in-flight payment.
  const paymentStartedRef = useRef(false);
  const pendingReleaseRef = useRef<Promise<void>>(Promise.resolve());
  const [request, setRequest] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('ONLINE');
  const [paymentMethodChosen, setPaymentMethodChosen] = useState(false);
  const onlineAllowed = paymentConfig?.fullOnlineEnabled === true;
  const lodgeAllowed = paymentConfig?.payAtLodgeEnabled === true;
  const partialAllowed = paymentConfig?.partialBookingEnabled === true;
  const anyAllowed = onlineAllowed || lodgeAllowed || partialAllowed;
  const multiplePaymentMethods =
    [onlineAllowed, lodgeAllowed, partialAllowed].filter(Boolean).length > 1;
  useEffect(() => {
    if (
      (paymentMethod === 'ONLINE' && !onlineAllowed) ||
      (paymentMethod === 'PAY_AT_LODGE' && !lodgeAllowed) ||
      (paymentMethod === 'PARTIAL' && !partialAllowed)
    ) {
      if (onlineAllowed) setPaymentMethod('ONLINE');
      else if (partialAllowed) setPaymentMethod('PARTIAL');
      else if (lodgeAllowed) setPaymentMethod('PAY_AT_LODGE');
    }
  }, [paymentMethod, onlineAllowed, partialAllowed, lodgeAllowed]);
  const [agree, setAgree] = useState(true);
  const submissionLock = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [completedBookingId, setCompletedBookingId] = useState<string | null>(null);
  const [guestLimitError, setGuestLimitError] = useState<string | null>(null);
  const [paymentFailure, setPaymentFailure] = useState<string | null>(null);
  const documentPickerActiveRef = useRef(false);
  const activeOrder = useRef<string | null>(null);
  const [preparationAllowed, setPreparationAllowed] = useState(false);
  const [confirmedBooking, setConfirmedBooking] = useState<Booking | null>(null);
  const resolution = usePaymentResolution(
    getPaymentStatus,
    (id, booking) => {
      setCompletedBookingId(id);
      setConfirmedBooking(booking ?? null);
      setPaymentMethod('ONLINE');
      prepaidRef.current = null;
      activeOrder.current = null;
      if (auth.user?.id) void clearPendingPayment(auth.user.id).catch(() => undefined);
    },
    async (orderId) => {
      if (auth.user?.id) await clearPendingPayment(auth.user.id, orderId);
      activeOrder.current = null;
      prepaidRef.current = null;
      prepaidAttemptRef.current = null;
      paymentStartedRef.current = false;
      setPreparationAllowed(true);
    },
  );

  const room = lodge?.rooms.find((item) => item.id === roomId) ?? lodge?.rooms[0];
  useEffect(() => {
    let active = true;
    setPreparationAllowed(false);
    if (auth.user?.id && lodge && room)
      void restorePendingPayment(auth.user.id, {
        lodgeId: lodge.id,
        roomTypeId: room.id,
        checkInDate,
        checkOutDate,
      })
        .then((orderId) => {
          if (!active) return;
          if (orderId) {
            activeOrder.current = orderId;
            resolution.uncertain(orderId);
          } else {
            activeOrder.current = null;
            resolution.clear();
            setPreparationAllowed(true);
          }
        })
        .catch(() => {
          if (active)
            setPaymentFailure(
              'Your saved payment status could not be restored. Reopen checkout before paying.',
            );
        });
    return () => {
      active = false;
    };
  }, [auth.user?.id, resolution.uncertain, lodge?.id, room?.id, checkInDate, checkOutDate]);

  const checkInOptions = useMemo(() => buildDateOptions(startOfToday(), 60), []);
  const checkoutOptions = useMemo(
    () => buildDateOptions(addDays(parseDateOnly(checkInDate), 1), 60),
    [checkInDate],
  );
  const priceQuote = useStayPrice(
    lodge && room ? { lodgeId: lodge.id, roomTypeId: room.id, checkInDate, checkOutDate } : null,
    checkAvailability,
  );
  const nights = Math.max(daysBetween(checkInDate, checkOutDate), 1);
  const subtotal = (room?.price ?? 0) * nights;
  // Room rate only — no taxes or extra charges. Matches what the backend
  // prices the booking and Razorpay order at.
  const [quotedTotal, setQuotedTotal] = useState<{ signature: string; amount: number } | null>(
    null,
  );
  // The backend requires guestPhone in E.164 form (+91XXXXXXXXXX). The field
  // itself only ever collects a 10-digit national number, so normalize it
  // here once rather than at each call site that needs to send it on.
  const normalizedGuestPhone = phone.startsWith('+') ? phone : `+91${phone.replace(/\D/gu, '')}`;

  // Room hold + Razorpay order preparation. Needs only lodge/room/dates — not
  // the guest details or ID proof — so it starts once the guest has picked
  // dates and runs while they fill in the rest. Idempotent per signature.
  const prepaidSignature = `${lodge?.id ?? ''}|${room?.id ?? ''}|${checkInDate}|${checkOutDate}|${paymentMethod}`;
  const snapshot = orderTerms?.signature === prepaidSignature ? orderTerms.snapshot : null;
  const advance =
    snapshot?.mode === 'PARTIAL'
      ? snapshot.onlineAmount
      : (paymentConfig?.partialBookingAdvanceAmount ?? 0);

  // Live availability for the chosen dates, checked as soon as they change.
  // Thrown away whenever we hold a room ourselves: the endpoint counts our
  // own hold, which would wrongly report the last room as taken.
  const availability = useRoomAvailability({
    checkInDate,
    checkOutDate,
    enabled: step === 1,
    lodgeId: lodge?.id,
    roomTypeIds: lodge?.rooms.map((item) => item.id) ?? [],
    shouldDiscard: () => Boolean(prepaidRef.current),
  });
  const total =
    paymentMethod !== 'PAY_AT_LODGE' && quotedTotal?.signature === prepaidSignature
      ? quotedTotal.amount
      : (priceQuote.amount ?? subtotal);
  const selectedRoomId = room?.id;
  // Public counts include this guest's own hold. Use the outcome of the
  // authenticated hold or booking request to decide whether to block checkout.
  const roomFull = roomStatus?.signature === prepaidSignature && roomStatus.full;
  const otherRoomsFree = (lodge?.rooms ?? []).some(
    (item) => item.id !== selectedRoomId && (availability.counts[item.id] ?? 0) > 0,
  );
  const preparePrepaid = useCallback(
    (forceRefresh = false): Promise<PreparedPrepaid> => {
      const current = prepaidRef.current;
      if (current && current.signature === prepaidSignature && !forceRefresh) {
        return current.promise;
      }
      if (!lodge || !room) return Promise.reject(new Error('Room unavailable'));
      if (forceRefresh || prepaidAttemptRef.current?.signature !== prepaidSignature) {
        prepaidAttemptRef.current = { signature: prepaidSignature, key: newCheckoutAttemptKey() };
      }
      const attemptKey = prepaidAttemptRef.current.key;
      // Free the previous hold first: the backend counts a guest's own active
      // holds when checking availability, so a stale one could make the
      // replacement fail when it's the last room.
      const release = current ? releaseHeld(current.promise) : pendingReleaseRef.current;
      pendingReleaseRef.current = release;
      const promise = (async (): Promise<PreparedPrepaid> => {
        await release;
        const order = await holdPrepaidRoom(
          {
            paymentMethod: paymentMethod === 'PARTIAL' ? 'PARTIAL' : 'ONLINE',
            checkInDate,
            checkOutDate,
            lodgeId: lodge.id,
            roomTypeId: room.id,
          },
          attemptKey,
        );
        setQuotedTotal({
          signature: prepaidSignature,
          amount: order.paymentSnapshot?.totalAmount ?? order.amount / 100,
        });
        setOrderTerms({ signature: prepaidSignature, snapshot: order.paymentSnapshot ?? null });
        return { lockCode: order.lockCode, order, preparedAt: Date.now() };
      })();
      prepaidRef.current = { signature: prepaidSignature, promise };
      promise.catch((cause: unknown) => {
        if (prepaidRef.current?.promise === promise) prepaidRef.current = null;
        if (prepaidAttemptRef.current?.key === attemptKey && isRejectedHold(cause)) {
          prepaidAttemptRef.current = null;
        }
      });
      return promise;
    },
    [lodge, room, checkInDate, checkOutDate, prepaidSignature, paymentMethod],
  );

  const holdEnabled =
    preparationAllowed &&
    anyAllowed &&
    paymentMethod !== 'PAY_AT_LODGE' &&
    (datesTouched || step >= 2) &&
    (!multiplePaymentMethods || paymentMethodChosen || step === 3) &&
    Boolean(lodge) &&
    Boolean(room);
  useEffect(() => {
    if (!holdEnabled) return;
    let cancelled = false;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const force = refreshDueRef.current;
    refreshDueRef.current = false;
    const startTimer = setTimeout(
      () => {
        setPrepaidError(null);
        setPrepaidPreparing(true);
        preparePrepaid(force)
          .then((prepared) => {
            if (cancelled) return;
            setRoomStatus({ full: false, signature: prepaidSignature });
            // Keep the prepared order fresh: swap in a new hold before the
            // server-side one can lapse (never once payment has started).
            refreshTimer = setTimeout(
              () => {
                if (paymentStartedRef.current) return;
                refreshDueRef.current = true;
                setPrepaidRefreshTick((tick) => tick + 1);
              },
              Math.max(prepared.preparedAt + PREPAID_REFRESH_MS - Date.now(), 0),
            );
          })
          .catch((error: unknown) => {
            if (!cancelled) {
              if (isRoomFullError(error)) {
                setRoomStatus({ full: true, signature: prepaidSignature });
              }
              setPrepaidError(error instanceof Error ? error.message : 'Could not prepare payment');
            }
          })
          .finally(() => {
            if (!cancelled) setPrepaidPreparing(false);
          });
      },
      step >= 2 || force ? 0 : PREPAID_DATE_DEBOUNCE_MS,
    );
    return () => {
      cancelled = true;
      clearTimeout(startTimer);
      if (refreshTimer) clearTimeout(refreshTimer);
    };
  }, [holdEnabled, step, preparePrepaid, prepaidRefreshTick, prepaidSignature]);

  // Pay at lodge holds nothing: drop the hold if the guest switches to it.
  useEffect(() => {
    if (paymentMethod !== 'PAY_AT_LODGE') return;
    prepaidAttemptRef.current = null;
    const held = prepaidRef.current;
    prepaidRef.current = null;
    if (held) pendingReleaseRef.current = releaseHeld(held.promise);
  }, [paymentMethod]);

  // Leaving checkout without paying frees the room straight away.
  useEffect(
    () => () => {
      if (paymentStartedRef.current) return;
      const held = prepaidRef.current;
      prepaidRef.current = null;
      if (held) void releaseHeld(held.promise);
    },
    [],
  );

  function validateGuestDetails(): boolean {
    if (!name.trim() || phone.replace(/\D/gu, '').length !== 10) {
      Alert.alert(
        t('Check guest details', 'पाहुण्यांची माहिती तपासा'),
        t(
          'Enter a name and valid 10-digit mobile number.',
          'नाव आणि वैध १० अंकी मोबाइल क्रमांक टाका.',
        ),
      );
      return false;
    }
    if (email.trim() && !/^\S+@\S+\.\S+$/u.test(email.trim())) {
      Alert.alert(
        t('Check email address', 'ईमेल पत्ता तपासा'),
        t('Enter a valid email or leave it blank.', 'वैध ईमेल टाका किंवा रिकामा ठेवा.'),
      );
      return false;
    }
    if (idProofUploading) {
      Alert.alert(
        t('ID proof uploading', 'ओळखपत्र अपलोड होत आहे'),
        t(
          'Please wait a moment for the ID proof to finish uploading.',
          'ओळखपत्र अपलोड होईपर्यंत थोडा वेळ थांबा.',
        ),
      );
      return false;
    }
    if (!guestIdProof || !uploadedIdProof) {
      Alert.alert(
        t('Upload guest ID proof', 'पाहुण्याचे ओळखपत्र अपलोड करा'),
        t('A government photo ID proof is required.', 'सरकारी फोटो ओळखपत्र आवश्यक आहे.'),
      );
      return false;
    }
    return true;
  }

  function validateCapacity() {
    if (!room) return false;
    const maxAdults = room.capacityAdults ?? Number(room.capacity.match(/(\d+) adults/)?.[1] ?? 1);
    const maxChildren =
      room.capacityChildren ?? Number(room.capacity.match(/(\d+) child/)?.[1] ?? 0);
    const error = guestCapacityError(adults, children, maxAdults, maxChildren);
    setGuestLimitError(error);
    return !error;
  }

  function goToStep(target: Step) {
    if (target > 1 && !validateCapacity()) {
      setStep(1);
      return;
    }
    if (target === 3 && !validateGuestDetails()) return;
    setStep(target);
  }

  function continueFlow() {
    if (!validateCapacity()) {
      setStep(1);
      return;
    }
    if (step === 2 && !validateGuestDetails()) return;
    setStep((current) => Math.min(3, current + 1) as Step);
  }

  async function pickGuestIdProof() {
    if (documentPickerActiveRef.current) return;
    documentPickerActiveRef.current = true;
    try {
      const DocumentPicker = await import('expo-document-picker');
      const result = await DocumentPicker.getDocumentAsync({
        copyToCacheDirectory: true,
        multiple: false,
        type: Platform.OS === 'android' ? '*/*' : [...allowedIdProofTypes],
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      const mimeType = resolveIdProofMimeType(asset.name, asset.mimeType);
      if (!mimeType)
        throw new Error(t('Choose a JPEG, PNG or PDF file.', 'JPEG, PNG किंवा PDF फाइल निवडा.'));
      const sizeBytes = asset.size ?? asset.file?.size;
      if (sizeBytes && sizeBytes > maxIdProofSizeBytes) {
        throw new Error(
          t('ID proof must be 5 MB or smaller.', 'ओळखपत्र ५ MB किंवा त्यापेक्षा कमी असावे.'),
        );
      }
      const picked: GuestIdProofFile = {
        mimeType,
        name: asset.name,
        sizeBytes,
        uri: asset.uri,
        webFile: asset.file,
      };
      setGuestIdProof(picked);
      setUploadedIdProof(null);
      // Upload right away instead of waiting for the "Pay" button press, so the
      // multipart upload round-trip is already done well before checkout.
      setIdProofUploading(true);
      try {
        const uploaded = await uploadGuestIdProof(picked);
        setUploadedIdProof(uploaded);
      } catch (uploadError) {
        setGuestIdProof(null);
        setUploadedIdProof(null);
        Alert.alert(
          t('ID proof', 'ओळखपत्र'),
          uploadError instanceof Error
            ? uploadError.message
            : t(
                'Could not upload ID proof. Please try again.',
                'ओळखपत्र अपलोड करता आले नाही. पुन्हा प्रयत्न करा.',
              ),
        );
      } finally {
        setIdProofUploading(false);
      }
    } catch (error) {
      if (error instanceof Error) Alert.alert(t('ID proof', 'ओळखपत्र'), error.message);
    } finally {
      documentPickerActiveRef.current = false;
    }
  }

  const reviewDetails = uploadedIdProof
    ? {
        paymentMethod: paymentMethod === 'PARTIAL' ? ('PARTIAL' as const) : ('ONLINE' as const),
        checkoutDateFlexible: false,
        guestEmail: email.trim() || undefined,
        guestIdProofMimeType: uploadedIdProof.mimeType,
        guestIdProofOriginalName: uploadedIdProof.originalName,
        guestIdProofSizeBytes: uploadedIdProof.sizeBytes,
        guestIdProofStoragePath: uploadedIdProof.storagePath,
        guestName: name.trim(),
        guestPhone: normalizedGuestPhone,
        numberOfAdults: adults,
        numberOfChildren: children,
        specialRequest: request.trim() || undefined,
      }
    : null;
  const readyPayment = useReadyPayment(
    step >= 2 &&
      holdEnabled &&
      (paymentMethod !== 'PARTIAL' || (advance > 0 && advance < total)) &&
      reviewDetails &&
      auth.user?.id
      ? JSON.stringify([auth.user.id, prepaidSignature, reviewDetails, prepaidRefreshTick])
      : null,
    async () => {
      const prepared = await preparePrepaid();
      if (!reviewDetails || !auth.user?.id) throw new Error('Check guest details');
      const details = {
        ...reviewDetails,
        lockCode: prepared.lockCode,
        paymentPolicyVersion:
          prepared.order.paymentSnapshot?.mode === 'PARTIAL'
            ? prepared.order.paymentSnapshot.configuration.paymentPolicyVersion
            : undefined,
      };
      return { prepared, details };
    },
  );

  async function resumePayment(previous: NonNullable<PaymentRecoveryStatus['retryCheckout']>) {
    if (!auth.user?.id || submissionLock.current) return;
    submissionLock.current = true;
    setSubmitting(true);
    activeOrder.current = previous.order.orderId;
    resolution.clear();
    try {
      resolution.verifying(previous.order.orderId);
      const result = await RazorpayCheckout.open({
        key: previous.order.keyId,
        amount: previous.order.amount,
        currency: previous.order.currency,
        order_id: previous.order.orderId,
        name: 'Tuljai Stays',
        description: `${previous.lodgeName}: ${previous.checkInDate} to ${previous.checkOutDate}`,
      });
      paymentTiming('checkout_callback_received', previous.order.orderId);
      resolution.verifying(previous.order.orderId);
      const booking = await confirmPrepaidBooking({
        ...previous.guestDetails,
        orderId: result.razorpay_order_id,
        paymentId: result.razorpay_payment_id,
        signature: result.razorpay_signature,
      });
      setPaymentMethod(booking.paymentSnapshot?.mode === 'PARTIAL' ? 'PARTIAL' : 'ONLINE');
      activeOrder.current = null;
      setCompletedBookingId(booking.id);
      setConfirmedBooking(booking);
      resolution.clear();
      if (auth.user?.id) void clearPendingPayment(auth.user.id).catch(() => undefined);
    } catch {
      resolution.check(previous.order.orderId);
    } finally {
      submissionLock.current = false;
      setSubmitting(false);
    }
  }

  async function confirmBooking() {
    if (submissionLock.current) return;
    submissionLock.current = true;
    const tappedAt = performance.now();
    try {
      await performConfirmation(tappedAt);
    } finally {
      submissionLock.current = false;
    }
  }

  async function performConfirmation(tappedAt: number) {
    if (!lodge || !room) {
      Alert.alert(
        t('Room unavailable', 'खोली उपलब्ध नाही'),
        t('Please choose another room.', 'कृपया दुसरी खोली निवडा.'),
      );
      return;
    }
    if (auth.user?.id && !(paymentMethod !== 'PAY_AT_LODGE' && step === 3 && readyPayment.ready)) {
      setSubmitting(true);
      try {
        const pendingOrder = await restorePendingPayment(
          auth.user.id,
          lodge && room
            ? { lodgeId: lodge.id, roomTypeId: room.id, checkInDate, checkOutDate }
            : undefined,
        );
        if (pendingOrder) {
          activeOrder.current = pendingOrder;
          const status = await getPaymentStatus(pendingOrder);
          if (status.status === 'CONFIRMED' && status.bookingId) {
            setPaymentMethod('ONLINE');
            activeOrder.current = null;
            setCompletedBookingId(status.bookingId);
            setConfirmedBooking(status.booking ?? null);
            resolution.clear();
            if (auth.user?.id) void clearPendingPayment(auth.user.id).catch(() => undefined);
          } else if (status.retryCheckout) {
            const previous = status.retryCheckout;
            Alert.alert(
              'Resume previous payment',
              `${previous.lodgeName}: ${previous.checkInDate} to ${previous.checkOutDate}. Total ${formatRupees(previous.order.amount / 100)}.`,
              [
                { text: 'Later', style: 'cancel' },
                {
                  text: 'Resume',
                  onPress: () => {
                    void resumePayment(previous);
                  },
                },
              ],
            );
          } else resolution.uncertain(pendingOrder);
          return;
        }
      } catch (error) {
        if (activeOrder.current) {
          resolution.uncertain(activeOrder.current);
          return;
        }
        Alert.alert(
          'Payment status unavailable',
          error instanceof Error ? error.message : 'Please retry before starting another payment.',
        );
        return;
      } finally {
        setSubmitting(false);
      }
    }
    if (!anyAllowed || (paymentMethod === 'PARTIAL' && (advance <= 0 || advance >= total))) {
      setPaymentFailure('Select an available payment mode.');
      return;
    }
    if (paymentMethod === 'PAY_AT_LODGE' && priceQuote.amount === null) {
      priceQuote.retry();
      Alert.alert('Price unavailable', 'Please wait for the current room price, then try again.');
      return;
    }
    if (!validateCapacity()) {
      setStep(1);
      return;
    }
    if (!validateGuestDetails() || (paymentMethod !== 'PARTIAL' && !agree)) {
      if (paymentMethod !== 'PARTIAL' && !agree) {
        Alert.alert(
          t('Accept booking terms', 'बुकिंग अटी स्वीकारा'),
          t(
            'Please accept the lodge rules and cancellation terms.',
            'लॉजचे नियम आणि रद्दीकरण अटी स्वीकारा.',
          ),
        );
      }
      setStep(3);
      return;
    }

    setSubmitting(true);
    setPaymentFailure(null);
    // Once Razorpay has taken the payment, a conflict is no longer a simple
    // "room is full" — that case keeps the regular failure message.
    let paymentCaptured = false;

    try {
      let bookingId: string;

      if (paymentMethod !== 'PAY_AT_LODGE') {
        const ready = readyPayment.ready;
        if (!ready) return;
        const { prepared, details } = ready;
        const { lockCode, order } = prepared;
        if (Date.now() - prepared.preparedAt > PREPAID_REFRESH_MS) {
          activeOrder.current = order.orderId;
          resolution.uncertain(order.orderId, order.referenceNumber);
          return;
        }
        if (!auth.user?.id) return;
        paymentStartedRef.current = true;
        try {
          await preparePrepaidIntent(details);
        } catch (cause) {
          paymentStartedRef.current = false;
          throw cause;
        }
        await rememberPendingPayment(auth.user.id, order.orderId);
        activeOrder.current = order.orderId;
        paymentTiming('payment_initiated', order.orderId);
        resolution.verifying(order.orderId, order.referenceNumber);
        paymentTiming('razorpay_sdk_open', order.orderId, performance.now() - tappedAt);
        const result = await RazorpayCheckout.open({
          key: order.keyId,
          amount: order.amount,
          currency: order.currency,
          order_id: order.orderId,
          name: 'Tuljai Stays',
          description: `${lodge.name} · ${room.name}`,
          prefill: {
            name: name.trim(),
            contact: phone.replace(/\D/gu, ''),
            email: email.trim() || undefined,
          },
          notes: { lockCode },
          theme: { color: '#C2410C' },
        });

        paymentTiming('checkout_callback_received', order.orderId);
        resolution.verifying(order.orderId);
        paymentCaptured = true;

        // Only now — after Razorpay confirms the payment went through — does
        // a booking get created at all, already paid and already accepted.
        // If this throws (bad signature, not captured, room lost the race),
        // nothing was ever created, so there's nothing to cancel.
        const booking = await confirmPrepaidBooking({
          ...details,
          orderId: result.razorpay_order_id,
          paymentId: result.razorpay_payment_id,
          signature: result.razorpay_signature,
        });
        bookingId = booking.id;
        setConfirmedBooking(booking);
        // The lock is consumed by the confirmed booking; never reuse it.
        prepaidRef.current = null;
        if (auth.user?.id) void clearPendingPayment(auth.user.id).catch(() => undefined);
      } else {
        // Make sure a hold released by switching to pay-at-lodge has landed,
        // since the backend counts the guest's own active holds.
        await pendingReleaseRef.current;
        const booking = await createBooking({
          checkInDate,
          checkOutDate,
          checkoutDateFlexible: false,
          guestEmail: email.trim() || undefined,
          guestIdProof: uploadedIdProof!,
          guestName: name.trim(),
          guestPhone: normalizedGuestPhone,
          lodgeId: lodge.id,
          numberOfAdults: adults,
          numberOfChildren: children,
          paymentMethod,
          roomId: room.id,
          specialRequest: request.trim() || undefined,
        });
        bookingId = booking.id;
      }

      activeOrder.current = null;
      setCompletedBookingId(bookingId);
      resolution.clear();
    } catch (error) {
      if (activeOrder.current) {
        resolution.check(activeOrder.current);
        return;
      }
      if (!paymentCaptured && isRoomFullError(error)) {
        // The room filled up while the guest was booking: show the sad
        // "not available" state back on the stay step instead of an alert.
        setRoomStatus({ full: true, signature: prepaidSignature });
        setStep(1);
        return;
      }
      const message =
        error instanceof Error
          ? error.message
          : t('Please try again.', 'कृपया पुन्हा प्रयत्न करा.');
      setPaymentFailure(message);
    } finally {
      setSubmitting(false);
    }
  }

  if (
    completedBookingId ||
    paymentFailure ||
    (resolution.state && resolution.state.phase !== 'VERIFYING')
  ) {
    return (
      <BookingOutcomeScreen
        success={Boolean(completedBookingId)}
        busy={submitting && !completedBookingId && resolution.state?.phase !== 'PENDING'}
        pending={
          !completedBookingId && Boolean(resolution.state && resolution.state.phase !== 'FAILED')
        }
        booking={confirmedBooking}
        continueLabel={
          !completedBookingId && resolution.retryCheckout ? 'Resume previous checkout' : undefined
        }
        title={
          completedBookingId
            ? paymentMethod !== 'PAY_AT_LODGE'
              ? 'Payment successful'
              : 'Booking request sent'
            : resolution.retryCheckout
              ? 'Resume secure checkout'
              : resolution.state?.phase === 'FAILED'
                ? 'Payment failed'
                : resolution.state?.phase === 'EXPIRED'
                  ? 'Payment order expired'
                  : resolution.state
                    ? 'Payment verification pending'
                    : 'Booking needs attention'
        }
        message={
          completedBookingId
            ? paymentMethod !== 'PAY_AT_LODGE'
              ? 'Your payment is verified and your stay is confirmed. Your booking details are ready.'
              : 'Your request is with the lodge owner for approval.'
            : (resolution.state?.message ?? paymentFailure ?? '')
        }
        onContinue={() => {
          if (completedBookingId)
            router.replace({
              pathname: '/(app)/bookings/[id]',
              params: { id: completedBookingId },
            });
          else if (resolution.retryCheckout) void resumePayment(resolution.retryCheckout);
          else if (resolution.state?.phase === 'PENDING' || resolution.state?.phase === 'VERIFYING')
            resolution.retry();
          else void confirmBooking();
        }}
        onBack={
          completedBookingId
            ? undefined
            : () => {
                setPaymentFailure(null);
                resolution.clear();
              }
        }
      />
    );
  }

  if (!lodge || !room) {
    return (
      <AppScreen className="gap-6 pt-1">
        <TopBar
          onBack={() => router.back()}
          title={t('Complete your booking', 'बुकिंग पूर्ण करा')}
        />
        <EmptyState
          action={t('Choose another stay', 'दुसरा निवास निवडा')}
          body={t(
            'This lodge has no bookable room right now.',
            'या लॉजमध्ये सध्या बुक करण्यायोग्य खोली नाही.',
          )}
          icon="bed-empty"
          onAction={() => router.replace('/(app)/lodges')}
          title={t('No room available', 'खोली उपलब्ध नाही')}
        />
      </AppScreen>
    );
  }

  const showSelectedPaymentMethod = paymentMethodChosen || step === 3;
  const paymentChoices = (
    <>
      <SectionTitle title={t('Choose payment', 'पेमेंट निवडा')} />
      {onlineAllowed ? (
        <PaymentOption
          active={showSelectedPaymentMethod && paymentMethod === 'ONLINE'}
          icon="qrcode-scan"
          label={t('Pay online', 'ऑनलाइन पेमेंट')}
          description={t(
            'UPI, cards and Razorpay · instant prepaid confirmation',
            'UPI, कार्ड आणि Razorpay · त्वरित प्रीपेड पुष्टीकरण',
          )}
          onPress={() => {
            if (submitting) return;
            setPaymentFailure(null);
            setPaymentMethod('ONLINE');
            setPaymentMethodChosen(true);
          }}
        />
      ) : null}
      {partialAllowed ? (
        <PaymentOption
          active={showSelectedPaymentMethod && paymentMethod === 'PARTIAL'}
          icon="cash"
          label="Partial booking"
          description={`Advance ${formatRupees(advance)}; remaining at lodge ${formatRupees(Math.max(total - advance, 0))}`}
          onPress={() => {
            if (submitting) return;
            setPaymentMethod('PARTIAL');
            setPaymentMethodChosen(true);
          }}
        />
      ) : null}
      {lodgeAllowed ? (
        <PaymentOption
          active={showSelectedPaymentMethod && paymentMethod === 'PAY_AT_LODGE'}
          icon="cash"
          label={t('Pay at the lodge', 'लॉजवर पैसे भरा')}
          description={t(
            'Owner approval is required before confirmation',
            'पुष्टीकरणापूर्वी लॉज मालकाची मंजुरी आवश्यक',
          )}
          onPress={() => {
            if (submitting) return;
            setPaymentFailure(null);
            setPaymentMethod('PAY_AT_LODGE');
            setPaymentMethodChosen(true);
          }}
        />
      ) : null}
      {!anyAllowed ? (
        <Text>Online booking is temporarily unavailable. Please try again later.</Text>
      ) : null}
      {paymentMethod === 'PARTIAL' && partialAllowed && (advance <= 0 || advance >= total) ? (
        <Text>Select another mode: the advance must be less than the booking total.</Text>
      ) : null}
    </>
  );

  return (
    <AppScreen className="gap-5 pt-1">
      <TopBar
        onBack={() =>
          submitting
            ? undefined
            : step === 1
              ? router.back()
              : setStep((current) => Math.max(1, current - 1) as Step)
        }
        subtitle={lodge.name}
        title={t('Complete your booking', 'बुकिंग पूर्ण करा')}
      />

      <CheckoutStepHeader step={step} t={t} onSelect={submitting ? () => undefined : goToStep} />

      {roomFull ? (
        <RoomsUnavailableNotice
          body={
            otherRoomsFree
              ? t(
                  'This room is full for the selected dates. Try another room or different dates.',
                  'निवडलेल्या तारखांसाठी ही खोली भरली आहे. दुसरी खोली किंवा वेगळ्या तारखा निवडा.',
                )
              : t(
                  'Every room is full for the selected dates. Try different dates or choose another stay.',
                  'निवडलेल्या तारखांसाठी सर्व खोल्या भरल्या आहेत. वेगळ्या तारखा निवडा किंवा दुसरा निवास निवडा.',
                )
          }
        >
          {step !== 1 ? (
            <SecondaryButton icon="calendar-edit" onPress={() => setStep(1)}>
              {t('Change dates or room', 'तारखा किंवा खोली बदला')}
            </SecondaryButton>
          ) : null}
          <SecondaryButton
            icon="home-search-outline"
            onPress={() => router.replace('/(app)/lodges')}
          >
            {t('See other stays', 'इतर निवास पहा')}
          </SecondaryButton>
        </RoomsUnavailableNotice>
      ) : null}

      {step === 1 ? (
        <View className="gap-5">
          <SectionTitle title={t('Your stay', 'तुमचा निवास')} />
          <View className="rounded-3xl border border-warm-200 bg-white p-4">
            <Text className="text-lg font-extrabold text-warm-900">{lodge.name}</Text>
            <Text className="mt-1 text-sm text-warm-500">
              {room.name} · {room.bed} · {room.capacity}
            </Text>
          </View>
          <SectionTitle title={t('Select room', 'खोली निवडा')} />
          <View className="gap-3">
            {lodge.rooms.map((item) => (
              <Pressable
                key={item.id}
                onPress={() => setRoomId(item.id)}
                className={`rounded-3xl border bg-white p-4 ${roomId === item.id ? 'border-2 border-saffron-500' : 'border-warm-200'}`}
              >
                <View className="flex-row items-center gap-3">
                  <MaterialCommunityIcons
                    color={roomId === item.id ? ui.saffronDeep : ui.muted}
                    name={roomId === item.id ? 'radiobox-marked' : 'radiobox-blank'}
                    size={24}
                  />
                  <View className="flex-1">
                    <Text className="text-base font-extrabold text-warm-900">{item.name}</Text>
                    <Text className="mt-1 text-sm text-warm-500">
                      {item.bed} · {item.capacity}
                    </Text>
                    <Text className="mt-2 text-lg font-extrabold text-maroon-700">
                      {formatRupees(item.price)} / night
                    </Text>
                    {(
                      item.id === selectedRoomId ? roomFull : availability.counts[item.id] === 0
                    ) ? (
                      <Text className="mt-1 text-xs font-extrabold text-danger-700">
                        {t('Full for these dates', 'या तारखांसाठी भरले')}
                      </Text>
                    ) : null}
                  </View>
                </View>
              </Pressable>
            ))}
          </View>
          <SectionTitle title={t('Choose dates', 'तारखा निवडा')} />
          <DateSelector
            label={t('Check-in', 'चेक-इन')}
            options={checkInOptions}
            selectedDate={checkInDate}
            onSelect={(value) => {
              setDatesTouched(true);
              setCheckInDate(value);
              if (checkOutDate <= value)
                setCheckOutDate(toDateOnly(addDays(parseDateOnly(value), 1)));
            }}
          />
          <DateSelector
            label={t('Checkout', 'चेक-आउट')}
            options={checkoutOptions}
            selectedDate={checkOutDate}
            onSelect={(value) => {
              setDatesTouched(true);
              setCheckOutDate(value);
            }}
          />
          {guestLimitError ? (
            <Text accessibilityLiveRegion="polite" className="text-sm font-bold text-danger-700">
              {guestLimitError}
            </Text>
          ) : null}
          <GuestCounter
            label={t('Adults', 'प्रौढ')}
            value={adults}
            min={1}
            max={6}
            onChange={(value) => {
              setAdults(value);
              setGuestLimitError(null);
            }}
          />
          <GuestCounter
            label={t('Children', 'मुले')}
            value={children}
            min={0}
            max={6}
            onChange={(value) => {
              setChildren(value);
              setGuestLimitError(null);
            }}
          />
        </View>
      ) : null}

      {step === 2 ? (
        <View className="gap-5">
          {multiplePaymentMethods ? paymentChoices : null}
          <SectionTitle title={t('Guest details', 'पाहुण्यांची माहिती')} />
          <Text className="text-sm text-warm-500">
            {t(
              'Enter the lead guest exactly as shown on the ID proof.',
              'मुख्य पाहुण्याची माहिती ओळखपत्राप्रमाणे अचूक भरा.',
            )}
          </Text>
          <Field
            autoCapitalize="words"
            icon="account-outline"
            label={t('Full name', 'पूर्ण नाव')}
            onChangeText={setName}
            placeholder="As on photo ID"
            value={name}
          />
          <Field
            icon="phone-outline"
            keyboardType="phone-pad"
            label={t('Mobile number', 'मोबाइल क्रमांक')}
            maxLength={10}
            onChangeText={(value) => setPhone(value.replace(/\D/gu, ''))}
            placeholder="10-digit mobile number"
            value={phone}
          />
          <Field
            autoCapitalize="none"
            icon="email-outline"
            keyboardType="email-address"
            label={t('Email address', 'ईमेल पत्ता')}
            onChangeText={setEmail}
            placeholder="Optional"
            value={email}
          />
          <View className="gap-2">
            <Text className="text-sm font-bold text-warm-700">
              {t('Government ID proof', 'सरकारी ओळखपत्र')} *
            </Text>
            <Pressable
              onPress={() => void pickGuestIdProof()}
              className="min-h-28 items-center justify-center rounded-2xl border-2 border-dashed border-saffron-300 bg-saffron-50 px-5"
            >
              <MaterialCommunityIcons
                color={ui.saffronDeep}
                name={
                  idProofUploading
                    ? 'cloud-upload-outline'
                    : uploadedIdProof
                      ? 'file-check-outline'
                      : 'upload-outline'
                }
                size={26}
              />
              <Text className="mt-2 text-center text-sm font-extrabold text-maroon-700">
                {idProofUploading
                  ? t('Uploading…', 'अपलोड होत आहे…')
                  : (guestIdProof?.name ??
                    t(
                      'Upload JPEG, PNG or PDF · Max 5 MB',
                      'JPEG, PNG किंवा PDF अपलोड करा · कमाल ५ MB',
                    ))}
              </Text>
            </Pressable>
          </View>
          <Field
            icon="message-text-outline"
            label={t('Special request (optional)', 'विशेष विनंती (ऐच्छिक)')}
            multiline
            onChangeText={setRequest}
            placeholder={t('Any request for the lodge…', 'लॉजसाठी कोणतीही विनंती…')}
            value={request}
          />
        </View>
      ) : null}

      {step === 3 ? (
        <View className="gap-5">
          <SectionTitle title={t('Review guest details', 'पाहुण्यांची माहिती तपासा')} />
          <Pressable
            onPress={() => {
              if (!submitting) setStep(2);
            }}
            className="rounded-3xl border border-warm-200 bg-white p-5"
          >
            <View className="flex-row items-center gap-3">
              <View className="h-11 w-11 items-center justify-center rounded-full bg-saffron-50">
                <MaterialCommunityIcons
                  color={ui.saffronDeep}
                  name="account-check-outline"
                  size={24}
                />
              </View>
              <View className="flex-1">
                <Text className="text-base font-extrabold text-warm-900">
                  {name || t('Guest name', 'पाहुण्याचे नाव')}
                </Text>
                <Text className="mt-1 text-sm text-warm-500">
                  {phone || t('Mobile not entered', 'मोबाइल दिलेला नाही')}
                </Text>
                {email ? <Text className="mt-1 text-sm text-warm-500">{email}</Text> : null}
              </View>
              <Text className="font-extrabold text-saffron-700">{t('Edit', 'बदला')}</Text>
            </View>
            <View className="mt-4 border-t border-warm-100 pt-4">
              <View className="flex-row items-center gap-2">
                <MaterialCommunityIcons color={ui.success} name="file-check-outline" size={18} />
                <Text className="text-sm font-semibold text-warm-700">{guestIdProof?.name}</Text>
              </View>
              {request ? (
                <Text className="mt-2 text-sm text-warm-500">
                  {t('Request:', 'विनंती:')} {request}
                </Text>
              ) : null}
            </View>
          </Pressable>

          {paymentChoices}
          <View className="rounded-3xl border border-warm-100 bg-white p-5">
            <Text className="text-lg font-extrabold text-warm-900">
              {t('Price details', 'किंमत तपशील')}
            </Text>
            <PriceRow
              label={t(`Room price for ${nights} nights`, `${nights} रात्रींचे खोली भाडे`)}
              value={formatRupees(total)}
            />
            <View className="mt-4 flex-row items-center justify-between border-t border-warm-100 pt-4">
              <Text className="text-base font-extrabold text-warm-900">{t('Total', 'एकूण')}</Text>
              <Text className="text-2xl font-extrabold text-maroon-700">{formatRupees(total)}</Text>
            </View>
          </View>
          {paymentMethod !== 'PARTIAL' ? (
            <Pressable
              onPress={() => setAgree((value) => !value)}
              className="flex-row items-start gap-3"
            >
              <MaterialCommunityIcons
                color={agree ? ui.saffronDeep : ui.muted}
                name={agree ? 'checkbox-marked' : 'checkbox-blank-outline'}
                size={24}
              />
              <Text className="flex-1 text-sm leading-5 text-warm-600">
                {t(
                  'I agree to the lodge rules, guest policy and cancellation terms.',
                  'मी लॉजचे नियम, पाहुणे धोरण आणि रद्दीकरण अटी मान्य करतो/करते.',
                )}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {step < 3 ? (
        <PrimaryButton disabled={roomFull} icon="arrow-right" onPress={continueFlow}>
          {t('Continue', 'पुढे चला')}
        </PrimaryButton>
      ) : (
        <PrimaryButton
          disabled={
            roomFull ||
            submitting ||
            !anyAllowed ||
            (paymentMethod === 'PARTIAL' && (advance <= 0 || advance >= total)) ||
            (paymentMethod !== 'PAY_AT_LODGE' && !readyPayment.ready)
          }
          icon={paymentMethod !== 'PAY_AT_LODGE' ? 'lock-outline' : 'check-circle-outline'}
          loading={paymentMethod === 'PAY_AT_LODGE' && submitting}
          onPress={() => void confirmBooking()}
        >
          {paymentMethod !== 'PAY_AT_LODGE' && !readyPayment.ready
            ? t('Preparing secure checkout…', 'सुरक्षित पेमेंट तयार होत आहे…')
            : paymentMethod === 'PAY_AT_LODGE'
              ? t('Confirm booking', 'बुकिंग निश्चित करा')
              : t(
                  `Pay ${formatRupees(paymentMethod === 'PARTIAL' ? advance : total)}`,
                  `${formatRupees(paymentMethod === 'PARTIAL' ? advance : total)} भरा`,
                )}
        </PrimaryButton>
      )}
      <Text className="text-center text-xs text-warm-500">
        {paymentMethod !== 'PAY_AT_LODGE'
          ? t(
              'Secure Razorpay checkout · prepaid bookings do not require owner approval',
              'सुरक्षित Razorpay पेमेंट · प्रीपेड बुकिंगला मालकाची मंजुरी आवश्यक नाही',
            )
          : t(
              'Your request will be sent to the lodge owner',
              'तुमची विनंती लॉज मालकाकडे पाठवली जाईल',
            )}
      </Text>
      {step === 3 && paymentMethod !== 'PAY_AT_LODGE' && readyPayment.error ? (
        <Pressable onPress={readyPayment.retry}>
          <Text>{readyPayment.error} · Tap to retry</Text>
        </Pressable>
      ) : null}
      {step === 3 && paymentMethod !== 'PAY_AT_LODGE' && prepaidError && !readyPayment.error ? (
        <Pressable onPress={() => setPrepaidRefreshTick((tick) => tick + 1)}>
          <Text>{prepaidError} · Tap to retry</Text>
        </Pressable>
      ) : null}
      {step === 3 && paymentMethod !== 'PAY_AT_LODGE' && prepaidPreparing ? (
        <Text className="text-center text-xs text-warm-400">
          {t('Setting up secure payment…', 'सुरक्षित पेमेंट तयार होत आहे…')}
        </Text>
      ) : null}
    </AppScreen>
  );
}

function CheckoutStepHeader({
  step,
  t,
  onSelect,
}: {
  step: Step;
  t: (english: string, marathi: string) => string;
  onSelect: (step: Step) => void;
}) {
  const items: Array<{
    step: Step;
    label: string;
    marathi: string;
    icon: 'bed-outline' | 'account-outline' | 'credit-card-outline';
  }> = [
    { step: 1, label: 'Stay', marathi: 'निवास', icon: 'bed-outline' },
    { step: 2, label: 'Guest', marathi: 'पाहुणे', icon: 'account-outline' },
    { step: 3, label: 'Payment', marathi: 'पेमेंट', icon: 'credit-card-outline' },
  ];
  return (
    <View className="flex-row rounded-3xl border border-warm-200 bg-white p-2">
      {items.map((item) => {
        const active = item.step === step;
        const completed = item.step < step;
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(item.label, item.marathi)}
            key={item.step}
            onPress={() => onSelect(item.step)}
            className={`flex-1 items-center rounded-2xl px-2 py-3 ${active ? 'bg-saffron-50' : ''}`}
          >
            <MaterialCommunityIcons
              color={active || completed ? ui.saffronDeep : ui.muted}
              name={item.icon}
              size={23}
            />
            <Text
              className={`mt-1 text-xs font-extrabold ${active ? 'text-saffron-700' : 'text-warm-600'}`}
            >
              {t(item.label, item.marathi)}
            </Text>
            <View
              className={`mt-2 h-1 w-10 rounded-full ${item.step <= step ? 'bg-saffron-500' : 'bg-warm-200'}`}
            />
          </Pressable>
        );
      })}
    </View>
  );
}

function SectionTitle({ title }: { title: string }) {
  return <Text className="text-xl font-extrabold text-warm-900">{title}</Text>;
}
function PriceRow({ label, value }: { label: string; value: string }) {
  return (
    <View className="mt-4 flex-row justify-between gap-4">
      <Text className="flex-1 text-sm text-warm-500">{label}</Text>
      <Text className="text-sm font-bold text-warm-900">{value}</Text>
    </View>
  );
}
function PaymentOption({
  active,
  icon,
  label,
  description,
  onPress,
}: {
  active: boolean;
  icon: 'cash' | 'qrcode-scan';
  label: string;
  description: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      className={`min-h-20 flex-row items-center gap-3 rounded-2xl border bg-white p-4 ${active ? 'border-2 border-saffron-500' : 'border-warm-200'}`}
    >
      <MaterialCommunityIcons color={active ? ui.saffronDeep : ui.muted} name={icon} size={25} />
      <View className="flex-1">
        <Text className="text-base font-extrabold text-warm-900">{label}</Text>
        <Text className="mt-1 text-xs leading-4 text-warm-500">{description}</Text>
      </View>
      <MaterialCommunityIcons
        color={active ? ui.saffronDeep : ui.muted}
        name={active ? 'radiobox-marked' : 'radiobox-blank'}
        size={23}
      />
    </Pressable>
  );
}
function GuestCounter({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <View className="flex-row items-center rounded-2xl border border-warm-200 bg-white p-4">
      <Text className="flex-1 text-base font-extrabold text-warm-900">{label}</Text>
      <View className="flex-row items-center gap-3">
        <Pressable
          onPress={() => onChange(Math.max(min, value - 1))}
          className="h-10 w-10 items-center justify-center rounded-full border border-warm-200"
        >
          <MaterialCommunityIcons name="minus" color={ui.maroon} size={18} />
        </Pressable>
        <Text className="w-5 text-center font-extrabold text-warm-900">{value}</Text>
        <Pressable
          onPress={() => onChange(Math.min(max, value + 1))}
          className="h-10 w-10 items-center justify-center rounded-full border border-warm-200"
        >
          <MaterialCommunityIcons name="plus" color={ui.maroon} size={18} />
        </Pressable>
      </View>
    </View>
  );
}
interface DateOption {
  date: string;
  day: string;
  month: string;
  weekday: string;
}
function DateSelector({
  label,
  options,
  selectedDate,
  onSelect,
}: {
  label: string;
  options: DateOption[];
  selectedDate: string;
  onSelect: (date: string) => void;
}) {
  return (
    <View>
      <Text className="mb-2 text-sm font-bold text-warm-700">{label}</Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 8 }}
      >
        {options.map((option) => {
          const selected = option.date === selectedDate;
          return (
            <Pressable
              key={option.date}
              onPress={() => onSelect(option.date)}
              className={`min-h-20 min-w-20 items-center justify-center rounded-2xl border px-3 ${selected ? 'border-saffron-500 bg-saffron-50' : 'border-warm-200 bg-white'}`}
            >
              <Text className="text-[11px] font-bold uppercase text-warm-500">
                {option.weekday}
              </Text>
              <Text
                className={`text-xl font-extrabold ${selected ? 'text-saffron-700' : 'text-warm-900'}`}
              >
                {option.day}
              </Text>
              <Text className="text-xs font-semibold text-warm-500">{option.month}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}
function startOfToday() {
  const today = new Date();
  return new Date(today.getFullYear(), today.getMonth(), today.getDate());
}
function addDays(date: Date, days: number) {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}
function parseDateOnly(value: string) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day);
}
function toDateOnly(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
function buildDateOptions(startDate: Date, count: number): DateOption[] {
  return Array.from({ length: count }, (_, index) => {
    const date = addDays(startDate, index);
    return {
      date: toDateOnly(date),
      day: String(date.getDate()),
      month: date.toLocaleDateString('en-IN', { month: 'short' }),
      weekday: date.toLocaleDateString('en-IN', { weekday: 'short' }),
    };
  });
}
function daysBetween(startDate: string, endDate: string) {
  return Math.round(
    (parseDateOnly(endDate).getTime() - parseDateOnly(startDate).getTime()) / 86_400_000,
  );
}
function resolveIdProofMimeType(
  fileName: string,
  suppliedMimeType?: string,
): GuestIdProofFile['mimeType'] | null {
  if (allowedIdProofTypes.some((value) => value === suppliedMimeType)) return suppliedMimeType!;
  const extension = fileName.split('.').pop()?.toLowerCase();
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg';
  if (extension === 'png') return 'image/png';
  if (extension === 'pdf') return 'application/pdf';
  return null;
}
