import type { OwnerFinanceSummary } from '@tuljai/types';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { useAuth } from '../../../auth/auth-context';
import { useConnectivity } from '../../../connectivity/connectivity-context';
import { useRealtime } from '../../../realtime/realtime-provider';
import { ownerFinanceSummary } from '../../reports/api/owner-finance-api';

interface FinanceState {
  scope: string;
  data: OwnerFinanceSummary | null;
  isCached: boolean;
  isLoading: boolean;
  isRefreshing: boolean;
  errorMessage: string | null;
}

// Informational display only. Checkout always obtains its own server-verified balance.
export function useOwnerFinanceSummary(lodgeId: string | null) {
  const auth = useAuth();
  const { isOffline } = useConnectivity();
  const realtime = useRealtime();
  const scope = `${auth.user?.id ?? 'signed-out'}:${lodgeId ?? 'none'}`;
  const activeScope = useRef(scope);
  activeScope.current = scope;
  const revision = useRef(0);
  const focused = useRef(false);
  const [state, setState] = useState<FinanceState>(() => ({
    scope,
    data: null,
    isCached: true,
    isLoading: true,
    isRefreshing: false,
    errorMessage: null,
  }));
  const load = useCallback(async () => {
    const request = ++revision.current;
    const current = () => request === revision.current && activeScope.current === scope;
    if (!auth.isAuthenticated || !lodgeId) {
      setState({
        scope,
        data: null,
        isCached: false,
        isLoading: false,
        isRefreshing: false,
        errorMessage: null,
      });
      return;
    }
    setState(() => ({
      scope,
      data: null,
      isCached: true,
      isLoading: !isOffline,
      isRefreshing: !isOffline,
      errorMessage: isOffline ? 'Offline. Financial values may be out of date.' : null,
    }));
    if (isOffline) return;
    try {
      const data = await ownerFinanceSummary(lodgeId);
      if (!current()) return;
      setState({
        scope,
        data,
        isCached: false,
        isLoading: false,
        isRefreshing: false,
        errorMessage: null,
      });
    } catch {
      if (!current()) return;
      setState((previous) => ({
        ...previous,
        isCached: true,
        isLoading: false,
        isRefreshing: false,
        errorMessage: 'Revenue info could not be refreshed. Pull down to retry.',
      }));
    }
  }, [auth.isAuthenticated, isOffline, lodgeId, scope]);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      void load();
      return () => {
        focused.current = false;
        revision.current += 1;
      };
    }, [load, realtime.connectionRevision, realtime.lastEvent]),
  );
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active' && focused.current) void load();
    });
    return () => subscription.remove();
  }, [load]);
  const visible =
    auth.isAuthenticated && state.scope === scope
      ? state
      : {
          scope,
          data: null,
          isCached: false,
          isLoading: true,
          isRefreshing: false,
          errorMessage: null,
        };
  return { ...visible, refresh: load };
}
