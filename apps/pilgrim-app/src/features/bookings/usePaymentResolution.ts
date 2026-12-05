import type { Booking } from '@tuljai/types';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import type { PaymentRecoveryStatus } from './api/bookings-api';
import { onPaymentUpdate } from './payment-outcome';

const REFERENCE_MARK = '\n\nPayment reference: #';
/** Appends the support tracking number to a status message (replacing any earlier one). */
const withReference = (message: string, reference?: string) => {
  const base = message.split(REFERENCE_MARK)[0] ?? message;
  return reference ? `${base}${REFERENCE_MARK}${reference}` : base;
};

const delays = [0, 1500, 3000, 6000, 10000, 15000, 30000, 60000, 120000, 300000];

/** Bounded reconciliation only while a checkout outcome is uncertain; refresh again on foreground. */
export function usePaymentResolution(
  read: (orderId: string) => Promise<PaymentRecoveryStatus>,
  confirmed: (bookingId: string, booking?: Booking | null) => void,
  expired?: (orderId: string) => void | Promise<void>,
) {
  const [state, setState] = useState<{
    orderId: string;
    phase: 'VERIFYING' | 'PENDING' | 'FAILED' | 'EXPIRED';
    message: string;
    reference?: string;
  } | null>(null);
  const readers = useRef({ read, confirmed, expired });
  readers.current = { read, confirmed, expired };
  const [revision, setRevision] = useState(0);
  const [retryCheckout, setRetryCheckout] = useState<PaymentRecoveryStatus['retryCheckout']>(null);
  const clear = useCallback(() => {
    setState(null);
    setRetryCheckout(null);
  }, []);
  const uncertain = useCallback(
    (orderId: string) =>
      setState({
        orderId,
        phase: 'PENDING',
        message:
          'Payment verification pending. We are checking your existing payment. Do not pay again.',
      }),
    [],
  );
  const verifying = useCallback(
    (orderId: string) =>
      setState({
        orderId,
        phase: 'VERIFYING',
        message: 'Verifying payment and confirming your booking…',
      }),
    [],
  );
  const failed = useCallback(
    (orderId: string) =>
      setState({
        orderId,
        phase: 'FAILED',
        message: 'Razorpay reported a payment failure. Retry your existing checkout to try again.',
      }),
    [],
  );
  useEffect(
    () =>
      onPaymentUpdate(() => {
        if (state) {
          setState((current) =>
            current?.phase === 'FAILED'
              ? { ...current, phase: 'PENDING', message: 'Checking the latest payment result…' }
              : current,
          );
          setRevision((value) => value + 1);
        }
      }),
    [state?.orderId],
  );

  useEffect(() => {
    if (!state || state.phase === 'FAILED' || state.phase === 'EXPIRED') return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let attempt = 0;
    const check = async () => {
      try {
        const result = await readers.current.read(state.orderId);
        if (!active) return;
        setRetryCheckout(result.retryCheckout);
        const reference = result.referenceNumber;
        if (reference)
          setState((current) =>
            current && current.orderId === state.orderId && current.reference !== reference
              ? { ...current, reference, message: withReference(current.message, reference) }
              : current,
          );
        if (result.status === 'EXPIRED' || result.gatewayStatus === 'expired') {
          setRetryCheckout(null);
          await readers.current.expired?.(state.orderId);
          if (active)
            setState({
              orderId: state.orderId,
              phase: 'EXPIRED',
              message: 'This unpaid payment order expired. Start a new checkout to pay.',
            });
          return;
        }
        if (result.status === 'CONFIRMED' && result.bookingId) {
          setState(null);
          readers.current.confirmed(result.bookingId, result.booking);
          return;
        }
        if (result.recoveryRequired) {
          setState({
            orderId: state.orderId,
            phase: 'PENDING',
            message: withReference(
              'Payment verification needs support review. Your payment reference is saved. Do not pay again.',
              reference,
            ),
          });
          return;
        }
        if (result.gatewayStatus === 'failed') {
          failed(state.orderId);
          return;
        }
      } catch {
        /* Offline/timeout remains pending, never failed. */
      }
      if (active) {
        const nextDelay = delays[Math.min(attempt, delays.length - 1)]!;
        attempt++;
        timer = setTimeout(() => void check(), nextDelay);
      }
    };
    if (state.phase === 'VERIFYING') {
      // A hung HTTP request must not leave an indefinite blocking loader.
      timer = setTimeout(() => {
        if (active) uncertain(state.orderId);
      }, 12_000);
    } else
      timer = setTimeout(() => {
        void check();
      }, delays[attempt++]);
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') setRevision((value) => value + 1);
    });
    return () => {
      active = false;
      clearTimeout(timer);
      subscription.remove();
    };
  }, [state?.orderId, state?.phase, revision, failed, uncertain]);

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
