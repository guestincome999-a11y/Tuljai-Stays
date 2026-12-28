import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useAuth } from '../../../auth/auth-context';
import { useConnectivity } from '../../../connectivity/connectivity-context';
import { useRealtime } from '../../../realtime/realtime-provider';
import { listPayoutReceivables } from '../api/payout-receivables-api';

type PayoutState = {
  scope: string;
  data: Awaited<ReturnType<typeof listPayoutReceivables>> | null;
  error: string | null;
  loading: boolean;
};

export function usePayoutReceivables(lodgeId: string | null) {
  const { user } = useAuth();
  const { isOffline } = useConnectivity();
  const { connectionRevision, lastEvent } = useRealtime();
  const scope = `${user?.id ?? ''}:${lodgeId ?? ''}`;
  const [state, setState] = useState<PayoutState | null>(null);
  const request = useRef<AbortController | null>(null);
  const focused = useRef(false);

  const refresh = useCallback(async () => {
    request.current?.abort();
    if (!user?.id || !lodgeId) return;
    if (isOffline) {
      setState({
        scope,
        data: null,
        error: 'Connect to load pending guest payments.',
        loading: false,
      });
      return;
    }

    const controller = new AbortController();
    request.current = controller;
    setState((previous) => ({
      scope,
      data: previous?.scope === scope ? previous.data : null,
      error: null,
      loading: true,
    }));
    try {
      const data = await listPayoutReceivables(lodgeId, controller.signal);
      if (!controller.signal.aborted) setState({ scope, data, error: null, loading: false });
    } catch {
      if (!controller.signal.aborted) {
        setState({
          scope,
          data: null,
          error: 'Pending guest payments could not be loaded.',
          loading: false,
        });
      }
    }
  }, [isOffline, lodgeId, scope, user?.id]);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      void refresh();
      return () => {
        focused.current = false;
        request.current?.abort();
      };
    }, [connectionRevision, refresh]),
  );

  useEffect(() => {
    if (!focused.current || !lastEvent || isOffline) return;
    const { name, payload } = lastEvent;
    if (payload.lodgeId && payload.lodgeId !== lodgeId) return;
    if (name.startsWith('booking:') || (name === 'dashboard:update' && payload.bookingId)) {
      const timeout = setTimeout(() => {
        if (focused.current) void refresh();
      }, 500);
      return () => clearTimeout(timeout);
    }
    return undefined;
  }, [isOffline, lastEvent, lodgeId, refresh]);

  const visible = state?.scope === scope && !isOffline ? state : null;
  return {
    data: visible?.data ?? null,
    error: isOffline ? 'Connect to load pending guest payments.' : (visible?.error ?? null),
    isLoading: Boolean(lodgeId && !isOffline && !visible?.data && (visible?.loading ?? true)),
    isRefreshing: Boolean(visible?.data && visible.loading),
    refresh,
  };
}
