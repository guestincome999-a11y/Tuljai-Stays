import type { SocketEventName } from '@tuljai/types';

export type PilgrimRealtimeEventName = Extract<
  SocketEventName,
  | 'announcement:new'
  | 'booking:accepted'
  | 'booking:cancelled'
  | 'booking:expired'
  | 'booking:rejected'
  | 'booking:updated'
  | 'payment:resolved'
  | 'checkin:completed'
  | 'checkout:completed'
  | 'festival:updated'
  | 'lodge:catalog-updated'
  | 'notification:new'
  | 'notification:unread-count'
  | 'qr:generated'
  | 'room:availability-updated'
>;

export interface PilgrimRealtimeEvent {
  name: PilgrimRealtimeEventName;
  payload: Record<string, unknown>;
  receivedAt: number;
}

export function getRealtimeMessage(event: PilgrimRealtimeEvent): string | null {
  if (event.name === 'booking:accepted') return 'Your booking has been accepted!';
  if (event.name === 'booking:cancelled') return 'Your booking was cancelled.';
  if (event.name === 'booking:updated')
    return 'Your booking details were updated by Tuljai Stays support.';
  if (event.name === 'qr:generated') return 'Your QR pass is ready.';
  if (event.name === 'booking:rejected')
    return 'Your booking was not accepted. You can browse other lodges.';
  if (event.name === 'booking:expired') return 'A booking request has expired.';
  if (event.name === 'checkin:completed') return 'Check-in completed.';
  if (event.name === 'checkout:completed') return 'Checkout completed.';
  if (event.name === 'announcement:new') return 'New announcement available.';
  if (event.name === 'notification:new') return 'New notification received.';
  return null;
}

export function getEventBookingId(event: PilgrimRealtimeEvent | null): string | null {
  const bookingId = event?.payload.bookingId;
  return typeof bookingId === 'string' ? bookingId : null;
}
