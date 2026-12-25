import type { Lodge, RoomType } from '@tuljai/types';
import { useEffect, useState } from 'react';

import { getRoomTypeAvailability } from '../../bookings/api/owner-bookings-api';
import { indiaDateKey } from '../../bookings/utils/booking-display';

export function useTonightAvailability(
  lodge: Lodge | null,
  roomTypes: RoomType[],
  inventoryReady: boolean,
  isOffline: boolean,
) {
  const today = new Date();
  const from = indiaDateKey(today);
  const to = indiaDateKey(new Date(today.getTime() + 86_400_000));
  const lodgeId = lodge?.id;
  const open =
    lodge?.isActive && lodge.status === 'VERIFIED' && lodge.verificationStatus === 'VERIFIED';
  const [result, setResult] = useState<{
    lodgeId: string;
    from: string;
    roomTypes: RoomType[];
    count: number | null;
  }>();

  useEffect(() => {
    if (!lodgeId || !open || !inventoryReady || isOffline) return;
    let current = true;
    void Promise.all(
      roomTypes
        .filter((type) => type.isActive && type.lodgeId === lodgeId)
        .map((type) => getRoomTypeAvailability(lodgeId, type.id, from, to)),
    )
      .then((counts) => counts.reduce((total, item) => total + item.availableRoomCount, 0))
      .then((count) => {
        if (current) setResult({ lodgeId, from, roomTypes, count });
      })
      .catch(() => {
        if (current) setResult({ lodgeId, from, roomTypes, count: null });
      });
    return () => {
      current = false;
    };
  }, [from, inventoryReady, isOffline, lodgeId, open, roomTypes, to]);

  if (!lodgeId || isOffline || !inventoryReady) return null;
  if (!open) return 0;
  return result?.lodgeId === lodgeId && result.from === from && result.roomTypes === roomTypes
    ? result.count
    : null;
}
