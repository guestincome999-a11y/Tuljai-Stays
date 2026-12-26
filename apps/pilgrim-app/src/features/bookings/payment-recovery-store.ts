import { ApplicationError } from '@tuljai/utils';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { apiClient } from '../../api/client';

import type { BookingLockRequest } from './api/bookings-api';

// Only order references; never guest data, signatures or payment credentials.
const key = (userId: string) => `tuljai.pending-payment.${userId}`;
const writes = new Map<string, Promise<unknown>>();
function serialized<T>(userId: string, action: () => Promise<T>): Promise<T> {
  const work = (writes.get(userId) ?? Promise.resolve()).catch(() => undefined).then(action);
  writes.set(userId, work);
  void work
    .finally(() => {
      if (writes.get(userId) === work) writes.delete(userId);
    })
    .catch(() => undefined);
  return work;
}
async function read(userId: string): Promise<string | null> {
  return Platform.OS === 'web'
    ? globalThis.localStorage.getItem(key(userId))
    : SecureStore.getItemAsync(key(userId));
}
async function write(userId: string, orderId: string | null): Promise<void> {
  if (Platform.OS === 'web') {
    if (orderId) globalThis.localStorage.setItem(key(userId), orderId);
    else globalThis.localStorage.removeItem(key(userId));
  } else if (orderId) await SecureStore.setItemAsync(key(userId), orderId);
  else await SecureStore.deleteItemAsync(key(userId));
}
export function readPendingPayment(userId: string): Promise<string | null> {
  return serialized(userId, () => read(userId));
}
export function rememberPendingPayment(userId: string, orderId: string): Promise<void> {
  return serialized(userId, () => write(userId, orderId));
}
export function clearPendingPayment(userId: string, resolvedOrderId?: string): Promise<void> {
  return serialized(userId, async () => {
    if (resolvedOrderId && (await read(userId)) !== resolvedOrderId) return;
    await write(userId, null);
  });
}
/** Repair missing or stale storage from authenticated backend state on reopen. */
export async function restorePendingPayment(
  userId: string,
  scope?: BookingLockRequest,
): Promise<string | null> {
  const saved = await readPendingPayment(userId);
  const { lodgeId, roomTypeId, checkInDate, checkOutDate } = scope ?? {};
  let result: { orderId: string | null; keepSavedReference?: boolean };
  try {
    result = await apiClient.get<{ orderId: string | null; keepSavedReference?: boolean }>(
      '/payments/pending-reference',
      {
        params: {
          lodgeId,
          roomTypeId,
          checkInDate,
          checkOutDate,
          ...(saved ? { orderId: saved } : {}),
        },
      },
    );
  } catch (error) {
    // Older backend during an additive rollout: retain its existing recovery behavior.
    if (error instanceof ApplicationError && error.details.statusCode === 404) return saved;
    throw error;
  }
  return serialized(userId, async () => {
    const current = await read(userId);
    if (current !== saved) return current;
    if (!result.orderId && result.keepSavedReference) return null;
    await write(userId, result.orderId);
    return result.orderId;
  });
}
