import type { Booking } from '@tuljai/types';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import type { PaymentRecoveryStatus } from './api/bookings-api';
import { onPaymentUpdate } from './payment-outcome';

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
    phase: 'VERIFYING' | 'PENDING' | 'SDK_FAILED' | 'FAILED' | 'EXPIRED';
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
  const uncertain = useCallback((orderId: string, reference?: string, checkoutClosed = false) => {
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
        checkoutClosed
          ? 'Checkout closed. Check this reference if your bank shows a debit.'
          : 'Your payment is still being verified. If your bank shows a debit, check this reference before attempting the same payment.',
        known,
      ),
    });
  }, []);
  const verifying = useCallback((orderId: string, reference?: string) => {
    if (settled.current.has(orderId)) return;
    generation.current++;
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
  const failed = useCallback((orderId: string, reference?: string) => {
    if (settled.current.has(orderId)) return;
    generation.current++;
    if (reference) references.current.set(orderId, reference);
    const known = references.current.get(orderId) ?? orderId;
    setRetryCheckout(null);
    setState({
      orderId,
      phase: 'SDK_FAILED',
      reference: known,
      message: withReference(
        'Razorpay reported a failed payment. Check its status if your bank shows a debit.',
        known,
      ),
    });
  }, []);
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
          ['FULLY_PAID', 'ADVANCE_PAID'].includes(result.booking.paymentStatus) &&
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
                phase:
                  previous.phase === 'SDK_FAILED' && !result.retryCheckout
                    ? 'SDK_FAILED'
                    : 'PENDING',
                reference,
                message:
                  previous.phase === 'SDK_FAILED' && !result.retryCheckout
                    ? previous.message
                    : withReference(
                        result.paymentState === 'CREATED' && result.retryCheckout
                          ? 'Your checkout is ready. No payment has been received. Continue the same secure checkout.'
                          : result.recoveryRequired
                            ? 'Your transaction is being checked. Keep this reference if you need help.'
                            : 'Your payment is still being verified. If your bank shows a debit, check this reference before attempting the same payment.',
                        reference,
                      ),
              }
            : previous,
        );
      } catch {
        // A transport error cannot establish failure or erase a saved recovery reference.
      }
    };
    if (state.phase !== 'VERIFYING') void check();
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') setRevision((value) => value + 1);
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, [state?.orderId, state?.phase === 'VERIFYING', revision]);
  return {
    state,
    verifying,
    uncertain,
    failed,
    clear,
    retryCheckout,
    retry: () => setRevision((value) => value + 1),
  };
}
