import type { Booking } from '@tuljai/types';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import type { PaymentRecoveryStatus } from './api/bookings-api';
import { onPaymentUpdate } from './payment-outcome';

const delays = [0, 1500, 3000, 6000, 10000, 15000, 30000, 60000, 120000, 300000];
const withReference = (message: string, reference?: string) =>
  `${message}\n\nPayment reference: ${reference ?? ''}`;

/** Bounded foreground checks; PostgreSQL recovery continues after the app closes. */
export function usePaymentResolution(
  read: (orderId: string) => Promise<PaymentRecoveryStatus>,
  confirmed: (bookingId: string, booking?: Booking | null) => void,
  expired?: (orderId: string) => void | Promise<void>,
  noPayment?: (orderId: string) => void | Promise<void>,
) {
  const [state, setState] = useState<{
    orderId: string;
    phase: 'VERIFYING' | 'PENDING' | 'FAILED' | 'EXPIRED';
    message: string;
    reference?: string;
  } | null>(null);
  const readers = useRef({ read, confirmed, expired, noPayment });
  readers.current = { read, confirmed, expired, noPayment };
  const references = useRef(new Map<string, string>());
  const generation = useRef(0);
  const settled = useRef(new Set<string>());
  const requests = useRef(new Map<string, Promise<PaymentRecoveryStatus>>());
  const [revision, setRevision] = useState(0);
  const [retryCheckout, setRetryCheckout] = useState<PaymentRecoveryStatus['retryCheckout']>(null);
  const clear = useCallback(() => {
    generation.current++;
    setState(null);
    setRetryCheckout(null);
  }, []);
  const uncertain = useCallback((orderId: string, reference?: string) => {
    if (settled.current.has(orderId)) return;
    generation.current++;
    if (reference) references.current.set(orderId, reference);
    const known = references.current.get(orderId) ?? orderId;
    setRetryCheckout(null);
    setState({
      orderId,
      phase: 'PENDING',
      reference: known,
      message: withReference(
        'Your payment is still being verified. Please do not make another payment. We are checking with Razorpay.',
        known,
      ),
    });
  }, []);
  const verifying = useCallback((orderId: string, reference?: string) => {
    if (settled.current.has(orderId)) return;
    generation.current++;
    setRevision(0);
    if (reference) references.current.set(orderId, reference);
    setState({
      orderId,
      phase: 'VERIFYING',
      message: withReference(
        'Verifying payment and confirming your booking…',
        reference ?? orderId,
      ),
    });
  }, []);
  // Resolve SDK failures immediately against the backend; do not paint a pending
  // outcome before the first authoritative read has had a chance to complete.
  const failed = useCallback(
    (orderId: string, reference?: string) => {
      verifying(orderId, reference);
      setRevision((value) => value + 1);
    },
    [verifying],
  );
  useEffect(
    () =>
      onPaymentUpdate((result) => {
        if (!state || settled.current.has(state.orderId)) return;
        if (result && result.orderId !== state.orderId) return;
        if (
          result?.newCheckoutAllowed &&
          ['FAILED', 'EXPIRED', 'REFUNDED'].includes(result.status)
        ) {
          generation.current++;
          setRetryCheckout(null);
          setState({
            orderId: state.orderId,
            phase: result.status === 'FAILED' ? 'FAILED' : 'EXPIRED',
            reference: result.referenceNumber ?? state.orderId,
            message: withReference(
              result.status === 'FAILED'
                ? 'Your previous payment was unsuccessful. You can safely try again.'
                : 'This payment session has ended. You can start a new checkout.',
              result.referenceNumber ?? state.orderId,
            ),
          });
          void Promise.resolve(readers.current.expired?.(state.orderId)).catch(() => undefined);
          return;
        }
        if (
          result?.status === 'CONFIRMED' &&
          result.bookingId &&
          result.booking?.id === result.bookingId &&
          result.booking.paymentStatus === 'FULLY_PAID' &&
          ['ACCEPTED', 'QR_GENERATED', 'CHECKED_IN'].includes(result.booking.status)
        ) {
          generation.current++;
          setState(null);
          setRetryCheckout(null);
          settled.current.add(state.orderId);
          readers.current.confirmed(result.bookingId, result.booking);
          return;
        }
        setRevision((value) => value + 1);
      }),
    [state?.orderId],
  );
  useEffect(() => {
    if (!state || ['FAILED', 'EXPIRED'].includes(state.phase)) return;
    let active = true;
    const epoch = generation.current;
    const current = () => active && epoch === generation.current;
    let timer: ReturnType<typeof setTimeout>;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    const check = async () => {
      try {
        let request = requests.current.get(state.orderId);
        if (!request) {
          request = readers.current.read(state.orderId);
          requests.current.set(state.orderId, request);
          void request.finally(() => requests.current.delete(state.orderId)).catch(() => undefined);
        }
        const result = await request;
        if (!current()) return;
        const reference =
          result.referenceNumber ?? references.current.get(state.orderId) ?? state.orderId;
        references.current.set(state.orderId, reference);
        if (result.status === 'CONFIRMED' && result.bookingId) {
          settled.current.add(state.orderId);
          setRetryCheckout(null);
          setState(null);
          readers.current.confirmed(result.bookingId, result.booking);
          return;
        }
        if (
          result.newCheckoutAllowed &&
          ['FAILED', 'EXPIRED', 'REFUNDED'].includes(result.status)
        ) {
          setRetryCheckout(null);
          await readers.current.expired?.(state.orderId);
          if (!current()) return;
          setState({
            orderId: state.orderId,
            phase: result.status === 'FAILED' ? 'FAILED' : 'EXPIRED',
            reference,
            message: withReference(
              result.status === 'REFUNDED'
                ? 'Your payment was refunded. You can start a new checkout.'
                : result.status === 'FAILED'
                  ? 'Your previous payment was unsuccessful. You can safely try again.'
                  : 'This payment session has expired. You can start a new checkout.',
              reference,
            ),
          });
          return;
        }
        setRetryCheckout(result.paymentState === 'CREATED' ? result.retryCheckout : null);
        setState((previous) =>
          previous?.orderId === state.orderId
            ? {
                ...previous,
                phase: 'PENDING',
                reference,
                message: withReference(
                  result.paymentState === 'CREATED' && result.retryCheckout
                    ? 'Your checkout is ready. No payment has been received. Continue the same secure checkout.'
                    : result.recoveryRequired
                      ? 'We could not confirm your payment yet. Your transaction is being checked. Please do not pay again.'
                      : 'Your payment is still being verified. Please do not make another payment. We are checking with Razorpay.',
                  reference,
                ),
              }
            : previous,
        );
      } catch {
        // A transport error cannot establish failure or erase a saved recovery reference.
      }
      if (current() && attempt < delays.length)
        timer = setTimeout(() => void check(), delays[attempt++]);
    };
    if (state.phase !== 'VERIFYING' || revision > 0)
      timer = setTimeout(() => void check(), delays[attempt++]);
    if (state.phase === 'VERIFYING')
      watchdog = setTimeout(() => {
        if (current()) uncertain(state.orderId);
      }, 1500);
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') setRevision((value) => value + 1);
    });
    return () => {
      active = false;
      clearTimeout(timer);
      if (watchdog) clearTimeout(watchdog);
      subscription.remove();
    };
  }, [state?.orderId, state?.phase, revision, uncertain]);
  return {
    state,
    verifying,
    uncertain,
    failed,
    check: failed,
    clear,
    retryCheckout,
    retry: () => setRevision((value) => value + 1),
  };
}
