import type {
  Booking,
  BookingGuestIdProofUpload,
  BookingLock,
  BookingPaymentSnapshot,
  BookingLodgeContact,
  AvailabilityResponse,
} from '@tuljai/types';

import { apiClient } from '../../../api/client';
import {
  getLodgeDetails,
  listLodgePhotos,
  listLodgeRoomTypes,
} from '../../lodges/api/lodge-discovery-api';
import { newCheckoutAttemptKey } from '../checkout-attempt';

export interface BookingLockRequest {
  paymentMethod?: 'ONLINE' | 'PARTIAL';
  checkInDate: string;
  checkOutDate: string;
  lodgeId: string;
  roomTypeId: string;
}

export interface CreateBookingRequest {
  alternatePhone?: string;
  checkoutDateFlexible: boolean;
  guestAddress?: string;
  guestEmail?: string;
  guestName: string;
  guestPhone: string;
  guestIdProofMimeType: string;
  guestIdProofOriginalName: string;
  guestIdProofSizeBytes: number;
  guestIdProofStoragePath: string;
  lockCode: string;
  numberOfAdults: number;
  numberOfChildren: number;
  paymentMethod?: 'ONLINE' | 'PAY_AT_LODGE' | 'PARTIAL';
  paymentPolicyVersion?: number;
  specialRequest?: string;
}

export interface RazorpayOrder {
  bookingId: string;
  keyId: string;
  orderId: string;
  amount: number;
  currency: string;
}

export interface RazorpayVerification {
  bookingId: string;
  bookingCode: string;
  status: string;
  paymentStatus: string;
  roomId?: string;
}

export interface GuestIdProofFile {
  mimeType: string;
  name: string;
  sizeBytes?: number;
  uri: string;
  webFile?: File;
}

export interface EnrichedBooking {
  booking: Booking;
  coverPhotoUrl: string | null;
  directionsQuery: string | null;
  lodgeName: string;
  roomTypeName: string;
}

export interface PrepaidOrder {
  paymentSnapshot?: BookingPaymentSnapshot;
  lockCode: string;
  keyId: string;
  orderId: string;
  amount: number;
  currency: string;
  /** Tracking number for support, known as soon as the order exists. */
  referenceNumber?: string;
  expiresAt?: string;
}

export async function checkAvailability(input: BookingLockRequest): Promise<AvailabilityResponse> {
  return apiClient.get<AvailabilityResponse>(
    `/lodges/${input.lodgeId}/room-types/${input.roomTypeId}/availability`,
    {
      params: { checkInDate: input.checkInDate, checkOutDate: input.checkOutDate },
    },
  );
}

export async function createBookingLock(
  input: BookingLockRequest,
  idempotencyKey?: string,
): Promise<BookingLock> {
  return apiClient.request<BookingLock>('/bookings/lock', {
    method: 'POST',
    body: input,
    headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
  });
}

export async function createBooking(input: CreateBookingRequest): Promise<Booking> {
  // Both payment methods use the same supported booking creation route.
  // The backend records paymentMethod and the online-payment flow starts only after the booking exists.
  return apiClient.post<Booking>('/bookings', {
    ...input,
    paymentMethod: input.paymentMethod ?? 'PAY_AT_LODGE',
  });
}

export async function createRazorpayOrder(bookingId: string): Promise<RazorpayOrder> {
  return apiClient.post<RazorpayOrder>(`/payments/bookings/${bookingId}/order`);
}

export async function verifyRazorpayPayment(
  bookingId: string,
  input: { orderId: string; paymentId: string; signature: string },
): Promise<RazorpayVerification> {
  return apiClient.post<RazorpayVerification>(`/payments/bookings/${bookingId}/verify`, input);
}

/**
 * Creates (or reuses) a Razorpay order for a still-active room hold, before
 * any booking exists. Call this as soon as the guest reaches the payment
 * step with "Pay online" selected, so the order is already sitting ready by
 * the time they tap Pay — opening the checkout sheet with no network wait.
 */
export async function createPrepaidOrder(lockCode: string): Promise<PrepaidOrder> {
  return apiClient.post<PrepaidOrder>('/payments/prepaid/order', { lockCode });
}

/**
 * Holds the room and creates its Razorpay order in a single backend call.
 * Used in the background as soon as the guest picks dates so the checkout
 * sheet can open instantly when they tap Pay.
 */
export async function holdPrepaidRoom(
  input: BookingLockRequest,
  idempotencyKey = newCheckoutAttemptKey(),
): Promise<PrepaidOrder> {
  return apiClient.request<PrepaidOrder>('/payments/prepaid/hold', {
    method: 'POST',
    body: input,
    headers: { 'Idempotency-Key': idempotencyKey },
  });
}

/** Frees a hold the guest no longer needs. Best-effort; failures are ignorable. */
export async function releasePrepaidHold(lockCode: string): Promise<void> {
  await apiClient.post('/payments/prepaid/release', { lockCode });
}

/**
 * Verifies a completed Razorpay payment and, only once verified, creates the
 * booking already paid and accepted. Nothing is created if verification
 * fails — there is no booking to clean up in that case.
 */
export async function confirmPrepaidBooking(
  input: CreateBookingRequest & { orderId: string; paymentId: string; signature: string },
): Promise<Booking> {
  return apiClient.post<Booking>('/payments/prepaid/confirm', {
    ...input,
    paymentMethod: input.paymentMethod ?? 'ONLINE',
  });
}

export async function uploadGuestIdProof(
  proof: GuestIdProofFile,
): Promise<BookingGuestIdProofUpload> {
  const formData = new FormData();
  if (proof.webFile) formData.append('file', proof.webFile, proof.name);
  else
    formData.append('file', {
      name: proof.name,
      type: proof.mimeType,
      uri: proof.uri,
    } as unknown as Blob);
  return apiClient.post<BookingGuestIdProofUpload>('/bookings/guest-id-proof', formData);
}

export async function listMyBookings(): Promise<EnrichedBooking[]> {
  const bookings = await apiClient.get<Booking[]>('/bookings/my');
  const lodges = new Map<string, ReturnType<typeof readBookingLodge>>();
  return Promise.all(bookings.map((booking) => enrichBooking(booking, lodges)));
}

export async function getBooking(bookingId: string): Promise<EnrichedBooking> {
  return enrichBooking(await getBookingRecord(bookingId));
}

export async function getBookingRecord(bookingId: string): Promise<Booking> {
  return apiClient.get<Booking>(`/bookings/${bookingId}`);
}

/**
 * Fetches the booked lodge's contact details (phone/WhatsApp) for the
 * "Lodge Contact Details" section on the booking detail screen. The
 * backend only returns data here once the booking has reached a
 * confirmed-or-later status and the caller owns it — callers should treat
 * any rejection (e.g. 403 while the booking is still pending) as "not
 * available yet" and simply not render the section, rather than surfacing
 * an error.
 */
export async function getBookingLodgeContact(bookingId: string): Promise<BookingLodgeContact> {
  return apiClient.get<BookingLodgeContact>(`/bookings/${bookingId}/lodge-contact`);
}

export async function cancelBooking(bookingId: string, reason?: string): Promise<Booking> {
  return apiClient.request<Booking>(`/bookings/${bookingId}/cancel`, {
    method: 'POST',
    body: { reason, confirmed: true },
    timeout: 40_000,
  });
}

export function getCancellationPreview(bookingId: string) {
  return apiClient.get<{
    refundPercent: number | null;
    amountPaise: number | null;
    message: string;
  }>(`/bookings/${bookingId}/cancellation-preview`);
}

function readBookingLodge(lodgeId: string) {
  return Promise.all([
    getLodgeDetails(lodgeId).catch(() => null),
    listLodgePhotos(lodgeId).catch(() => []),
    listLodgeRoomTypes(lodgeId).catch(() => []),
  ]);
}

async function enrichBooking(
  booking: Booking,
  lodges = new Map<string, ReturnType<typeof readBookingLodge>>(),
): Promise<EnrichedBooking> {
  let lookup = lodges.get(booking.lodgeId);
  if (!lookup) {
    lookup = readBookingLodge(booking.lodgeId);
    lodges.set(booking.lodgeId, lookup);
  }
  const [lodge, photos, roomTypes] = await lookup;
  const roomType = roomTypes.find((item) => item.id === booking.roomTypeId);
  const coverPhoto = photos.find((photo) => photo.isCover) ?? photos[0] ?? null;
  return {
    booking,
    coverPhotoUrl: coverPhoto?.thumbnailUrl ?? coverPhoto?.fileUrl ?? null,
    directionsQuery: lodge?.address
      ? [
          lodge.address.addressLine1,
          lodge.address.addressLine2,
          lodge.address.landmark,
          lodge.address.city,
          lodge.address.pincode,
        ]
          .filter(Boolean)
          .join(', ')
      : (lodge?.name ?? null),
    lodgeName: lodge?.name ?? 'Tuljai Stays lodge',
    roomTypeName: roomType?.name ?? 'Selected room',
  };
}

/** Must succeed before checkout opens; required for server-only recovery. */
export async function preparePrepaidIntent(
  input: CreateBookingRequest & { orderId?: string },
): Promise<void> {
  await apiClient.post('/payments/prepaid/prepare', {
    ...input,
    paymentMethod: input.paymentMethod ?? 'ONLINE',
  });
}
export interface PaymentRecoveryStatus {
  newCheckoutAllowed?: boolean;
  paymentState?: string;
  booking?: Booking | null;
  gatewayStatus?: string;
  status: string;
  bookingId: string | null;
  recoveryRequired: boolean;
  /** Tracking number (digits, shown as #110001) the pilgrim can quote to support. */
  referenceNumber?: string;
  /** Razorpay shows nothing was paid (sheet closed, or every attempt failed). */
  noPaymentMade?: boolean;
  retryCheckout: {
    lodgeName: string;
    checkInDate: string;
    checkOutDate: string;
    guestDetails: CreateBookingRequest;
    order: PrepaidOrder;
  } | null;
}
export async function getPaymentStatus(orderId: string): Promise<PaymentRecoveryStatus> {
  return apiClient.get(`/payments/orders/${encodeURIComponent(orderId)}/status`);
}
