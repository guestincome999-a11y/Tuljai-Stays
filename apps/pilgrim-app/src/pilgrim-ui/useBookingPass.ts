import type { QrDisplayPayload } from '@tuljai/types';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { getBookingQrMetadata } from '../features/bookings/api/booking-qr-api';

import { canViewBookingQr, isCurrentBookingQr } from './booking-pass-policy';
import type { PilgrimBooking } from './mock-data';

/** Load only the selected booking, with bounded waiting and stale-response protection. */
export function useBookingPass(booking: PilgrimBooking | undefined) {
  const [payload, setPayload] = useState<QrDisplayPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const current = useRef(booking);
  current.current = booking;
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') reload();
    });
    return () => subscription.remove();
  }, [reload]);
  useEffect(() => {
    const selected = current.current;
    let active = true;
    setPayload(null);
    setError(false);
    if (!selected || !canViewBookingQr(selected)) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const timer = setTimeout(() => {
      if (!active) return;
      active = false;
      setLoading(false);
      setError(true);
    }, 18000);
    void getBookingQrMetadata(selected.id)
      .then((result) => {
        if (!active) return;
        if (isCurrentBookingQr(result, current.current)) setPayload(result);
        else setError(true);
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) {
          clearTimeout(timer);
          setLoading(false);
        }
      });
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [
    booking?.id,
    booking?.bookingCode,
    booking?.status,
    booking?.paymentStatus,
    booking?.qrReady,
    booking?.checkOutDate,
    booking?.updatedAt,
    revision,
  ]);
  return { payload: isCurrentBookingQr(payload, booking) ? payload : null, loading, error, reload };
}
