import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Snackbar } from 'react-native-paper';

import { useAuth } from '../auth/auth-context';
import { notifyAvailabilityChange } from '../features/bookings/availability-sync';
import { requestPaymentReconciliation } from '../features/bookings/payment-outcome';
import type { PaymentUpdate } from '../features/bookings/payment-outcome';

import { createRealtimeSocket, type RealtimeSocket } from './realtime-client';
import {
  getRealtimeMessage,
  type PilgrimRealtimeEvent,
  type PilgrimRealtimeEventName,
} from './realtime-events';

interface RealtimeContextValue {
  connected: boolean;
  connectionRevision: number;
  lastBookingEvent: PilgrimRealtimeEvent | null;
  lastEvent: PilgrimRealtimeEvent | null;
}

const RealtimeContext = createContext<RealtimeContextValue>({
  connected: false,
  connectionRevision: 0,
  lastBookingEvent: null,
  lastEvent: null,
});

const eventNames: PilgrimRealtimeEventName[] = [
  'festival:updated',
  'announcement:new',
  'booking:accepted',
  'booking:cancelled',
  'booking:expired',
  'booking:rejected',
  'booking:updated',
  'payment:resolved',
  'checkin:completed',
  'checkout:completed',
  'lodge:catalog-updated',
  'notification:new',
  'notification:unread-count',
  'qr:generated',
  'room:availability-updated',
];

const bookingEventNames = new Set<PilgrimRealtimeEventName>([
  'booking:accepted',
  'booking:cancelled',
  'booking:expired',
  'booking:rejected',
  'booking:updated',
  'checkin:completed',
  'checkout:completed',
  'qr:generated',
]);

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const [connected, setConnected] = useState(false);
  const [connectionRevision, setConnectionRevision] = useState(0);
  const [lastBookingEvent, setLastBookingEvent] = useState<PilgrimRealtimeEvent | null>(null);
  const [lastEvent, setLastEvent] = useState<PilgrimRealtimeEvent | null>(null);
  const [snackbarMessage, setSnackbarMessage] = useState<string | null>(null);
  const accessToken = auth.session.tokens?.accessToken ?? null;

  useEffect(() => {
    if (!auth.isAuthenticated || !accessToken) {
      setConnected(false);
      return undefined;
    }

    let socket: RealtimeSocket;

    try {
      socket = createRealtimeSocket(accessToken);
    } catch {
      setConnected(false);
      return undefined;
    }

    socket.on('connect', () => setConnected(false));
    socket.on('connection:ready', (payload) => {
      setConnected(payload.authenticated);
      if (payload.authenticated) {
        setConnectionRevision((current) => current + 1);
        notifyAvailabilityChange();
      }
    });
    socket.on('connect_error', () => setConnected(false));
    socket.on('disconnect', () => setConnected(false));
    socket.on('system:error', () => {
      setConnected(false);
      void auth.refreshSession();
    });

    for (const eventName of eventNames) {
      socket.on(eventName, (payload) => {
        if (eventName === 'payment:resolved') {
          if (isRecord(payload) && typeof payload.orderId === 'string')
            requestPaymentReconciliation(payload as unknown as PaymentUpdate);
          return;
        }
        if (eventName === 'room:availability-updated') {
          notifyAvailabilityChange(
            isRecord(payload) && typeof payload.lodgeId === 'string' ? payload.lodgeId : undefined,
          );
        }
        if (eventName === 'lodge:catalog-updated' || eventName === 'festival:updated')
          notifyAvailabilityChange(
            isRecord(payload) && typeof payload.lodgeId === 'string' ? payload.lodgeId : undefined,
          );
        if (eventName.startsWith('booking:')) requestPaymentReconciliation();
        const event = {
          name: eventName,
          payload: isRecord(payload) ? payload : {},
          receivedAt: Date.now(),
        };
        setLastEvent(event);
        if (bookingEventNames.has(eventName)) setLastBookingEvent(event);
        const message = getRealtimeMessage(event);
        if (message) setSnackbarMessage(message);
      });
    }

    return () => {
      socket.disconnect();
      setConnected(false);
    };
  }, [accessToken, auth.isAuthenticated, auth.refreshSession]);

  useEffect(() => {
    if (connected) return;
    const fallback = setInterval(() => notifyAvailabilityChange(), 45_000);
    return () => clearInterval(fallback);
  }, [connected]);

  const value = useMemo(
    () => ({ connected, connectionRevision, lastBookingEvent, lastEvent }),
    [connected, connectionRevision, lastBookingEvent, lastEvent],
  );

  return (
    <RealtimeContext.Provider value={value}>
      {children}
      <Snackbar onDismiss={() => setSnackbarMessage(null)} visible={Boolean(snackbarMessage)}>
        {snackbarMessage}
      </Snackbar>
    </RealtimeContext.Provider>
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

export function useRealtime(): RealtimeContextValue {
  return useContext(RealtimeContext);
}
