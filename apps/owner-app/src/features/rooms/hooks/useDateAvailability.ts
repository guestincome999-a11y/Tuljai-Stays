import type { AvailabilityResponse, ProtectedAvailabilityBooking, RoomType } from '@tuljai/types';
import { useEffect, useState } from 'react';

import { apiClient } from '../../../api/client';
import { getRoomTypeAvailability } from '../../bookings/api/owner-bookings-api';

export function useDateAvailability(
  lodgeId: string | null,
  roomTypes: RoomType[],
  from: string,
  to: string,
  enabled: boolean,
  isOffline: boolean,
) {
  const scope = `${lodgeId ?? ''}:${from}:${to}:${enabled}:${isOffline}`;
  const [state, setState] = useState<{
    scope: string;
    data: Record<string, AvailabilityResponse>;
    isLoading: boolean;
    errorMessage: string | null;
    bookings: ProtectedAvailabilityBooking[];
  }>({ scope, data: {}, bookings: [], isLoading: false, errorMessage: null });
  useEffect(() => {
    let current = true;
    if (!enabled || !lodgeId) return;
    if (isOffline) {
      setState({
        scope,
        data: {},
        bookings: [],
        isLoading: false,
        errorMessage: 'Connect to check availability for these dates.',
      });
      return;
    }
    setState({ scope, data: {}, bookings: [], isLoading: true, errorMessage: null });
    void Promise.all([
      apiClient.get<ProtectedAvailabilityBooking[]>(`/owner/lodges/${lodgeId}/protected-bookings`, {
        params: { checkInDate: from, checkOutDate: to },
      }),
      Promise.allSettled(
        roomTypes
          .filter((type) => type.isActive)
          .map((type) => getRoomTypeAvailability(lodgeId, type.id, from, to)),
      ),
    ])
      .then(([bookings, results]) => {
        if (!current) return;
        const data: Record<string, AvailabilityResponse> = {};
        for (const result of results) {
          if (result.status === 'fulfilled') data[result.value.roomTypeId] = result.value;
        }
        setState({
          scope,
          data,
          bookings,
          isLoading: false,
          errorMessage: results.some((result) => result.status === 'rejected')
            ? 'Some availability could not be checked. Refresh to try again.'
            : null,
        });
      })
      .catch(() => {
        if (current)
          setState({
            scope,
            data: {},
            bookings: [],
            isLoading: false,
            errorMessage: 'Availability could not be verified. Pull down to retry.',
          });
      });
    return () => {
      current = false;
    };
    // roomTypes receives a new identity after the existing room board reloads on
    // mutation/realtime/reconnect. It invalidates these date counts without polling.
  }, [enabled, from, isOffline, lodgeId, roomTypes, to, scope]);
  const visible: typeof state =
    state.scope === scope
      ? state
      : {
          scope,
          data: {},
          bookings: [],
          isLoading: enabled && !isOffline && !!lodgeId,
          errorMessage: null,
        };
  return visible;
}
