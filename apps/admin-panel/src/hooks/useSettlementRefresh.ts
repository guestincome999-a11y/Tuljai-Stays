import { useEffect } from 'react';

import {
  createAdminRealtimeSocket,
  subscribeAdminRealtimeSessionRecovery,
} from '../api/realtime-client';
import { useAdminAuth } from '../auth/AdminAuthProvider';

export function useSettlementRefresh(refresh: () => void | Promise<void>, enabled = true) {
  const auth = useAdminAuth();
  const token = auth.session.tokens?.accessToken;
  const refreshSession = auth.refreshSession;
  useEffect(() => {
    if (!enabled || !token) return;
    const socket = createAdminRealtimeSocket(token);
    const onFocus = () => {
      void refresh();
    };
    subscribeAdminRealtimeSessionRecovery(socket, refreshSession);
    socket.on('dashboard:update', (event) => {
      if (event.financialUpdated === true && document.visibilityState === 'visible') void refresh();
    });
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      socket.disconnect();
    };
  }, [enabled, refresh, refreshSession, token]);
}
