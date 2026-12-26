import { useEffect, useState } from 'react';

import { useAvailabilityRevision } from '../../features/bookings/availability-sync';

import { fetchAvailability } from './booking';

export function useAvailability({
  checkInDate,
  checkOutDate,
  enabled,
  lodgeId,
  roomTypeIds,
}: {
  checkInDate: string;
  checkOutDate: string;
  enabled: boolean;
  lodgeId: string;
  roomTypeIds: string[];
}): { counts: Record<string, number>; totals: Record<string, number> } {
  const [snapshot, setSnapshot] = useState<{
    selection: string;
    counts: Record<string, number>;
    totals: Record<string, number>;
  } | null>(null);
  const idsKey = roomTypeIds.join(',');
  const selection = JSON.stringify([checkInDate, checkOutDate, lodgeId, idsKey]);
  const revision = useAvailabilityRevision(lodgeId, enabled);

  useEffect(() => {
    if (!enabled || !idsKey) return;
    let active = true;
    void Promise.allSettled(
      idsKey.split(',').map(async (roomTypeId) => ({
        roomTypeId,
        result: await fetchAvailability({ checkInDate, checkOutDate, lodgeId, roomTypeId }),
      })),
    ).then((entries) => {
      if (!active) return;
      const counts: Record<string, number> = {};
      const totals: Record<string, number> = {};
      for (const entry of entries) {
        if (entry.status !== 'fulfilled') continue;
        const { roomTypeId, result } = entry.value;
        counts[roomTypeId] = result.availableRoomCount;
        const total = Number(result.priceSummary?.totalAmount);
        if (Number.isFinite(total)) totals[roomTypeId] = total;
      }
      setSnapshot({ selection, counts, totals });
    });
    return () => {
      active = false;
    };
  }, [checkInDate, checkOutDate, enabled, idsKey, lodgeId, revision, selection]);

  return snapshot?.selection === selection ? snapshot : { counts: {}, totals: {} };
}
