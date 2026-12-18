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
  const requests = useRef(new Map<string, Promise<PaymentRecoveryStatus>>());
  const [revision, setRevision] = useState(0);
  const [retryCheckout, setRetryCheckout] = useState<PaymentRecoveryStatus['retryCheckout']>(null);
  const clear = useCallback(() => {
    generation.current++;
    setState(null);
    setRetryCheckout(null);
  }, []);
  const uncertain = useCallback((orderId: string, reference?: string) => {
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
  // SDK failure describes one attempt. Only the backend can safely unlock a checkout.
  const failed = uncertain;
  useEffect(
    () =>
      onPaymentUpdate(() => {
        if (state) setRevision((value) => value + 1);
      }),
    [state?.orderId],
  );
  useEffect(() => {
    if (!state || ['FAILED', 'EXPIRED'].includes(state.phase)) return;
    let active = true;
    const epoch = generation.current;
    const current = () => active && epoch === generation.current;
    let timer: ReturnType<typeof setTimeout>;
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
        setRetryCheckout(null);
        setState((previous) =>
          previous?.orderId === state.orderId
            ? {
                ...previous,
                phase: 'PENDING',
                reference,
                message: withReference(
                  result.recoveryRequired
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
    if (state.phase === 'VERIFYING')
      timer = setTimeout(() => {
        if (current()) uncertain(state.orderId);
      }, 12000);
    else timer = setTimeout(() => void check(), delays[attempt++]);
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') setRevision((value) => value + 1);
    });
    return () => {
      active = false;
      clearTimeout(timer);
      subscription.remove();
    };
  }, [state?.orderId, state?.phase, revision, uncertain]);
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
