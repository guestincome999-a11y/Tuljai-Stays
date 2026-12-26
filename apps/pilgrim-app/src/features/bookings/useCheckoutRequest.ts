import { useEffect, useRef } from 'react';

import { newCheckoutAttemptKey } from './checkout-attempt';
import { paymentTiming } from './payment-outcome';

export function useCheckoutRequest() {
  const screen = useRef<string | null>(null);
  screen.current ??= newCheckoutAttemptKey();
  const correlationId = screen.current;
  const openedAt = useRef(performance.now());
  const request = useRef<{ selection: string; key: string } | null>(null);
  useEffect(() => {
    paymentTiming(
      'checkout_screen_opened',
      undefined,
      performance.now() - openedAt.current,
      undefined,
      correlationId,
    );
  }, [correlationId]);
  return {
    key(selection: string) {
      if (request.current?.selection !== selection)
        request.current = { selection, key: correlationId + '_' + newCheckoutAttemptKey() };
      paymentTiming(
        'checkout_session_requested',
        undefined,
        undefined,
        undefined,
        request.current.key,
      );
      return request.current.key;
    },
    reset() {
      request.current = null;
    },
  };
}
